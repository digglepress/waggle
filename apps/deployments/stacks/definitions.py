"""A closed set of typed inputs. Stack data never supplies model or expression paths."""

import json
import re
from copy import deepcopy

from rest_framework import serializers
from rest_framework.exceptions import ValidationError

from apps.deployments.docker_settings import RUNTIME_FIELDS
from apps.deployments.forms import HEALTH_FIELDS, HEALTH_LABELS
from apps.deployments.resources.catalog import TEMPLATES
from apps.deployments.scheduling import SCHEDULING_FIELDS
from apps.deployments.volume_forms import mount_initial

SOURCE = "Service configuration"
ENV = "Environment variables"
HEALTH = "Health checks"
VOLUMES = "Volumes"
DOMAINS = "Domains"
RUNTIME = "Docker settings"
LIMITS = "Resources"
SECTIONS = (SOURCE, RUNTIME, LIMITS, HEALTH, ENV, VOLUMES, DOMAINS, "Tags")
NUMERIC = {
    "port",
    "replicas",
    "memory_mb",
    "cpu_millicores",
    "connection",
    "build_registry",
    *HEALTH_FIELDS[1:-1], "reserve_memory_mb", "reserve_cpu_millicores", "max_per_node",
}
LABELS = {
    **HEALTH_LABELS,
    "memory_mb": "Memory (MiB)",
    "cpu_millicores": "CPU (millicores)",
    "container_init": "Run an init process",
    "connection": "Source connection",
    "git_branch": "Git branch",
    "build_context": "Build directory",
    "dockerfile": "Dockerfile path",
}
# Runtime-generated environment is reconstructed by the catalog installer.
MANAGED = (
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
    "N8N_ENCRYPTION_KEY",
    "GF_SECURITY_ADMIN_PASSWORD",
)


