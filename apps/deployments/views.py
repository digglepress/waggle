import json

from django.conf import settings
from django.contrib import messages
from django.contrib.auth.decorators import login_required, user_passes_test
from django.core import signing
from django.core.exceptions import PermissionDenied
from django.core.paginator import Paginator
from django.db import IntegrityError, transaction
from django.db.models.deletion import ProtectedError
from django.http import Http404, HttpResponseBadRequest, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from django.views.decorators.cache import never_cache
from django.views.decorators.debug import sensitive_post_parameters
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from apps.core import audit
from apps.core.access import has_permission
from apps.core.logs import deployment_log_path
from apps.core.management_panels import form_schema, panel_response
from apps.core.orchestration import get_orchestrator
from apps.deployments import git_oauth
from apps.deployments.database_templates import DATABASE_TEMPLATES
from apps.deployments.domains import (
    DomainForm,
    domain_options,
    service_hostnames,
    service_tls_enabled,
)
from apps.deployments.envvars import (
    TextVariablesForm,
    VariablesFormSet,
    format_dotenv,
    parse_variable_items,
)
from apps.deployments.forms import (
    HEALTH_FIELDS,
    ApplicationForm,
    ConnectionForm,
    HealthcheckForm,
    NameForm,
)
from apps.deployments.live_logs import deployment_events, response, runtime_tail
from apps.deployments.models import (
    ACTIVE_DEPLOYMENT_STATES,
    Application,
    Deployment,
    Environment,
    Project,
    SourceConnection,
    Tag,
)
from apps.deployments.queueing import (
    DeploymentConflict,
    DeploymentQueueError,
    create_deployment,
    enqueue_deployment,
    queue_deployment,
)
from apps.deployments.scheduling import SCHEDULING_FIELDS, PolicyError, admit, lock_scope
from apps.deployments.service_deletion import deletion_volumes
from apps.deployments.services import (
    DeploymentError,
    database_mounts_valid,
    owned_service,
    service_name,
)
from apps.deployments.volume_forms import MountFormSet, mount_initial
from orchestrator.errors import OrchestratorError

staff_required = user_passes_test(lambda user: user.is_active and user.is_staff)


@login_required
def index(request):
    tag = request.GET.get("tag", "").strip().lower()[:36]
    matches = Application.objects.filter(tags__name=tag).select_related("scope__project") if tag else []
    return render(request, "deployments/index.html", {
        "projects": Project.objects.all(), "tags": Tag.objects.filter(application__isnull=False).distinct(),
        "tag": tag, "matches": matches,
    })


@staff_required
@require_http_methods(["GET", "POST"])
def new_project(request):
    return _name(request)


@login_required
def project(request, pk):
    item = get_object_or_404(Project, pk=pk)
    return render(request, "deployments/project.html", {"project": item})


@staff_required
@require_http_methods(["GET", "POST"])
def new_environment(request, project_id):
    return _name(request, get_object_or_404(Project, pk=project_id))


def _name(request, parent=None):
    form = NameForm(request.POST if request.method == "POST" else None, project=parent)
    if request.method == "POST" and form.is_valid():
        try:
            item = form.save()
        except IntegrityError:
            form.add_error("name", "A name with this URL slug already exists.")
        else:
            audit.record(
                request,
                "environment.create" if parent else "project.create",
                target=item,
            )
            return redirect("deployments:environment" if parent else "deployments:project", pk=item.pk)
    return render(request, "deployments/form.html", {
        "form": form, "heading": "New environment" if parent else "New project", "project": parent,
    })


@login_required
def environment(request, pk):
    scope = get_object_or_404(Environment.objects.select_related("project"), pk=pk)
    apps = list(scope.services.prefetch_related("tags"))
    statuses = {}
    error = ""
    if apps:
        try:
            statuses = {service.name: service for service in get_orchestrator().list_services()}
        except OrchestratorError:
            error = "Swarm status is unavailable right now."
    return render(request, "deployments/environment.html", {
        "scope": scope, "error": error,
        "rows": [(app, statuses.get(service_name(app))) for app in apps],
    })


