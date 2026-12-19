"""Versioned, explicit grants. Never interpret arbitrary service text as a grant."""

import re
from dataclasses import replace

from django.conf import settings
from django.db import transaction
from django.shortcuts import get_object_or_404

from orchestrator.spec import FileRef, Mount

from .models import Application, Environment, Project, SettingBinding, SharedSetting
from .scheduling import PolicyError

KEY = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,99}")
PATH = re.compile(r"(/[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,170})")


def path_valid(target):
    return bool(PATH.fullmatch(target)) and all(
        part not in {"", ".", ".."} for part in target.split("/")[1:]
    )


def allowed_scopes(scope):
    return {"global", f"project:{scope.project_id}", f"environment:{scope.pk}"}


def capture(app):
    if not app.pk:
        return {}
    items = []
    for ref in app.bindings.select_related("setting").order_by("target"):
        if ref.setting.scope not in allowed_scopes(app.scope):
            raise PolicyError("Remove the out-of-scope shared configuration.")
        version = ref.setting.versions.order_by("-pk").first()
        items.append(
            dict(
                key=ref.target,
                name=ref.setting.name,
                version=version.pk,
                token=version.token.hex,
                value=version.value,
                secret=ref.setting.secret,
            )
        )
    mounts = list(
        app.storage.order_by("pk").values("pk", "target", "node", "source", "generation", "driver")
    )
    return {**({"shared": items} if items else {}), **({"storage": mounts} if mounts else {})}


def apply_bindings(app, values, spec):
    if not (values.get("shared") or values.get("storage")):
        return spec
    if app.engine or values.get("storage", []) != capture(app).get("storage", []):
        raise PolicyError("Storage attachments changed. Deploy the current configuration.")
    env = dict(spec.env)
    files = list(spec.secrets)
    mounts = list(spec.mounts)
    targets = {m.target for m in mounts}
    placement = spec.placement
    for volume in values.get("storage", []):
        if spec.global_mode or spec.replicas != 1 or volume["target"] in targets:
            raise PolicyError("Persistent attachments need one replica and a unique mount path.")
        targets.add(volume["target"])
        mounts.append(
            Mount(
                source=volume["source"],
                target=volume["target"],
                type="volume",
                volume_driver=settings.VOLUME_PROFILES.get(volume["driver"], {}).get(
                    "driver", volume["driver"]
                ),
            )
        )
        placement = replace(
            placement, constraints=(*placement.constraints, "node.id == " + volume["node"])
        )
    for item in values.get("shared", []):
        key = item["key"]
        if key.startswith("/"):
            if key in targets:
                raise PolicyError("Choose a unique path for the shared file.")
            targets.add(key)
            files.append(
                FileRef(name=settings.OBJECT_PREFIX + "-value-" + item["token"], target=key)
            )
        else:
            if key in env:
                raise PolicyError(f"Remove the local {key} variable before using a shared value.")
            env[key] = item["value"]
    # Avoid simultaneous old and new writers when updating a service with retained data.
    update = (
        replace(spec.update_config, order="stop-first")
        if values.get("storage")
        else spec.update_config
    )
    return replace(
        spec,
        env=env,
        secrets=tuple(files),
        mounts=tuple(mounts),
        placement=placement,
        update_config=update,
    )


def ensure_files(engine, values):
    for item in values.get("shared", []):
        if item["key"].startswith("/"):
            name = settings.OBJECT_PREFIX + "-value-" + item["token"]
            if not engine.has_secret(name):
                engine.create_secret(
                    name,
                    item["value"].encode(),
                    labels={"bumblecd.setting-version": str(item["version"])},
                )


def redact(message, spec):
    for item in spec.get("shared", []):
        if item["value"]:
            message = message.replace(item["value"], "••••")
    return message


def listing():
    return [
        dict(
            id=item.pk,
            name=item.name,
            scope=item.scope,
            secret=item.secret,
            versions=list(item.versions.order_by("-pk").values("id", "created_at")),
            references=list(item.bindings.values("id", "service_id", "target")),
        )
        for item in SharedSetting.objects.all().order_by("name")
    ]


@transaction.atomic
def change(data):
    from .queueing import create_deployment
    from .stacks.runs import enqueue

    action = data["action"]
    if action == "create":
        scope = data["scope"]
        if scope != "global":
            kind, _, pk = scope.partition(":")
            if kind not in {"project", "environment"} or not pk.isdigit():
                raise PolicyError("Select a scope.")
            get_object_or_404(Project if kind == "project" else Environment, pk=int(pk))
        if not KEY.fullmatch(data["name"]):
            raise PolicyError("Choose a valid variable name.")
        item = SharedSetting.objects.create(
            name=data["name"], scope=scope, secret=data.get("secret") is True
        )
    else:
        item = get_object_or_404(SharedSetting.objects.select_for_update(), pk=data["id"])
        if item.versions.latest("pk").pk != data.get("version"):
            raise PolicyError("The shared value changed. Reload before continuing.")
    affected = []
    if action in ("create", "rotate", "restore"):
        value = (
            get_object_or_404(item.versions, pk=data["restore"]).value
            if action == "restore"
            else data["value"]
        )
        if (
            not isinstance(value, str)
            or not value
            or len(value.encode()) > 65536
            or "\x00" in value
        ):
            raise PolicyError("Provide a value up to 64 KiB.")
        item.versions.create(value=value)
        affected = list(Application.objects.filter(bindings__setting=item).distinct())
    elif action == "bind":
        service = get_object_or_404(
            Application, pk=data["service"], template_key="", database_engine=""
        )
        target = data["target"]
        if item.scope not in allowed_scopes(service.scope):
            raise PolicyError("The service is outside the selected scope.")
        if not (
            KEY.fullmatch(target) or (path_valid(target) and target.startswith("/run/secrets/"))
        ):
            raise PolicyError("Enter an environment key or a path under /run/secrets/.")
        if target in service.environment:
            raise PolicyError("That name is already used in the service.")
        SettingBinding.objects.create(setting=item, service=service, target=target)
        affected = [service]
    elif action == "unbind":
        ref = get_object_or_404(item.bindings, pk=data["reference"])
        affected = [ref.service]
        ref.delete()
    elif action == "delete" and not item.bindings.exists():
        item.delete()
        return "Shared value deleted. Previous deployment snapshots remain available."
    else:
        raise PolicyError("Remove references before deleting a value.")
    if data.get("deploy") is True:
        for app in affected:
            job = create_deployment(app, "deploy")
            transaction.on_commit(lambda job=job: enqueue(job))
        return f"Saved and queued {len(affected)} deployments."
    return "Saved. Changes take effect on the next deployment."
