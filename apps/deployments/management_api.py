"""DRF management endpoints backed by existing Waggle operations."""

from datetime import timedelta

from django.core.paginator import Paginator
from django.db import IntegrityError, transaction
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.urls import path, reverse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.permissions import IsAdminUser
from rest_framework.response import Response

from apps.core import audit
from apps.core.orchestration import get_orchestrator
from apps.deployments import api, git_oauth, git_views, terminal_views
from apps.deployments.database_backups import SUPPORTED, enqueue
from apps.deployments.database_views import BackupScheduleForm, RestoreForm
from apps.deployments.envvars import SwarmSecretsForm, TextVariablesForm, format_dotenv
from apps.deployments.forms import HEALTH_FIELDS, ConnectionForm, HealthcheckForm
from apps.deployments.live_logs import runtime_tail
from apps.deployments.models import (
    Application,
    DatabaseBackupRun,
    DatabaseBackupSchedule,
    SourceConnection,
)
from apps.deployments.services import database_mounts_valid, owned_service
from apps.deployments.ui_api import SessionView
from apps.deployments.volume_forms import MAX_MOUNTS, MountForm, mount_initial
from apps.servers.constants import STEP_IDS, STEP_TITLES
from apps.servers.forms import ServerForm
from apps.servers.models import Server, SSHKey
from apps.servers.views import _step_state, onboard_server
from orchestrator.errors import OrchestratorError


class StaffView(SessionView):
    permission_classes = [IsAdminUser]


class ReplicaInput(serializers.Serializer):
    task = serializers.CharField(max_length=64)


class CommandInput(ReplicaInput):
    command = serializers.CharField(max_length=terminal_views.COMMAND_LIMIT, trim_whitespace=False, write_only=True)


class BrowseInput(ReplicaInput):
    action = serializers.ChoiceField(choices=["list", "preview"])
    path = serializers.CharField(max_length=1024, trim_whitespace=False)


class ContainerAccess(StaffView):
    def get(self, request, pk, mode):
        app = get_object_or_404(Application, pk=pk)
        rows, error = terminal_views.replica_rows(app)
        return Response({"name": app.slug, "error": error,
                         "replicas": [{"id": item.id, "node": node} for item, node in rows]})

    def post(self, request, pk, mode):
        app = get_object_or_404(Application, pk=pk)
        serializer = CommandInput(data=request.data) if mode == "terminal" else BrowseInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        if mode == "terminal":
            return terminal_views.execute_command(request, app, values["task"], values["command"])
        return terminal_views.browse_container(request, app, values["task"], values["action"], values["path"])


class Backups(StaffView):
    def get(self, request, pk):
        app = get_object_or_404(Application.objects.exclude(database_engine=""), pk=pk)
        schedule = DatabaseBackupSchedule.objects.filter(application=app).first()
        return Response({
            "name": app.slug, "supported": app.database_engine in SUPPORTED,
            "interval": schedule.interval_hours if schedule else 0,
            "next_run": schedule.next_run.isoformat() if schedule else None,
            "runs": [{
                "id": run.pk, "state": run.state, "label": run.get_state_display(),
                "target": run.target, "error": run.error, "size": run.size,
                "created_at": run.created_at.isoformat(),
                "download": reverse("deployments:download_database_backup", args=[pk, run.pk])
                if run.state == run.State.READY and not run.source_id else None,
            } for run in app.backup_runs.order_by("-pk")[:50]],
        })

    def post(self, request, pk):
        app = get_object_or_404(Application, pk=pk, database_engine__in=SUPPORTED)
        if not isinstance(request.data, dict):
            raise serializers.ValidationError({"action": "Choose a backup operation."})
        action = request.data.get("action")
        if action == "schedule":
            form = BackupScheduleForm(request.data)
            if not form.is_valid():
                return Response({"errors": form.errors.get_json_data()}, status=400)
            hours = form.cleaned_data["interval"]
            if hours:
                DatabaseBackupSchedule.objects.update_or_create(application=app, defaults={
                    "interval_hours": hours, "next_run": timezone.now() + timedelta(hours=hours),
                })
            else:
                DatabaseBackupSchedule.objects.filter(application=app).delete()
            audit.record(request, "database.backup.schedule", target=app, detail={"interval_hours": hours})
            return Response({"message": "Backup schedule saved."})
        if action not in ("backup", "restore"):
            raise serializers.ValidationError({"action": "Choose a backup operation."})
        source, target = None, ""
        if action == "restore":
            form = RestoreForm(request.data)
            if not form.is_valid():
                return Response({"errors": form.errors.get_json_data()}, status=400)
            source_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1).run_validation(request.data.get("source"))
            source = get_object_or_404(app.backup_runs, pk=source_id, state=DatabaseBackupRun.State.READY, source__isnull=True)
            target = form.cleaned_data["target"]
        try:
            with transaction.atomic():
                run = DatabaseBackupRun.objects.create(application=app, source=source, target=target)
                transaction.on_commit(lambda: enqueue(run))
        except IntegrityError:
            return Response({"error": "A database operation is already queued or running."}, status=409)
        audit.record(request, f"database.{action}", target=app, detail={"run_id": run.pk})
        return Response({"message": "Database operation queued."}, status=202)