@staff_required
def choose_source(request, env_id):
    scope = get_object_or_404(Environment.objects.select_related("project"), pk=env_id)
    return render(request, "deployments/choose_source.html", {"scope": scope, "engines": DATABASE_TEMPLATES})


@staff_required
@require_GET
def integrations(request, section=None):
    # ReactDashboardMiddleware serves the canonical page for authorized users.
    if section is None:
        raise PermissionDenied
    return redirect(reverse("deployments:integrations", query=request.GET, fragment=section))


@staff_required
@require_http_methods(["GET", "POST"])
def new_connection(request, kind):
    label = _kind_label(kind)
    if kind == SourceConnection.Kind.GIT and request.method == "GET" and not request.GET.get("manual"):
        return redirect(reverse("deployments:integrations", query={"environment": request.GET.get("environment", "")}))
    form = ConnectionForm(request.POST if request.method == "POST" else None, kind=kind)
    if request.method == "POST" and form.is_valid():
        item = form.save()
        audit.record(request, "connection.create", target=item,
                     detail={"kind": item.kind, "host": item.host})
        env = request.GET.get("environment", "")
        if env.isascii() and env.isdecimal() and len(env) < 19 and Environment.objects.filter(pk=env).exists():
            if kind == SourceConnection.Kind.REGISTRY and request.GET.get("for") == "build":
                return redirect(reverse("deployments:new", args=[env, "git"], query={"build_registry": item.pk}))
            return redirect("deployments:new", env_id=env, kind=kind)
        return redirect(reverse("deployments:integrations", fragment="git" if kind == SourceConnection.Kind.GIT else "registries"))
    return _connection_form(request, form, f"Connect {label}")


@staff_required
@require_http_methods(["GET", "POST"])
def edit_connection(request, pk):
    item = get_object_or_404(SourceConnection, pk=pk)
    if item.oauth_provider:
        return redirect("deployments:integrations")
    form = ConnectionForm(
        request.POST if request.method == "POST" else None, kind=item.kind, instance=item,
    )
    if request.method == "POST" and form.is_valid():
        form.save()
        audit.record(request, "connection.update", target=item,
                     detail={"kind": item.kind, "host": item.host})
        messages.success(request, "Source connection saved.")
        return redirect(reverse("deployments:integrations", fragment="git" if item.kind == SourceConnection.Kind.GIT else "registries"))
    return _connection_form(request, form, f"Edit {item.get_kind_display()}")


@staff_required
@require_POST
def remove_registry(request, pk):
    item = get_object_or_404(SourceConnection, pk=pk, kind=SourceConnection.Kind.REGISTRY)
    try:
        with transaction.atomic():
            audit.record(request, "connection.delete", target=item, detail={"kind": item.kind, "host": item.host})
            item.delete()
    except ProtectedError:
        messages.error(request, "This registry is used by a service. Choose another registry on that service first.")
    else:
        messages.success(request, "Registry connection removed.")
    return redirect(reverse("deployments:integrations", fragment="registries"))


def _connection_form(request, form, heading):
    response = render(request, "deployments/form.html", {"form": form, "heading": heading})
    response["Cache-Control"] = "no-store"
    return response


def _kind_label(kind):
    try:
        return SourceConnection.Kind(kind).label
    except ValueError:
        raise Http404 from None


