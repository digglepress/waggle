"""DRF management endpoints backed by existing BumbleCD operations."""

from datetime import timedelta

from django.core.paginator import Paginator
from django.db import IntegrityError, transaction
from django.db.models.deletion import ProtectedError
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.urls import path, reverse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.response import Response

from apps.core import audit
from apps.core.access import BumbleCDPermission, has_permission, is_owner
from apps.core.orchestration import get_orchestrator
from apps.deployments import api, git_oauth, git_views, terminal_views
from apps.deployments.database_backups import SUPPORTED, enqueue
from apps.deployments.database_views import BackupScheduleForm, RestoreForm
from apps.deployments.envvars import (
    TextVariablesForm,
    format_dotenv,
    parse_dotenv,
    parse_variable_items,
)
from apps.deployments.forms import HEALTH_FIELDS, BackupStorageForm, ConnectionForm, HealthcheckForm
from apps.deployments.live_logs import runtime_tail
from apps.deployments.models import (
    Application,
    DatabaseBackupRun,
    DatabaseBackupSchedule,
    SourceConnection,
)
from apps.deployments.resources.access import storage_for
from apps.deployments.scheduling import KEY, VALUE, PolicyError, admit, parse_labels
from apps.deployments.services import database_mounts_valid, owned_service
from apps.deployments.ui_api import SessionView
from apps.deployments.volume_forms import MAX_MOUNTS, MountForm, mount_initial
from apps.servers.constants import STEP_IDS, STEP_TITLES
from apps.servers.forms import ServerForm
from apps.servers.models import Server, SSHKey
from apps.servers.views import _step_state, onboard_server
from orchestrator.errors import OrchestratorError


class StaffView(SessionView):
    permission_classes = [BumbleCDPermission]


class ReplicaInput(serializers.Serializer):
    task = serializers.CharField(max_length=64)


class CommandInput(ReplicaInput):
    command = serializers.CharField(max_length=terminal_views.COMMAND_LIMIT, trim_whitespace=False, write_only=True)


class BrowseInput(ReplicaInput):
    action = serializers.ChoiceField(choices=["list", "preview"])
    path = serializers.CharField(max_length=1024, trim_whitespace=False)


class ContainerAccess(StaffView):
    @staticmethod
    def permission_for_request(request):
        mode = request.parser_context.get("kwargs", {}).get("mode") if request.parser_context else "terminal"
        return "services.browse_files" if mode == "files" else "services.use_terminal"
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


def backup_database(app, data):
    import re

    from .resources.common import SYSTEM
    name = data.get("database", "")
    if name != "" and (not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]{0,62}", name)
                       or name.lower() in SYSTEM or app.database_engine not in SUPPORTED):
        raise serializers.ValidationError("Choose a user database.")
    return name