class ServerOnboarding(StaffView):
    def get(self, request):
        return Response({"keys": list(SSHKey.objects.values("id", "name")),
                         "roles": list(Server.Role.choices)})

    def post(self, request):
        if not isinstance(request.data, dict):
            raise serializers.ValidationError("Send an object containing the server settings.")
        form = ServerForm(request.data)
        if not form.is_valid():
            return Response({"errors": form.errors.get_json_data()}, status=400)
        server = onboard_server(request, form)
        return Response({"url": server.get_absolute_url()}, status=201)


class ServerDetail(StaffView):
    def get(self, request, pk):
        server = get_object_or_404(Server, pk=pk)
        return Response({
            "name": server.name, "address": server.address, "status": server.status,
            "role": server.role, "availability": server.availability,
            "can_bootstrap": server.can_bootstrap, "is_local": server.is_local, "busy": server.is_busy,
            "has_node": bool(server.swarm_node_id), "memory_limit": server.docker_memory_limit_mb,
            "error": server.bootstrap_error or (server.last_error if not server.is_ready else ""),
            "steps": [{"name": STEP_TITLES[step], "state": _step_state(index, server)}
                      for index, step in enumerate(STEP_IDS)],
        })


class OAuthSettings(StaffView):
    def get(self, request, provider):
        if not request.user.is_superuser:
            self.permission_denied(request)
        config = git_oauth.PROVIDERS.get(provider)
        if config is None:
            raise Http404
        return Response({
            "name": config.name, "client_id": git_oauth.client(provider)[0],
            "redirect_uri": git_views._callback_uri(request, provider),
            "environment": git_views._environment(request.query_params.get("environment", "")),
        })


class Integrations(StaffView):
    def get(self, request):
        accounts = SourceConnection.objects.filter(kind=SourceConnection.Kind.GIT).exclude(
            oauth_provider="",
        ).exclude(credential="")
        return Response({
            "providers": git_oauth.provider_options(),
            "accounts": list(accounts.values("id", "name", "oauth_provider")),
            "environment": git_views._environment(request.query_params.get("environment", "")),
        })


class Registries(StaffView):
    def get(self, request, pk=None):
        items = SourceConnection.objects.filter(kind=SourceConnection.Kind.REGISTRY)
        fields = ("id", "name", "host", "username", "registry_namespace")
        if pk is not None:
            return Response(get_object_or_404(items.values(*fields), pk=pk))
        return Response(list(items.values(*fields)))

    def post(self, request, pk=None):
        instance = get_object_or_404(SourceConnection, pk=pk, kind=SourceConnection.Kind.REGISTRY) if pk is not None else None
        if not isinstance(request.data, dict):
            raise serializers.ValidationError("Send an object containing the registry settings.")
        form = ConnectionForm(request.data, kind=SourceConnection.Kind.REGISTRY, instance=instance)
        if not form.is_valid():
            return Response({"errors": form.errors.get_json_data()}, status=400)
        item = form.save()
        audit.record(request, "connection.update" if instance else "connection.create", target=item,
                     detail={"kind": item.kind, "host": item.host})
        return Response({"id": item.pk}, status=200 if instance else 201)


class ServiceInspection(StaffView):
    def get(self, request, pk, section):
        app = get_object_or_404(Application, pk=pk)
        if section == "history":
            page = Paginator(app.deployments.defer("spec"), 25).get_page(request.query_params.get("page"))
            return Response({"name": app.slug, "page": page.number, "pages": page.paginator.num_pages,
                             "items": [api._deployment(job) for job in page]})
        if section == "health":
            return Response({"name": app.slug, "settings": {field: getattr(app, field) for field in HEALTH_FIELDS}})
        try:
            engine = get_orchestrator()
            service = owned_service(engine, app)
            if section == "logs":
                return Response({"name": app.slug, "output": runtime_tail(engine, service.id) if service else ""})
            nodes = {node.id: node.hostname for node in engine.list_nodes()} if service else {}
            tasks = engine.service_tasks(service.id) if service else []
            return Response({
                "name": app.slug,
                "tasks": [{"id": item.id, "node": nodes.get(item.node_id, item.node_id),
                           "state": item.state, "message": item.message}
                          for item in tasks if item.desired_state == "running"],
            })
        except OrchestratorError:
            return Response({"error": "Could not retrieve service data from Swarm."}, status=503)