@staff_required
@never_cache
@require_http_methods(["GET", "POST"])
@sensitive_post_parameters()
def edit(request, pk=None, env_id=None, kind=None):
    app = get_object_or_404(Application, pk=pk) if pk is not None else None
    if app:
        scope = app.scope
        kind = SourceConnection.Kind.GIT if app.repository else SourceConnection.Kind.REGISTRY
    else:
        scope = get_object_or_404(Environment.objects.select_related("project"), pk=env_id)
    label = _kind_label(kind)
    initial = {}
    if not app and kind == SourceConnection.Kind.GIT:
        for field in ("connection", "build_registry"):
            selected = request.GET.get(field, "")
            if selected.isascii() and selected.isdecimal() and len(selected) < 19:
                initial[field] = selected
    form = ApplicationForm(
        request.POST if request.method == "POST" else None, instance=app, scope=scope, kind=kind,
        initial=initial,
    )
    mounts = variables = inline_env = None
    if not app:
        mounts = MountFormSet(request.POST if "mounts-TOTAL_FORMS" in request.POST else None, prefix="mounts")
        variables = VariablesFormSet(
            request.POST if "variables-TOTAL_FORMS" in request.POST else None, prefix="variables",
        )
        if getattr(request, "management_panel", False):
            inline_env = TextVariablesForm(request.POST if "variables" in request.POST else None)
    if request.method == "POST" and all(
        item.is_valid() for item in (form, mounts, variables, inline_env) if item is not None and item.is_bound
    ):
        structured_environment = None
        if inline_env is not None and inline_env.is_bound and request.POST.get("variables_items"):
            try:
                structured_environment = parse_variable_items(json.loads(request.POST["variables_items"]))
            except (TypeError, ValueError, json.JSONDecodeError) as exc:
                inline_env.add_error("variables", str(exc))
        if inline_env is not None and inline_env.errors:
            structured_environment = None
        if mounts is not None and mounts.is_bound:
            form.instance.volumes = mounts.mounts
        if variables is not None and variables.is_bound:
            form.instance.environment = variables.variables
        if inline_env is not None and inline_env.is_bound:
            form.instance.environment = structured_environment[0] if structured_environment else inline_env.cleaned_data["variables"]
            if structured_environment:
                form.instance.environment_meta = structured_environment[1]
        if not inline_env or not inline_env.errors:
            try:
                with transaction.atomic():
                    admit(form.instance)
                    item = form.save()
            except PolicyError as exc:
                form.add_error(None, str(exc))
            except IntegrityError:
                form.add_error(None, "The service name or hostname is already in use.")
            else:
                audit.record(
                    request,
                    "service.update" if app else "service.create",
                    target=item,
                    detail={"kind": kind, "replicas": item.replicas, "port": item.port},
                )
                return redirect("deployments:detail" if app else "deployments:variables", pk=item.pk)
    if getattr(request, "management_panel", False):
        links = []
        if has_permission(request.user, "integrations.manage"):
            git = kind == SourceConnection.Kind.GIT
            integration_url = reverse(
                "deployments:integrations", query={"environment": scope.pk} if git else None,
                fragment="git" if git else "registries",
            )
            links.append({"label": "Integrations", "href": integration_url})
        fields = form_schema(form, submit="Save service")
        service_fields = (
            ("connection", "repository", "git_branch", "slug", "revision", "tags", "submodule_connections")
            if kind == SourceConnection.Kind.GIT else ("slug", "connection", "image", "tags")
        )
        docker_fields = [
            name for name in form.fields if name not in (*service_fields, *HEALTH_FIELDS, *SCHEDULING_FIELDS, "container_init")
        ]
        fields["groups"] = [
            {"title": "Service configuration", "names": service_fields},
            {"title": "Docker settings", "names": [*docker_fields, "container_init"]},
            {"title": "Scheduling", "names": [key for key in SCHEDULING_FIELDS if key in form.fields]},
        ]
        extra = {"git_accounts": list(form.oauth_accounts)}
        if inline_env:
            environment_fields = form_schema(inline_env)["fields"]
            fields["fields"].extend(environment_fields)
            fields["groups"].extend([
                {"title": "Health checks", "names": HEALTH_FIELDS},
                {"title": "Environment variables", "names": [item["name"] for item in environment_fields]},
            ])
            extra["mount_fields"] = form_schema(mounts.empty_form)["fields"]
            extra["mounts"] = [form_schema(item)["fields"] for item in mounts.forms]
            fields["errors"].extend(mounts.non_form_errors())
        return panel_response(
            f"Edit {app.slug}" if app else f"New service · {label}",
            sections=[fields], links=links, extra=extra,
            invalid=form.is_bound and bool(
                fields["errors"] or any(item.errors for item in (form, mounts, inline_env) if item is not None)
            ),
        )
    return render(request, "deployments/form.html", {
        "form": form, "app": app, "scope": scope, "kind": kind,
        "heading": f"Edit {app.slug}" if app else f"New service · {label}",
        "needs_build_registry": kind == SourceConnection.Kind.GIT and not settings.REGISTRY_HOST
        and not form.fields["build_registry"].queryset.exists(),
        "oauth_accounts": form.oauth_accounts,
        "mounts": mounts, "variables": variables,
    })


