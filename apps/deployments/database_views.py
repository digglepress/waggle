import hashlib
import secrets
from datetime import timedelta

from django import forms
from django.contrib import messages
from django.core.exceptions import PermissionDenied
from django.db import IntegrityError, transaction
from django.http import FileResponse, Http404, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.debug import sensitive_post_parameters
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from apps.core import audit
from apps.core.access import has_permission
from apps.core.backup_storage import BackupStorageError, download_file
from apps.core.management_panels import form_schema, panel_response
from apps.core.orchestration import get_orchestrator
from apps.deployments.database_backups import SUPPORTED, TARGET, archive_path, enqueue
from apps.deployments.database_templates import DATABASE_TEMPLATES
from apps.deployments.forms import StyledForm
from apps.deployments.models import (
    Application,
    BackupStorageConnection,
    DatabaseBackupRun,
    DatabaseBackupSchedule,
    Deployment,
    Environment,
)
from apps.deployments.queueing import DeploymentConflict, DeploymentQueueError, queue_deployment
from apps.deployments.scheduling import PolicyError, admit
from apps.deployments.views import staff_required
from orchestrator.errors import OrchestratorError


class DatabaseForm(StyledForm, forms.Form):
    slug = forms.RegexField(r"\A[a-z0-9]+(?:-[a-z0-9]+)*\Z", max_length=40, label="Service name")
    node = forms.ChoiceField(label="Storage node")
    username = forms.RegexField(r"\A[a-zA-Z_][a-zA-Z0-9_]*\Z", max_length=32, initial="bumblecd")
    database = forms.RegexField(r"\A[a-zA-Z_][a-zA-Z0-9_]*\Z", max_length=32, initial="bumblecd")
    password = forms.CharField(
        required=False, max_length=128, strip=False, widget=forms.PasswordInput,
        help_text="Leave blank to generate a password.",
    )

    def __init__(self, *args, engine, nodes, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["node"].choices = [(node.id, node.hostname) for node in nodes]
        if not engine.username_key:
            del self.fields["username"]
        if not engine.database_key:
            del self.fields["database"]

    def clean_password(self):
        password = self.cleaned_data["password"]
        if password and (len(password) < 12 or any(not char.isprintable() for char in password)):
            raise forms.ValidationError("Use at least 12 printable characters.")
        return password or secrets.token_urlsafe(32)


@staff_required
@require_GET
def catalog(request, env_id):
    return redirect("deployments:choose_source", env_id=env_id)


@staff_required
@never_cache
@require_http_methods(["GET", "POST"])
@sensitive_post_parameters("password")
def configure(request, env_id, engine_id):
    scope = get_object_or_404(Environment.objects.select_related("project"), pk=env_id)
    engine = DATABASE_TEMPLATES.get(engine_id)
    if engine is None:
        raise Http404
    try:
        nodes = [node for node in get_orchestrator().list_nodes()
                 if node.is_ready and node.availability == "active"]
    except OrchestratorError:
        nodes = []
    form = DatabaseForm(
        request.POST if request.method == "POST" else None,
        engine=engine, nodes=nodes, initial={"slug": engine_id},
    )
    if request.method == "POST" and form.is_valid():
        values = form.cleaned_data
        if engine.username_key and values["username"].lower() == "root" and engine.root_key:
            form.add_error("username", "Choose a non-root application username.")
        else:
            environment = {engine.password_key: values["password"]}
            if engine.username_key:
                environment[engine.username_key] = values["username"]
            if engine.database_key:
                environment[engine.database_key] = values["database"]
            if engine.root_key:
                environment[engine.root_key] = secrets.token_urlsafe(32)
            try:
                with transaction.atomic():
                    app = Application(
                        scope=scope, slug=values["slug"], image=engine.image, port=engine.port,
                        database_engine=engine_id, database_node_id=values["node"], environment=environment,
                        volumes=[{"name": "data", "target": engine.data_path, "read_only": False}],
                        healthcheck=engine.healthcheck, health_start_period=90,
                    )
                    admit(app)
                    app.save()
            except PolicyError as exc:
                form.add_error(None, str(exc))
            except IntegrityError:
                form.add_error("slug", "This service name is already in use.")
            else:
                app.assigned_members.add(request.user)
                audit.record(request, "database.create", target=app, detail={"engine": engine_id})
                messages.success(request, "Database configured. Deploy it to start the service.")
                return redirect("deployments:detail", pk=app.pk)
    if getattr(request, "management_panel", False):
        return panel_response(f"Configure {engine.name}", sections=[form_schema(form, submit="Create database")],
                              extra={"note": f"{engine.description} Image {engine.image}"},
                              invalid=form.is_bound and bool(form.errors))
    return render(request, "deployments/database_configure.html", {
        "scope": scope, "engine": engine, "form": form, "nodes": nodes,
    })


class BackupScheduleForm(StyledForm, forms.Form):
    interval = forms.TypedChoiceField(
        label="Backup frequency", coerce=int,
        choices=[(0, "Manual only"), *DatabaseBackupSchedule._meta.get_field("interval_hours").choices],
    )
    storage_connection = forms.ModelChoiceField(
        label="Backup destination", queryset=BackupStorageConnection.objects.none(), required=False,
        empty_label="Keep backups on the manager volume",
        help_text="Choose an S3 connection to copy each archive to object storage.",
    )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["storage_connection"].queryset = BackupStorageConnection.objects.all()


class RestoreForm(StyledForm, forms.Form):
    target = forms.RegexField(
        TARGET, label="New database name", max_length=32,
        help_text="Start with a lowercase letter. Use lowercase letters, digits, and underscores.",
    )


@staff_required
@never_cache
@require_GET
def backup_storage(request, pk=None):
    """React owns S3 connection management; this keeps named routes stable."""
    return redirect("core:dashboard")


@staff_required
@never_cache
@require_http_methods(["GET", "POST"])
def backups(request, pk):
    app = get_object_or_404(Application.objects.select_related("scope__project"), pk=pk, database_engine__in=DATABASE_TEMPLATES)
    supported = app.database_engine in SUPPORTED
    schedule = DatabaseBackupSchedule.objects.filter(application=app,database_name='').first()
    schedule_form = BackupScheduleForm(initial={
        "interval": schedule.interval_hours if schedule else 0,
        "storage_connection": app.backup_storage_id,
    })
    if request.method == "POST":
        if not supported:
            raise Http404
        action = request.POST.get("action")
        if action == "schedule":
            schedule_form = BackupScheduleForm(request.POST)
            if schedule_form.is_valid():
                hours = schedule_form.cleaned_data["interval"]
                storage = schedule_form.cleaned_data["storage_connection"]
                app.backup_storage = storage
                app.save(update_fields=["backup_storage", "updated_at"])
                if hours:
                    DatabaseBackupSchedule.objects.update_or_create(application=app,database_name='', defaults={
                        "interval_hours": hours, "next_run": timezone.now() + timedelta(hours=hours),
                    })
                else:
                    DatabaseBackupSchedule.objects.filter(application=app,database_name='').delete()
                audit.record(request, "database.backup.schedule", target=app, detail={
                    "interval_hours": hours, "storage_connection_id": storage.pk if storage else None,
                })
                messages.success(request, "Backup schedule saved.")
                return redirect("deployments:database_backups", pk=pk)
        elif action in {"backup", "restore"}:
            source, target = None, ""
            if action == "restore":
                try:
                    source_id = int(request.POST.get("source", ""))
                except ValueError:
                    raise Http404 from None
                source = get_object_or_404(app.backup_runs, pk=source_id,
                                           state=DatabaseBackupRun.State.READY, source__isnull=True)
                form = RestoreForm(request.POST)
                if not form.is_valid():
                    messages.error(request, "Enter a valid new database name.")
                    return redirect("deployments:database_backups", pk=pk)
                target = form.cleaned_data["target"]
            try:
                with transaction.atomic():
                    run = DatabaseBackupRun.objects.create(
                        application=app, source=source, target=target,
                        storage_connection_id=app.backup_storage_id,
                    )
                    transaction.on_commit(lambda: enqueue(run))
            except IntegrityError:
                messages.error(request, "A database operation is already queued or running.")
            else:
                audit.record(request, f"database.{action}", target=app, detail={"run_id": run.pk})
                messages.success(request, "Database operation queued.")
            return redirect("deployments:database_backups", pk=pk)
        else:
            raise Http404

    return render(request, "deployments/database_backups.html", {
        "app": app, "supported": supported, "schedule": schedule, "schedule_form": schedule_form,
        "runs": app.backup_runs.order_by("-pk")[:50],
    })


@staff_required
@never_cache
@require_GET
def download_backup(request, pk, run_id):
    if not has_permission(request.user, "backups.download"):
        raise PermissionDenied
    run = get_object_or_404(DatabaseBackupRun.objects.select_related("storage_connection"), pk=run_id,
                             application_id=pk, state=DatabaseBackupRun.State.READY, source__isnull=True)
    archive = archive_path(run)
    if not archive.exists() and run.storage_connection_id and run.storage_key:
        try:
            download_file(run.storage_connection, run.storage_key, archive)
        except BackupStorageError:
            raise Http404 from None
    try:
        archive_file = archive.open("rb")
    except FileNotFoundError:
        raise Http404 from None
    audit.record(request, "database.backup.download", target=run.application, detail={"run_id": run.pk})
    return FileResponse(archive_file, as_attachment=True, filename=f"database-{pk}-{run_id}.dump")


@staff_required
@never_cache
@require_http_methods(["GET", "POST"])
def webhooks(request, pk):
    app = get_object_or_404(Application, pk=pk, database_engine__in=DATABASE_TEMPLATES)
    token = ""
    if request.method == "POST":
        action = request.POST.get("action")
        if action == "rotate":
            token = secrets.token_urlsafe(32)
            app.database_webhook_digest = hashlib.sha256(token.encode()).hexdigest()
        elif action == "revoke":
            app.database_webhook_digest = ""
        else:
            raise Http404
        app.save(update_fields=["database_webhook_digest"])
        audit.record(request, f"database.webhook.{action}", target=app)
        if not token:
            return redirect("deployments:database_webhooks", pk=pk)
    if getattr(request, "management_panel", False):
        return panel_response("Database webhooks", rows=[{
            "title": "Deploy webhook", "detail": request.build_absolute_uri(
                reverse("deployments:trigger_database_webhook", args=[pk]),
            ),
        }], extra={
            "secret": token,
            "action": {"label": "Rotate token" if app.database_webhook_digest else "Generate token",
                       "fields": {"action": "rotate"}},
            "secondary_action": {"label": "Revoke token", "fields": {"action": "revoke"}}
            if app.database_webhook_digest else None,
        })
    return render(request, "deployments/database_webhooks.html", {
        "app": app, "token": token,
        "webhook_url": request.build_absolute_uri(reverse("deployments:trigger_database_webhook", args=[pk])),
    })


@csrf_exempt
@never_cache
@require_POST
def trigger_webhook(request, pk):
    app = get_object_or_404(Application, pk=pk, database_engine__in=DATABASE_TEMPLATES)
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    digest = hashlib.sha256(token.encode()).hexdigest()
    if scheme.lower() != "bearer" or not secrets.compare_digest(app.database_webhook_digest, digest):
        return JsonResponse({"error": "A valid webhook token is required."}, status=401)
    try:
        job = queue_deployment(app, Deployment.Operation.DEPLOY)
    except DeploymentConflict:
        return JsonResponse({"error": "A deployment is already in progress."}, status=409)
    except DeploymentQueueError:
        return JsonResponse({"error": "Could not queue the deployment."}, status=503)
    audit.record(request, "database.webhook.deploy", target=app, detail={"deployment_id": job.pk})
    return JsonResponse({"deployment_id": job.pk}, status=202)