class HealthChecks(ServiceInspection):
    def post(self, request, pk, section):
        app = get_object_or_404(Application, pk=pk)
        form = HealthcheckForm(request.data, instance=app)
        if not form.is_valid():
            return Response({"errors": form.errors.get_json_data()}, status=400)
        form.save(commit=False).save(update_fields=[*HEALTH_FIELDS, "updated_at"])
        audit.record(request, "service.health_check", target=app, detail={"configured": bool(app.healthcheck)})
        return Response({"message": "Health check settings saved. Deploy the service to apply them."})


class Variables(StaffView):
    def get(self, request, pk):
        app = get_object_or_404(Application, pk=pk)
        return Response({"name": app.slug, "variables": format_dotenv(app.environment),
                         "names": "\n".join(app.secret_names), "version": app.updated_at.isoformat()})

    def post(self, request, pk):
        app = get_object_or_404(Application, pk=pk)
        if not isinstance(request.data, dict) or request.data.get("version") != app.updated_at.isoformat():
            return Response({"error": "The service changed. Reload and review the latest variables."}, status=409)
        form = TextVariablesForm(request.data)
        secrets = SwarmSecretsForm(request.data)
        if not form.is_valid() or not secrets.is_valid():
            return Response({"errors": {**form.errors.get_json_data(), **secrets.errors.get_json_data()}}, status=400)
        values = form.cleaned_data["variables"]
        now = timezone.now()
        if not Application.objects.filter(pk=pk, updated_at=app.updated_at).update(
            environment=values, secret_names=secrets.cleaned_data["names"], updated_at=now,
        ):
            return Response({"error": "The service changed. Reload and review the latest variables."}, status=409)
        audit.record(request, "service.variables", target=app, detail={"mode": "text", "keys": sorted(values)})
        return Response({"version": now.isoformat(), "message": "Variables saved. Redeploy to apply them."})


class Volumes(StaffView):
    def get(self, request, pk):
        app = get_object_or_404(Application, pk=pk)
        return Response({"name": app.slug, "mounts": mount_initial(app.volumes),
                         "version": app.updated_at.isoformat(), "max_mounts": MAX_MOUNTS})

    def post(self, request, pk):
        app = get_object_or_404(Application, pk=pk)
        if not isinstance(request.data, dict) or request.data.get("version") != app.updated_at.isoformat():
            return Response({"error": "The service changed. Reload and review the latest mounts."}, status=409)
        rows = request.data.get("mounts", [])
        if not isinstance(rows, list) or len(rows) > MAX_MOUNTS or any(not isinstance(row, dict) for row in rows):
            raise serializers.ValidationError("Enter a valid list of volume mounts.")
        mounts = []
        for index, row in enumerate(rows, 1):
            form = MountForm(row)
            if not form.is_valid():
                error = next(iter(form.errors.values()))[0]
                return Response({"error": f"Mount {index}: {error}"}, status=400)
            mounts.append(form.mount())
        if len({mount["target"] for mount in mounts}) != len(mounts):
            return Response({"error": "Each mount needs a unique container path."}, status=400)
        if not database_mounts_valid(app, mounts):
            return Response({"error": "Keep the original writable data volume at the database data path."}, status=400)
        now = timezone.now()
        if not Application.objects.filter(pk=pk, updated_at=app.updated_at).update(volumes=mounts, updated_at=now):
            return Response({"error": "The service changed. Reload and review the latest mounts."}, status=409)
        audit.record(request, "service.volumes", target=app, detail={"mount_count": len(mounts)})
        return Response({"version": now.isoformat(), "message": "Volumes saved. Redeploy to apply them."})


urlpatterns = [
    path("services/<int:pk>/variables/", Variables.as_view()),
    path("services/<int:pk>/volumes/", Volumes.as_view()),
    path("services/<int:pk>/health/", HealthChecks.as_view(), {"section": "health"}),
    path("services/<int:pk>/history/", ServiceInspection.as_view(), {"section": "history"}),
    path("services/<int:pk>/logs/", ServiceInspection.as_view(), {"section": "logs"}),
    path("services/<int:pk>/containers/", ServiceInspection.as_view(), {"section": "containers"}),
    path("services/<int:pk>/terminal/", ContainerAccess.as_view(), {"mode": "terminal"}),
    path("services/<int:pk>/files/", ContainerAccess.as_view(), {"mode": "files"}),
    path("services/<int:pk>/backups/", Backups.as_view()),
    path("servers/<int:pk>/", ServerDetail.as_view()),
    path("integrations/<slug:provider>/setup/", OAuthSettings.as_view()),
    path("servers/add/", ServerOnboarding.as_view()),
    path("integrations/", Integrations.as_view()),
    path("registries/", Registries.as_view()),
    path("registries/<int:pk>/", Registries.as_view()),
]