@staff_required
@require_http_methods(["GET", "POST"])
def health_checks(request, pk):
    app = get_object_or_404(Application.objects.select_related("scope__project"), pk=pk)
    form = HealthcheckForm(request.POST if request.method == "POST" else None, instance=app)
    if request.method == "POST" and form.is_valid():
        form.save(commit=False).save(update_fields=[*HEALTH_FIELDS, "updated_at"])
        audit.record(request, "service.health_check", target=app, detail={"configured": bool(app.healthcheck or app.probes), "probes": sorted(app.probes)})
        messages.success(request, "Health check settings saved. Deploy the service to apply them.")
        return redirect("deployments:health_checks", pk=pk)
    return render(request, "deployments/health_checks.html", {"app": app, "form": form})


@staff_required
@require_http_methods(["GET", "POST"])
@sensitive_post_parameters()
def variables(request, pk):
    app = get_object_or_404(Application, pk=pk)
    mode = request.GET.get("mode", "form")
    if mode not in {"form", "text"}:
        raise Http404
    data = request.POST if request.method == "POST" else None
    if mode == "text":
        form = TextVariablesForm(data, initial={"variables": format_dotenv(app.environment)})
    else:
        initial = [{"name": name, "value": value} for name, value in app.environment.items()]
        form = VariablesFormSet(data, initial=initial, prefix="variables")
    if data is not None and form.is_valid():
        app.environment = form.cleaned_data["variables"] if mode == "text" else form.variables
        old_metadata = app.environment_meta or {}
        app.environment_meta = {key: old_metadata[key] for key in app.environment if key in old_metadata}
        updates = ["environment", "environment_meta", "updated_at"]
        app.save(update_fields=updates)
        audit.record(request, "service.variables", target=app,
                     detail={"mode": mode, "keys": sorted(app.environment)})
        messages.success(request, "Runtime variables saved. Deploy the service to apply them.")
        return redirect("deployments:detail", pk=pk)
    response = render(request, "deployments/variables.html", {
        "app": app, "form": form, "mode": mode,
    })
    response["Cache-Control"] = "no-store"
    return response


@staff_required
@require_http_methods(["GET", "POST"])
def volumes(request, pk):
    app = get_object_or_404(Application.objects.select_related("scope__project"), pk=pk)
    if request.method == "POST" and request.POST.get("version") != app.updated_at.isoformat():
        messages.error(request, "The service changed while you were editing. Review the current volumes and try again.")
        return redirect("deployments:volumes", pk=pk)
    mounts = MountFormSet(
        request.POST if request.method == "POST" else None,
        prefix="mounts", initial=mount_initial(app.volumes),
    )
    if request.method == "POST" and mounts.is_valid():
        if not database_mounts_valid(app, mounts.mounts):
            messages.error(request, "Keep the original writable data volume mounted at the database data path.")
            return redirect("deployments:volumes", pk=pk)
        try:
            with transaction.atomic():
                app.volumes = mounts.mounts
                admit(app)
                changed = Application.objects.filter(pk=pk, updated_at=app.updated_at).update(
                    volumes=app.volumes, updated_at=timezone.now(),
                )
        except PolicyError as exc:
            messages.error(request, str(exc))
            return redirect("deployments:volumes", pk=pk)
        if changed:
            audit.record(request, "service.volumes", target=app, detail={"mount_count": len(mounts.mounts)})
            messages.success(request, "Volumes saved. Deploy the service to apply the changes.")
        else:
            messages.error(request, "The service changed while you were editing. Review the current volumes and try again.")
        return redirect("deployments:volumes", pk=pk)
    return render(request, "deployments/volumes.html", {"app": app, "mounts": mounts})