class Backups(StaffView):
    @staticmethod
    def permission_for_request(request):
        if request.method == "GET":
            return "backups.view"
        action = request.data.get("action") if isinstance(request.data, dict) else None
        if not isinstance(action, str):
            return "backups.manage"
        return {"backup": "backups.create", "restore": "backups.restore", "schedule": "backups.change_schedule"}.get(
            action, "backups.manage",
        )

    def get(self, request, pk):
        app = get_object_or_404(Application.objects.exclude(database_engine=""), pk=pk)
        database = backup_database(app, request.query_params)
        schedule = app.backup_schedules.filter(database_name=database).first()
        return Response({
            "name": app.slug, "supported": app.database_engine in SUPPORTED,
            "interval": schedule.interval_hours if schedule and schedule.enabled else 0,
            "next_run": schedule.next_run.isoformat() if schedule and schedule.enabled else None,
            "storage_id": app.backup_storage_id if not database else schedule.storage_connection_id if schedule else None,
            "database": database, "scheduled": list(app.backup_schedules.exclude(database_name="").values_list("database_name", flat=True)),
            "storage_connections": list(storage_for(request.user).values(
                "id", "name", "endpoint", "bucket", "region",
            )),
            "runs": [{
                "id": run.pk, "state": run.state, "label": run.get_state_display(),
                "target": run.target, "error": run.error, "size": run.size,
                "created_at": run.created_at.isoformat(),
                "destination": run.storage_connection.name if run.storage_connection_id else "Manager volume",
                "download": reverse("deployments:download_database_backup", args=[pk, run.pk])
                if run.state == run.State.READY and not run.source_id else None,
            } for run in app.backup_runs.filter(database_name=database).select_related("storage_connection").order_by("-pk")[:50]],
        })

    def post(self, request, pk):
        app = get_object_or_404(Application, pk=pk, database_engine__in=SUPPORTED)
        if not isinstance(request.data, dict):
            raise serializers.ValidationError({"action": "Choose a backup operation."})
        database = backup_database(app, request.data)
        action = request.data.get("action")
        if action == "schedule":
            payload = request.data.copy()
            if "storage_id" in payload:
                payload["storage_connection"] = payload.get("storage_id") or ""
            form = BackupScheduleForm(payload)
            form.fields["storage_connection"].queryset = storage_for(request.user)
            if not form.is_valid():
                return Response({"errors": form.errors.get_json_data()}, status=400)
            hours = form.cleaned_data["interval"]
            storage = form.cleaned_data["storage_connection"]
            if not database:
                app.backup_storage = storage
                app.save(update_fields=["backup_storage", "updated_at"])
            if hours or (database and storage):
                DatabaseBackupSchedule.objects.update_or_create(application=app, database_name=database, defaults={
                    "interval_hours": hours or 24, "next_run": timezone.now() + timedelta(hours=hours or 24),
                    "enabled": bool(hours), "storage_connection": storage if database else None,
                })
            else:
                app.backup_schedules.filter(database_name=database).delete()
            audit.record(request, "database.backup.schedule", target=app, detail={
                "interval_hours": hours, "storage_connection_id": storage.pk if storage else None,
            })
            return Response({"message": "Backup schedule saved."})
        if action not in ("backup", "restore"):
            raise serializers.ValidationError({"action": "Choose a backup operation."})
        source, target = None, ""
        if action == "restore":
            form = RestoreForm(request.data)
            if not form.is_valid():
                return Response({"errors": form.errors.get_json_data()}, status=400)
            source_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1).run_validation(request.data.get("source"))
            source = get_object_or_404(app.backup_runs, database_name=database, pk=source_id, state=DatabaseBackupRun.State.READY, source__isnull=True)
            target = form.cleaned_data["target"]
        try:
            with transaction.atomic():
                run = DatabaseBackupRun.objects.create(
                    application=app, source=source, target=target, database_name=database,
                    storage_connection_id=app.backup_storage_id if not database else app.backup_schedules.filter(
                        database_name=database,
                    ).values_list("storage_connection_id", flat=True).first(),
                )
                transaction.on_commit(lambda: enqueue(run))
        except IntegrityError:
            return Response({"error": "A database operation is already queued or running."}, status=409)
        audit.record(request, f"database.{action}", target=app, detail={"run_id": run.pk})
        return Response({"message": "Database operation queued."}, status=202)


class ServerOnboarding(StaffView):
    permission_code = "servers.manage"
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
    permission_code = {"GET": "servers.view", "default": "servers.manage"}
    def get(self, request, pk):
        server = get_object_or_404(Server, pk=pk)
        return Response({
            "name": server.name, "address": server.address, "status": server.status,
            "role": server.role, "availability": server.availability,
            "can_bootstrap": server.can_bootstrap, "is_local": server.is_local, "busy": server.is_busy,
            "can_label": has_permission(request.user, "servers.labels"),
            "has_node": bool(server.swarm_node_id), "memory_limit": server.docker_memory_limit_mb,
            "error": server.bootstrap_error or (server.last_error if not server.is_ready else ""),
            "steps": [{"name": STEP_TITLES[step], "state": _step_state(index, server)}
                      for index, step in enumerate(STEP_IDS)],
        })


def editable_label(key, value):
    reserved = ("bumblecd.", "waggle.", "com.docker.", "docker.", "swarm.")
    return bool(KEY.fullmatch(key) and VALUE.fullmatch(value) and not key.lower().startswith(reserved))


