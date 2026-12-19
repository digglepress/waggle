"""Create a resource and its first deployment in one transaction."""

import secrets

from django.core.exceptions import ValidationError as FormError
from django.db import IntegrityError, transaction
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.core import audit
from apps.core.access import has_permission
from apps.core.orchestration import get_orchestrator
from apps.deployments.database_templates import DATABASE_TEMPLATES
from apps.deployments.database_views import DatabaseForm
from apps.deployments.domains import DomainForm
from apps.deployments.envvars import parse_dotenv
from apps.deployments.models import Application, Deployment, Environment
from apps.deployments.probes import validate_probes
from apps.deployments.queueing import (
    DeploymentConflict,
    DeploymentQueueError,
    create_deployment,
    enqueue_deployment,
)
from apps.deployments.scheduling import PolicyError, admit, scheduling_errors
from apps.deployments.services import service_name
from apps.deployments.ui_api import SessionView
from orchestrator.errors import OrchestratorError

from .access import available
from .catalog import TEMPLATES, connection_variables
from .common import SYSTEM


def nodes():
    try:
        return [
            n for n in get_orchestrator().list_nodes() if n.is_ready and n.availability == "active"
        ]
    except OrchestratorError:
        return []


def catalog(scope, user):
    from apps.deployments.stacks.api import list_stacks

    installed = available(user, scope.services.all()).only(
        "database_engine",
        "template_key",
        "template_revision",
        "image",
        "slug",
    )
    outdated = {
        app.engine
        for app in installed
        if (item := TEMPLATES.get(app.engine))
        and (app.template_revision < item.revision or app.image != item.image)
    }
    return {
        "name": scope.name,
        "stacks": list_stacks(user) if user.is_staff and has_permission(user, "stacks.view") and has_permission(user, "stacks.use") else [],
        "project": scope.project.name,
        "engines": [
            dict(key=k, name=t.name, description=t.description)
            for k, t in DATABASE_TEMPLATES.items()
        ],
        "templates": [t.public(k, outdated=k in outdated) for k, t in TEMPLATES.items()],
        "nodes": [dict(id=n.id, name=n.hostname) for n in nodes()],
        "dependencies": [
            dict(id=a.pk, engine=a.database_engine, name=a.slug)
            for a in installed
            if a.database_engine and has_permission(user, "databases.view")
        ],
    }