@login_required
def detail(request, pk):
    app = get_object_or_404(Application, pk=pk)
    service, cluster_error = None, None
    if app.deployments.filter(
        state__in=(*ACTIVE_DEPLOYMENT_STATES, Deployment.State.SUBMITTED)
    ).exists():
        try:
            service = owned_service(get_orchestrator(), app)
        except OrchestratorError as exc:
            cluster_error = str(exc)
    return render(request, "deployments/detail.html", {
        "app": app, "jobs": app.deployments.defer("spec")[:5],
        "database_host": service_name(app) if app.database_engine else "",
        "service": service, "cluster_error": cluster_error,
        "hostnames": sorted(service_hostnames(service.labels)) if service else [],
        "active_tls": (settings.CADDY_EDGE or service_tls_enabled(service.labels)) if service else False,
    })


@staff_required
@require_http_methods(["GET", "POST"])
def domains(request, pk, domain_id=None):
    app = get_object_or_404(Application.objects.select_related("scope__project"), pk=pk)
    if app.database_engine:
        raise Http404
    if request.method == "POST":
        action = request.POST.get("action", "save")
        if action not in {"save", "delete"} or (action == "delete" and domain_id is None):
            return HttpResponseBadRequest()
        job = None
        try:
            with transaction.atomic():
                domain = get_object_or_404(app.domains, pk=domain_id) if domain_id is not None else None
                form = DomainForm(request.POST if action == "save" else None, app=app, instance=domain)
                if action == "delete" or form.is_valid():
                    if action == "delete":
                        domain.delete()
                    elif domain and not form.has_changed():
                        return redirect("deployments:domains", pk=pk)
                    else:
                        form.save()
                    job = create_deployment(app, Deployment.Operation.DEPLOY)
        except IntegrityError:
            messages.error(request, "That hostname was assigned to another service. Refresh and try again.")
        except DeploymentConflict:
            messages.error(request, "A deployment is already in progress. Try again when it finishes.")
        except git_oauth.GitProviderError as exc:
            messages.error(request, str(exc))
        else:
            if job is None:
                return _domain_page(request, app, form, domain_id)
            audit.record(request, "service.domains", target=app,
                         detail={"action": action, "deployment_id": job.pk, "hostnames": job.spec["domains"]})
            try:
                enqueue_deployment(job)
            except DeploymentQueueError:
                messages.error(request, "Domain change saved, but the deployment could not be queued. Use Deploy to retry.")
            else:
                messages.success(request, "Domain change saved. Deployment queued.")
        return redirect("deployments:domains", pk=pk)

    domain = get_object_or_404(app.domains, pk=domain_id) if domain_id is not None else None
    return _domain_page(request, app, DomainForm(app=app, instance=domain), domain_id)


def _domain_page(request, app, form, domain_id):
    active_tls = False
    active_options = "{}"
    try:
        service = owned_service(get_orchestrator(), app)
        active = sorted(service_hostnames(service.labels)) if service else []
        active_tls = (settings.CADDY_EDGE or service_tls_enabled(service.labels)) if service else False
        if service:
            active_options = service.labels.get("bumblecd.domain-options", "{}")
    except OrchestratorError:
        active = None
    configured = list(app.domains.all())
    pending_job = app.deployments.filter(state__in=ACTIVE_DEPLOYMENT_STATES).order_by("-pk").first()
    latest_job = pending_job or app.deployments.order_by("-pk").first()
    if getattr(request, "management_panel", False):
        return panel_response(
            f"{app.slug} · Domains",
            sections=[form_schema(form, submit="Save domain")],
            rows=[
                {"title": domain.hostname, "detail": domain.path_prefix or "/", "href": reverse(
                    "deployments:edit_domain", args=[app.pk, domain.pk],
                )} for domain in configured
            ],
            links=[{"label": "Add domain", "href": reverse("deployments:domains", args=[app.pk])}],
            extra={"note": "Live routes: " + (", ".join(active) if active else "None reported"),
                   "delete_domain": domain_id is not None},
            invalid=form.is_bound and bool(form.errors),
        )
    return render(request, "deployments/domains.html", {
        "app": app, "form": form, "active": active,
        "domains": configured, "editing_domain_id": domain_id, "pending_job": pending_job, "latest_job": latest_job,
        "has_pending": active is not None and (
            [domain.hostname for domain in configured] != active
            or json.dumps(domain_options(configured), sort_keys=True) != active_options
        ),
        "active_tls": active_tls, "route_tls": settings.ROUTE_TLS,
        "caddy_edge": settings.CADDY_EDGE,
        "cert_resolver": settings.TRAEFIK_CERT_RESOLVER,
    })