class NodeLabels(StaffView):
    permission_code = ("servers.view", "servers.labels")

    def get(self, request, pk):
        return self.labels(request, pk, write=False)

    def post(self, request, pk):
        return self.labels(request, pk, write=True)

    def labels(self, request, pk, *, write):
        server = get_object_or_404(Server, pk=pk)
        try:
            engine = get_orchestrator()
            swarm = engine.swarm_info()
            if not swarm or not swarm.control_available or swarm.cluster_id != server.cluster_id:
                return Response({"error": "Refresh the server’s Swarm membership."}, status=409)
            node = next((n for n in engine.list_nodes() if n.id == server.swarm_node_id), None)
            if not node:
                return Response({"error": "Node no longer belongs to this cluster."}, status=409)
            current = {k: v for k, v in node.labels.items() if editable_label(k, v)}
            if not write:
                return Response({"labels": current})
            if not isinstance(request.data, dict) or request.data.get("previous") != current:
                return Response({"error": "Node labels changed. Reload and review them."}, status=409)
            text = request.data.get("labels")
            if not isinstance(text, str) or len(text) > 4096:
                raise PolicyError("Provide up to 4096 characters of labels.")
            updated = parse_labels(text)
            protected = {k: v for k, v in node.labels.items() if k not in current}
            if any(not editable_label(k, v) or k in protected for k, v in updated.items()):
                raise PolicyError("Reserved labels cannot be changed.")
            labels = {**protected, **updated}
            if labels != node.labels:
                engine.update_node(node.id, labels=labels, expected_labels=node.labels)
                Server.objects.filter(pk=pk, swarm_node_id=node.id).update(labels=labels)
                audit.record(request, "server.labels", target=server, detail={"keys": sorted(updated)})
            return Response({"labels": updated})
        except PolicyError as exc:
            return Response({"error": str(exc)}, status=400)
        except OrchestratorError:
            return Response({"error": "Could not verify or update the node. Refresh its labels and try again."}, status=503)


class OAuthSettings(StaffView):
    permission_code = "integrations.manage"
    def get(self, request, provider):
        if not is_owner(request.user):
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
    permission_code = "integrations.manage"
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
    permission_code = "integrations.manage"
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


class BackupStorageConnections(StaffView):
    @staticmethod
    def permission_for_request(request):
        if request.method == "GET":
            return "backups.view"
        data = request.data if isinstance(request.data, dict) else {}
        if data.get("action") == "delete":
            return "integrations.delete"
        return "integrations.change" if request.parser_context and request.parser_context.get("kwargs", {}).get("pk") else "integrations.add"

    @staticmethod
    def serialize(item):
        return {
            "id": item.pk, "name": item.name, "endpoint": item.endpoint,
            "bucket": item.bucket, "region": item.region, "prefix": item.prefix,
            "access_key_id": item.access_key_id, "path_style": item.path_style,
            "configured": bool(item.secret_access_key),
        }

    def get(self, request, pk=None):
        items = storage_for(request.user)
        if pk is not None:
            return Response(self.serialize(get_object_or_404(items, pk=pk)))
        return Response([self.serialize(item) for item in items])

    def post(self, request, pk=None):
        instance = get_object_or_404(storage_for(request.user), pk=pk) if pk is not None else None
        if not isinstance(request.data, dict):
            raise serializers.ValidationError("Send an object containing the S3 connection settings.")
        if request.data.get("action") == "delete":
            if instance is None:
                raise Http404
            label = instance.name
            if instance.storage_service_id and instance.backup_runs.exists():
                return Response({"error": "This connection is required by saved backups."}, status=409)
            try:
                instance.delete()
            except ProtectedError:
                return Response({"error": "Select a different destination for scheduled backups first."}, status=409)
            audit.record(request, "backup_storage.delete", detail={"name": label})
            return Response({"message": "S3 connection removed."})
        if instance and instance.storage_service_id:
            return Response({"error": "Manage this connection from its storage service."}, status=400)
        form = BackupStorageForm(request.data, instance=instance)
        if not form.is_valid():
            return Response({"errors": form.errors.get_json_data()}, status=400)
        item = form.save()
        audit.record(request, "backup_storage.update" if instance else "backup_storage.create", detail={
            "id": item.pk, "name": item.name, "bucket": item.bucket,
        })
        return Response(self.serialize(item), status=200 if instance else 201)


class ServiceInspection(StaffView):
    @staticmethod
    def permission_for_request(request):
        if request.method == "GET":
            return "services.view"
        return "services.change_configuration"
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
                return Response({"name": app.slug, "output": runtime_tail(engine, service.id, app) if service else ""})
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
    @staticmethod
    def permission_for_request(request):
        return "services.view" if request.method == "GET" else "services.change_healthcheck"

    def post(self, request, pk, section):
        app = get_object_or_404(Application, pk=pk)
        form = HealthcheckForm(request.data, instance=app)
        if not form.is_valid():
            return Response({"errors": form.errors.get_json_data()}, status=400)
        form.save(commit=False).save(update_fields=[*HEALTH_FIELDS, "updated_at"])
        audit.record(request, "service.health_check", target=app, detail={"configured": bool(app.healthcheck or app.probes), "probes": sorted(app.probes)})
        return Response({"message": "Health check settings saved. Deploy the service to apply them."})