class InstallInput(serializers.Serializer):
    template = serializers.ChoiceField(choices=list(TEMPLATES))
    slug = serializers.RegexField(r"^[a-z0-9]+(?:-[a-z0-9]+)*$", max_length=40)
    node = serializers.CharField(max_length=64)
    domain = serializers.CharField(required=False, allow_blank=True, default="")
    username = serializers.CharField(max_length=64, required=False, allow_blank=True, default="")
    password = serializers.CharField(
        max_length=256, required=False, allow_blank=True, trim_whitespace=False, default=""
    )
    database = serializers.RegexField(
        r"^[a-zA-Z_][a-zA-Z0-9_]{0,62}$", required=False, allow_blank=True, default=""
    )
    dependency = serializers.IntegerField(
        required=False, allow_null=True, default=None, min_value=1
    )
    environment = serializers.CharField(
        required=False, allow_blank=True, default="", max_length=65536, trim_whitespace=False
    )
    memory_mb = serializers.IntegerField(min_value=16, allow_null=True, default=None)
    cpu_millicores = serializers.IntegerField(min_value=1, allow_null=True, default=None)
    reserve_cpu_millicores = serializers.IntegerField(min_value=1, max_value=2147483647, allow_null=True, default=None)
    reserve_memory_mb = serializers.IntegerField(min_value=6, max_value=2147483647, allow_null=True, default=None)
    probes = serializers.JSONField(default=dict)

    def validate_probes(self, value):
        try:
            return validate_probes(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from exc

    healthcheck = serializers.CharField(allow_blank=True, max_length=500, required=False)
    health_interval = serializers.IntegerField(min_value=1, max_value=3600, default=15)
    health_timeout = serializers.IntegerField(min_value=1, max_value=3600, default=5)
    health_retries = serializers.IntegerField(min_value=1, max_value=100, default=3)
    settings = serializers.DictField(
        child=serializers.CharField(max_length=1024, allow_blank=True), default=dict
    )


def configure(app, data, user, ready):
    key = data["template"]
    template = TEMPLATES[key]

    def token():
        return secrets.token_urlsafe(32)

    env = {}
    if key in DATABASE_TEMPLATES:
        db = DATABASE_TEMPLATES[key]
        form = DatabaseForm(
            {
                **data,
                "database": data["database"] or "bumblecd",
                "username": data["username"] or "bumblecd",
            },
            engine=db,
            nodes=ready,
        )
        if not form.is_valid():
            raise ValidationError(next(iter(form.errors.values()))[0])
        values = form.cleaned_data
        if db.database_key and values["database"].lower() in SYSTEM | {"system", "default"}:
            raise ValidationError("Choose a non-system database name.")
        if db.root_key and values["username"].lower() == "root":
            raise ValidationError("Choose a non-root account.")
        env[db.password_key] = values["password"]
        if db.root_key:
            env[db.root_key] = token()
        if db.username_key:
            env[db.username_key] = values["username"]
        if db.database_key:
            env[db.database_key] = values["database"]
        app.database_engine = key
        app.persistent_acl = key in ("redis", "valkey", "keydb")
    elif key == "silo":
        env = dict(
            MINIO_ROOT_USER=secrets.token_hex(10), MINIO_ROOT_PASSWORD=token(), MINIO_BROWSER="off"
        )
    elif key == "garage":
        env = dict(
            GARAGE_DEFAULT_ACCESS_KEY="GK" + secrets.token_hex(12),
            GARAGE_DEFAULT_SECRET_KEY=secrets.token_hex(32),
            BUMBLECD_RPC_SECRET=secrets.token_hex(32),
            BUMBLECD_ADMIN_TOKEN=token(),
        )
    else:
        if data["dependency"]:
            dependency = (
                available(
                    user,
                    Application.objects.filter(
                        scope=app.scope, database_engine__in=template.databases
                    ),
                )
                .filter(pk=data["dependency"])
                .first()
            )
            if not dependency or not has_permission(user, "databases.view"):
                raise ValidationError(
                    "Select an accessible, compatible database in this environment."
                )
            if not all(data[k] for k in ("database", "username", "password")):
                raise ValidationError("Enter the existing database name, username and password.")
            if data["database"].lower() in SYSTEM:
                raise ValidationError("Choose an existing user database.")
            if data["username"].lower() in ("root", "postgres", "mysql.sys"):
                raise ValidationError("Use a dedicated database account.")
            from .sql import verify_dependency

            verify_dependency(dependency, data)
            app.database_dependency = dependency
            env.update(
                connection_variables(
                    key,
                    dependency.engine,
                    service_name(dependency),
                    dependency.port,
                    data["database"],
                    data["username"],
                    data["password"],
                )
            )
        elif "sqlite" not in template.databases:
            raise ValidationError("An existing database is required.")
        if key == "n8n":
            env["N8N_ENCRYPTION_KEY"] = token()
        if key == "grafana":
            env["GF_SECURITY_ADMIN_PASSWORD"] = token()
        if key == "gitea":
            env["GITEA__database__DB_TYPE"] = env.get("GITEA__database__DB_TYPE", "sqlite3")
        env.update({k: v for k, v in data["settings"].items() if k in template.settings and v})
    if data["environment"]:
        try:
            extra = parse_dotenv(data["environment"])
        except (FormError, ValueError) as exc:
            raise ValidationError("Check your environment variable names and values.") from exc
        reserved = (
            "DB_",
            "GITEA__DATABASE__",
            "WORDPRESS_DB_",
            "GF_DATABASE_",
            "UPTIME_KUMA_DB_",
            "GARAGE_",
            "MINIO_",
            "BUMBLECD_",
            "WAGGLE_",
            "CLICKHOUSE_",
            "POSTGRES_",
            "MYSQL_",
            "MARIADB_",
            "MONGO_INITDB_",
        )
        if env.keys() & extra.keys() or any(k.upper().startswith(reserved) for k in extra):
            raise ValidationError("Remove duplicate managed environment variables.")
        env.update(extra)
    app.environment = env
    if not app.database_engine:
        app.template_key = key
    app.volumes = [dict(name="data", target=template.path, read_only=False)]
    app.healthcheck = data.get("healthcheck", template.health)


class Install(SessionView):
    def post(self, request, pk):
        form = InstallInput(data=request.data)
        if not form.is_valid():
            return Response({"error": str(next(iter(form.errors.values()))[0])}, status=400)
        data = form.validated_data
        key = data["template"]
        template = TEMPLATES[key]
        required = [
            "services.add_deployment",
            "databases.create" if key in DATABASE_TEMPLATES else "resources.install",
        ]
        if data["domain"]:
            required.append("services.add_domain")
        if data["environment"]:
            required.append("services.add_environment_variable")
        if data["probes"] or data.get("healthcheck", template.health) != template.health:
            required.append("services.change_healthcheck")
        if not request.user.is_staff or not all(has_permission(request.user, c) for c in required):
            raise PermissionDenied
        scope = get_object_or_404(Environment, pk=pk)
        ready = nodes()
        if data["node"] not in [n.id for n in ready]:
            return Response({"error": "Select a ready storage node."}, status=400)
        if errors := scheduling_errors(data, managed=True):
            return Response({"error": next(iter(errors.values())), "fields": errors}, status=400)
        app = Application(
            scope=scope,
            reserve_cpu_millicores=data["reserve_cpu_millicores"],
            reserve_memory_mb=data["reserve_memory_mb"],
            database_node_id=data["node"],
            image=template.image,
            port=template.port,
            template_revision=template.revision,
            health_start_period=90,
            probes=data["probes"],
            **{
                k: data[k]
                for k in (
                    "slug",
                    "memory_mb",
                    "cpu_millicores",
                    "health_interval",
                    "health_timeout",
                    "health_retries",
                )
            },
        )
        try:
            configure(app, data, request.user, ready)
            with transaction.atomic():
                admit(app)
                app.save()
                app.assigned_members.add(request.user)
                if data["domain"]:
                    if app.database_engine:
                        raise ValidationError("Databases are private.")
                    domain = DomainForm({"hostname": data["domain"]}, app=app)
                    if not domain.is_valid():
                        raise ValidationError(next(iter(domain.errors.values()))[0])
                    domain.save()
                job = create_deployment(app, Deployment.Operation.DEPLOY)
                transaction.on_commit(lambda: enqueue_deployment(job))
                audit.record(request, "resource.install", target=app, detail={"template": key})
        except PolicyError as exc:
            return Response({"error": str(exc)}, status=400)
        except ValidationError as exc:
            return Response({"error": str(exc.detail[0])}, status=400)
        except DeploymentConflict as exc:
            return Response({"error": str(exc) or "The deployment changed. Reload before retrying."}, status=409)
        except DeploymentQueueError:
            # Creation was committed. Direct the user to the recorded job instead of retrying installation.
            return Response({"id": app.pk, "job": job.pk}, status=202)
        except IntegrityError:
            return Response({"error": "Service name or hostname is already in use."}, status=409)
        return Response({"id": app.pk, "job": job.pk}, status=201)