@staff_required
def history(request, pk):
    app = get_object_or_404(Application, pk=pk)
    page = Paginator(app.deployments.defer("spec"), 25).get_page(request.GET.get("page"))
    return render(request, "deployments/history.html", {"app": app, "page": page})


@staff_required
@require_POST
def launch(request, pk):
    return _queue(request, pk, Deployment.Operation.DEPLOY)


@staff_required
@require_http_methods(["GET", "POST"])
def delete_service(request, pk):
    app = get_object_or_404(Application.objects.select_related("scope__project"), pk=pk, database_engine="")
    try:
        volumes = deletion_volumes(app)
    except DeploymentError as exc:
        messages.error(request, str(exc))
        return redirect("deployments:detail", pk=pk)
    confirmation = {"app": pk, "slug": app.slug, "volumes": volumes}
    if request.method == "POST":
        try:
            previous = signing.loads(request.POST.get("confirmation", ""), salt="service-deletion")
        except signing.BadSignature:
            previous = None
        if previous != confirmation or request.POST.get("name") != app.slug:
            messages.error(request, "Review the current volume list and enter the exact service name.")
        else:
            remove_volumes = request.POST.get("remove_volumes") in {"1", "on"}
            try:
                with transaction.atomic():
                    lock_scope(app.scope_id)
                    if app.rollouts.filter(finished=False).exists():
                        raise PolicyError("Finish the staged deployment first.")
                    if app.job_runs.filter(finished_at=None).exists():
                        raise PolicyError("Wait for active jobs to finish or cancel them first.")
                    job = Deployment.objects.create(
                        application=app, operation=Deployment.Operation.DELETE,
                        spec={"delete_volumes": volumes if remove_volumes else None},
                    )
            except PolicyError as exc:
                messages.error(request, str(exc))
            except IntegrityError:
                messages.error(request, "This service already has an operation in progress.")
            else:
                audit.record(request, "service.delete", target=app, detail={
                    "deployment_id": job.pk, "volumes": volumes if remove_volumes else [],
                })
                try:
                    enqueue_deployment(job)
                except DeploymentQueueError:
                    messages.error(request, "Could not queue service deletion.")
                else:
                    messages.success(request, "Service deletion queued. Refresh to check progress.")
                    return redirect("deployments:environment", pk=app.scope_id)
    if getattr(request, "management_panel", False):
        from django import forms

        form = forms.Form()
        form.fields["name"] = forms.CharField(label=f"Type {app.slug} to confirm")
        if volumes:
            form.fields["remove_volumes"] = forms.BooleanField(label="Also delete the named volumes", required=False)
        return panel_response(
            f"Delete {app.slug}", sections=[form_schema(form, submit="Delete service", fixed={
                "confirmation": signing.dumps(confirmation, salt="service-deletion"),
            })], rows=[{"title": volume} for volume in volumes],
            extra={"note": "This removes the service and its deployment history. Selected volume data is permanently deleted."},
        )
    return render(request, "deployments/delete_service.html", {
        "app": app, "volumes": volumes, "confirmation": signing.dumps(confirmation, salt="service-deletion"),
    })


@staff_required
@require_POST
def lifecycle(request, pk):
    app = get_object_or_404(Application, pk=pk)
    operation = request.POST.get("operation")
    if operation not in {Deployment.Operation.STOP, Deployment.Operation.RESTART, Deployment.Operation.NO_CACHE}:
        return HttpResponseBadRequest("Unknown service action.")
    if operation == Deployment.Operation.NO_CACHE and not app.repository:
        return HttpResponseBadRequest("Build cache can only be bypassed for Git services.")
    return _queue(request, pk, operation)


@staff_required
@require_POST
def revert(request, pk):
    return _queue(request, pk, Deployment.Operation.ROLLBACK)


@staff_required
@require_POST
def revert_to(request, pk, job_id):
    target = get_object_or_404(
        Deployment.objects.exclude(image=""), pk=job_id, application_id=pk,
        state=Deployment.State.SUBMITTED,
    )
    return _queue(request, pk, Deployment.Operation.ROLLBACK, target=target)