def stringify(value):
    if value is None:
        return ""
    if isinstance(value, (list, bool)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def capture(app):
    kind = app.engine or ("git" if app.repository else "registry")
    fields = []
    template = TEMPLATES.get(app.engine)
    if app.engine and not template:
        raise ValidationError("This resource template is unavailable.")

    def add(key, section, value, required=False):
        field_type = (
            "number" if key in NUMERIC else "boolean" if key == "container_init" else "text"
        )
        fields.append(
            dict(
                key=key,
                section=section,
                name=LABELS.get(key, key.replace("_", " ").capitalize()),
                type=field_type,
                description="",
                required=required,
                configurable=True,
                options=[],
                default=stringify(value),
            )
        )

    if not template:
        add("connection", SOURCE, app.connection_id, True)
        if kind == "git":
            add("repository", SOURCE, app.repository, True)
            add("git_branch", SOURCE, app.git_branch)
            add("revision", SOURCE, "HEAD" if app.git_branch else app.revision, True)
            add("build_registry", RUNTIME, app.build_registry_id)
            for key in ("build_context", "dockerfile", "build_target"):
                add(key, RUNTIME, getattr(app, key))
            add(
                "submodule_connections",
                RUNTIME,
                ",".join(str(pk) for pk in app.submodule_connections.values_list("pk", flat=True)),
            )
        else:
            add("image", SOURCE, app.image, True)
        add("port", SOURCE, app.port, True)
        add("replicas", LIMITS, app.replicas, True)
    for key in RUNTIME_FIELDS:
        add(key, RUNTIME, getattr(app, key))
    scheduling = SCHEDULING_FIELDS[:2] if template else SCHEDULING_FIELDS
    for key in ("memory_mb", "cpu_millicores", *scheduling):
        add(key, LIMITS, getattr(app, key))
    for key in HEALTH_FIELDS:
        if key != "probes":
            add(key, HEALTH, getattr(app, key))
    add("tags", "Tags", ",".join(app.tags.values_list("name", flat=True)))
    metadata = {}
    labels = {f["name"].casefold() for f in fields}
    for name in sorted(app.environment):
        if template and name.upper().startswith(MANAGED):
            continue
        add("env." + name, ENV, "", True)
        label = name
        while label.casefold() in labels:
            label = "Env · " + label
        fields[-1].update(type="secret", name=label)
        labels.add(label.casefold())
        metadata[name] = {
            k: v
            for k, v in app.environment_meta.get(name, {}).items()
            if k in {"value_type", "interpolation", "buildtime", "runtime"}
        }
    mounts = [m for m in mount_initial(app.volumes) if not template or m["target"] != template.path]
    return dict(
        kind=kind,
        fields=fields,
        sections=list(SECTIONS),
        volumes=mounts,
        routes=list(app.domains.values("path_prefix", "target_port")),
        metadata=metadata,
        probes=app.probes,
        template_revision=app.template_revision if template else None,
        image=app.image if template else "",
        dependency_required=bool(app.database_dependency_id),
    )


class Parameter(serializers.Serializer):
    key = serializers.CharField(max_length=250)
    name = serializers.CharField(max_length=220)
    description = serializers.CharField(max_length=500, allow_blank=True)
    type = serializers.ChoiceField(choices=["text", "number", "boolean", "selection", "secret"])
    required = serializers.BooleanField()
    configurable = serializers.BooleanField()
    default = serializers.CharField(allow_blank=True, trim_whitespace=False, max_length=8192)
    options = serializers.ListField(child=serializers.CharField(max_length=256), max_length=100)


def typed(field, value):
    if type(value) not in (str, int, bool) or len(str(value)) > 8192 or "\0" in str(value):
        raise ValidationError("Invalid parameter value.")
    value = stringify(value)
    if not value:
        if field["required"]:
            raise ValidationError(f"Enter a value for {field['name']}.")
        return ""
    kind = field["type"]
    if (
        (kind == "number" and not re.fullmatch(r"-?[0-9]{1,18}", value))
        or (kind == "boolean" and value not in ("true", "false"))
        or (kind == "selection" and value not in field["options"])
    ):
        raise ValidationError(f"Check the value for {field['name']}.")
    return value


def customize(source, data, original=None):
    result = deepcopy(source)
    sections = data.get("sections", source["sections"])
    if (
        not isinstance(sections, list)
        or SOURCE not in sections
        or any(s not in source["sections"] for s in sections)
    ):
        raise ValidationError("Choose the sections to include.")
    result["sections"] = [s for s in source["sections"] if s in sections]
    if HEALTH not in sections:
        result.pop("probes", None)
    if ENV not in sections:
        result["metadata"] = {}
    if VOLUMES not in sections:
        result["volumes"] = []
    if DOMAINS not in sections:
        result["routes"] = []
    changes = data.get("fields", [])
    if not isinstance(changes, list) or not all(
        isinstance(f, dict) and isinstance(f.get("key"), str) for f in changes
    ):
        raise ValidationError("Invalid parameter definitions.")
    by_key = {f["key"]: f for f in changes}
    if len(by_key) != len(changes) or set(by_key) - {f["key"] for f in source["fields"]}:
        raise ValidationError("Unknown or duplicate parameter.")
    names = set()
    fields = []
    for field in source["fields"]:
        if field["section"] not in sections:
            continue
        key = field["key"]
        incoming = {**field, **by_key.get(key, {})}
        incoming["default"] = stringify(incoming["default"])
        form = Parameter(data=incoming)
        if not form.is_valid():
            raise ValidationError(f"Check the parameter definition for {key}.")
        item = {**form.validated_data, "section": field["section"]}
        if incoming.get("retain") is True:
            if original is None or not key.startswith("env.") or item["type"] == "secret":
                raise ValidationError("Only non-secret variables can be retained during capture.")
            item["default"] = original.environment[key[4:]]
        name = item["name"].casefold()
        if name in names:
            raise ValidationError("Each parameter needs a unique name.")
        names.add(name)
        if not key.startswith("env."):
            allowed = (
                {"number"}
                if key in NUMERIC
                else {"boolean"}
                if key == "container_init"
                else {"text", "selection"}
            )
            if item["type"] not in allowed:
                raise ValidationError(f"Invalid type for {key}.")
        if item["type"] == "secret":
            if item["default"] or not item["configurable"] or not item["required"]:
                raise ValidationError("Secrets must be supplied separately for each service.")
        if item["type"] != "selection":
            item["options"] = []
        elif not item["options"] or len(set(item["options"])) != len(item["options"]):
            raise ValidationError("Provide unique selection options.")
        if item["default"] or not item["configurable"]:
            typed(item, item["default"])
        fields.append(item)
    result["fields"] = fields
    return result


def resolve(definition, overrides):
    if set(overrides) - {f["key"] for f in definition["fields"] if f["configurable"]}:
        raise ValidationError("Unknown or locked parameter.")
    return {f["key"]: typed(f, overrides.get(f["key"], f["default"])) for f in definition["fields"]}