class Variables(StaffView):
    @staticmethod
    def permission_for_request(request):
        if request.method == "GET":
            return "services.view"
        pk = request.parser_context.get("kwargs", {}).get("pk") if request.parser_context else None
        app = Application.objects.filter(pk=pk).only("environment").first()
        if app is None:
            return "services.change_environment_variable"
        old_names = set(app.environment)
        if isinstance(request.data, dict) and isinstance(request.data.get("items"), list):
            new_names = {
                str(item.get("name", "")).strip()
                for item in request.data["items"] if isinstance(item, dict)
            }
        else:
            try:
                new_names = set(parse_dotenv(request.data.get("variables", "")))
            except (AttributeError, TypeError, ValueError):
                new_names = old_names
        required = set()
        if new_names - old_names:
            required.add("services.add_environment_variable")
        if old_names - new_names:
            required.add("services.delete_environment_variable")
        if old_names & new_names:
            required.add("services.change_environment_variable")
        return tuple(sorted(required or {"services.change_environment_variable"}))

    def get(self, request, pk):
        app = get_object_or_404(Application, pk=pk)
        metadata = app.environment_meta or {}
        items = [
            {
                "name": name,
                "value": value,
                "value_type": metadata.get(name, {}).get("value_type", "single"),
                "interpolation": metadata.get(name, {}).get("interpolation", "interpolate"),
                "buildtime": metadata.get(name, {}).get("buildtime", True),
                "runtime": metadata.get(name, {}).get("runtime", True),
            }
            for name, value in app.environment.items()
        ]
        return Response({"name": app.slug, "variables": format_dotenv(app.environment),
                         "items": items, "version": app.updated_at.isoformat()})

    def post(self, request, pk):
        app = get_object_or_404(Application, pk=pk)
        if not isinstance(request.data, dict) or request.data.get("version") != app.updated_at.isoformat():
            return Response({"error": "The service changed. Reload and review the latest variables."}, status=409)
        structured = "items" in request.data
        metadata = app.environment_meta or {}
        if structured:
            try:
                values, metadata = parse_variable_items(request.data.get("items"))
            except ValueError as exc:
                return Response({"error": str(exc)}, status=400)
            form = None
        else:
            form = TextVariablesForm(request.data)
        if form is not None and not form.is_valid():
            errors = {}
            if form is not None:
                errors.update(form.errors.get_json_data())
            return Response({"errors": errors}, status=400)
        if form is not None:
            values = form.cleaned_data["variables"]
            metadata = {key: metadata[key] for key in values if key in metadata}
        if app.persistent_acl and any(
            values.get(key) != app.environment.get(key) for key in ("BUMBLECD_DB_PASSWORD", "WAGGLE_DB_PASSWORD")
        ):
            return Response({"error": "The default account is managed by the persistent ACL."}, status=400)
        if app.template_key in {"silo", "garage"}:
            protected = ("GARAGE_", "BUMBLECD_", "WAGGLE_", "MINIO_")
            previous = {k: v for k, v in app.environment.items() if k.startswith(protected)}
            if previous != {k: v for k, v in values.items() if k.startswith(protected)}:
                return Response({"error": "Manage storage credentials in the Access keys tab."}, status=400)
        now = timezone.now()
        if not Application.objects.filter(pk=pk, updated_at=app.updated_at).update(
            environment=values, environment_meta=metadata, updated_at=now,
        ):
            return Response({"error": "The service changed. Reload and review the latest variables."}, status=409)
        audit.record(request, "service.variables", target=app,
                     detail={"mode": "list" if structured else "text", "keys": sorted(values)})
        return Response({"version": now.isoformat(), "message": "Variables saved. Redeploy to apply them."})


class Volumes(StaffView):
    permission_code = {"GET": "services.view", "default": "services.change_volume"}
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
        try:
            with transaction.atomic():
                app.volumes = mounts
                admit(app)
                changed = Application.objects.filter(pk=pk, updated_at=app.updated_at).update(volumes=mounts, updated_at=now)
        except PolicyError as exc:
            return Response({"error": str(exc)}, status=400)
        if not changed:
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
    path("servers/<int:pk>/labels/", NodeLabels.as_view()),
    path("integrations/<slug:provider>/setup/", OAuthSettings.as_view()),
    path("servers/add/", ServerOnboarding.as_view()),
    path("integrations/", Integrations.as_view()),
    path("registries/", Registries.as_view()),
    path("registries/<int:pk>/", Registries.as_view()),
    path("backup-storage/", BackupStorageConnections.as_view()),
    path("backup-storage/<int:pk>/", BackupStorageConnections.as_view()),
]