def _queue(request, pk, operation, *, target=None):
    app = get_object_or_404(Application, pk=pk)
    try:
        job = queue_deployment(app, operation, target=target)
    except DeploymentConflict as exc:
        messages.error(request, str(exc) or "This application already has a deployment in progress.")
        return redirect("deployments:detail", pk=pk)
    except DeploymentQueueError:
        messages.error(request, "Could not queue deployment.")
        return redirect("deployments:detail", pk=pk)
    except git_oauth.GitProviderError as exc:
        messages.error(request, str(exc))
        return redirect("deployments:detail", pk=pk)
    audit.record(
        request,
        f"deployment.{operation}",
        target=app,
        detail={
            "deployment_id": job.pk,
            "rollback_target": target.pk if target else None,
        },
    )
    return redirect("deployments:job", pk=pk, job_id=job.pk)


@staff_required
@require_http_methods(["GET", "POST"])
def notifications(request):
    if request.method == "POST":
        request.session["notifications_read_at"] = timezone.now().isoformat()
        return redirect("deployments:notifications")
    seen = parse_datetime(request.session.get("notifications_read_at", ""))
    events = Deployment.objects.filter(
        state__in=[Deployment.State.SUBMITTED, Deployment.State.FAILED],
    ).select_related("application").defer("spec").order_by("-updated_at")
    page = Paginator(events, 25).get_page(request.GET.get("page"))
    if getattr(request, "management_panel", False):
        return panel_response("Notifications", rows=[
            {"title": f"{item.application.slug} · {item.status_label}",
             "detail": ("New · " if not seen or item.updated_at > seen else "") + item.updated_at.isoformat(),
             "href": reverse("deployments:job", args=[item.application_id, item.pk])}
            for item in page
        ], extra={"action": {"label": "Mark all as read", "fields": {}}, "page": page.number,
                  "pages": page.paginator.num_pages})
    return render(request, "deployments/notifications.html", {"page": page, "seen": seen})


@staff_required
def tasks(request, pk):
    app = get_object_or_404(Application.objects.select_related("scope__project"), pk=pk)
    rows, error = [], ""
    try:
        orchestrator = get_orchestrator()
        service = owned_service(orchestrator, app)
        if service:
            nodes = {node.id: node.hostname for node in orchestrator.list_nodes()}
            rows = [(task, nodes.get(task.node_id, task.node_id))
                    for task in orchestrator.service_tasks(service.id)
                    if task.desired_state == "running"]
    except OrchestratorError:
        error = "Container status is unavailable right now."
    return render(request, "deployments/tasks.html", {"app": app, "rows": rows, "error": error})


@staff_required
@never_cache
def logs(request, pk):
    app = get_object_or_404(Application, pk=pk)
    return render(request, "deployments/logs.html", {"app": app})


@staff_required
@never_cache
@require_GET
def runtime_stream(request, pk):
    app = get_object_or_404(Application, pk=pk)
    try:
        orchestrator = get_orchestrator()
        service = owned_service(orchestrator, app)
        if service is None:
            return JsonResponse({"error": "No Swarm service found."}, status=404)
        return JsonResponse({"output": runtime_tail(orchestrator, service.id, app)})
    except OrchestratorError:
        return JsonResponse({"error": "Runtime logs are temporarily unavailable."}, status=503)


@staff_required
def deployment_stream(request, pk, job_id):
    item = get_object_or_404(Deployment.objects.defer("spec"), pk=job_id, application_id=pk)
    return response(deployment_events(item.pk, request.headers.get("Last-Event-ID", "")))


@staff_required
def job(request, pk, job_id):
    item = get_object_or_404(Deployment.objects.select_related("application"), pk=job_id,
                             application_id=pk)
    try:
        with deployment_log_path(item.pk).open("rb") as log:
            log.seek(max(0, log.seek(0, 2) - 64 * 1024))
            output = log.read(64 * 1024).decode("utf-8", "replace")
    except FileNotFoundError:
        output = ""
    response = render(request, "deployments/job.html", {"job": item, "output": output})
    response["Cache-Control"] = "no-store"
    return response
