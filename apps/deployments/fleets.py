"""Versioned multi-service plans with explicit ownership and optional Git polling."""

import re
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory

import yaml
from django.db import close_old_connections, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone

from apps.core.access import is_owner
from apps.core.locks import LockBusy, operation_lock
from orchestrator import kubernetes

from .domains import MAX_DOMAINS, DomainForm, normalize_hostname
from .git_checkout import checkout
from .git_oauth import resolve_branch
from .models import Application, Environment, Fleet, FleetPlan, ServiceRuntime, SourceConnection
from .probes import validate_probes
from .resources.catalog import TEMPLATES
from .resources.install import DATABASE_TEMPLATES, InstallInput, configure, nodes
from .scaling import ScalingInput
from .scheduling import PolicyError, check_quota, lock_scope
from .shared import KEY
from .sources import image_host, repository_host
from .stacks.runs import job_for

LIMIT = 65536


class ManifestLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        data = super().construct_mapping(node, deep)
        if len(data) != len(node.value) or any(type(k) is not str for k in data):
            raise PolicyError("Use unique text keys in the manifest.")
        return data


def parse(raw):
    try:
        if not isinstance(raw, str) or len(raw.encode()) > LIMIT:
            raise PolicyError("Use a bumblecd.yaml of at most 64 KiB.")
        for token in yaml.scan(raw):
            if isinstance(
                token, (yaml.tokens.AliasToken, yaml.tokens.AnchorToken, yaml.tokens.TagToken)
            ):
                raise PolicyError("Tags, anchors and aliases are disabled.")
        doc = yaml.load(raw, Loader=ManifestLoader)
    except (RecursionError, yaml.YAMLError, ValueError, OverflowError):
        raise PolicyError("Check the YAML syntax and indentation.") from None
    if (
        not isinstance(doc, dict)
        or set(doc) != {"apiVersion", "kind", "metadata", "services"}
        or doc["apiVersion"] not in ("bumblecd.io/v1", "waggle.io/v1")
        or doc["kind"] != "Stack"
        or not isinstance(doc["metadata"], dict)
        or set(doc["metadata"]) != {"name"}
        or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,59}", doc["metadata"]["name"])
        or not isinstance(doc["services"], dict)
        or not 1 <= len(doc["services"]) <= 25
    ):
        raise PolicyError("Expected bumblecd.io/v1 Stack with metadata.name and 1–25 services.")
    return doc


def amount(value, unit):
    if value is None:
        return None
    if not re.fullmatch(r"[1-9]\d{0,6}" + unit, str(value)):
        raise PolicyError("Use Mi for memory and m for CPU.")
    return int(value[: -len(unit)])


def configure_image(app, item, kube):
    keys = {
        "image",
        "port",
        "replicas",
        "registry",
        "command",
        "resources",
        "domains",
        "environment",
        "health",
        "autoscaling",
    }
    if item.keys() - keys or not item.get("image") or app.engine or app.repository:
        raise PolicyError("Unsupported image setting or service type change.")
    app.image = item["image"]
    host = image_host(app.image)
    registry = item.get("registry")
    if kube:
        if registry or item.get("domains") or item.get("autoscaling"):
            raise PolicyError(
                "The Kubernetes target supports internal image services with cluster-managed pull access."
            )
    else:
        connections = SourceConnection.objects.filter(kind="registry", host=host)
        if not registry and connections.count() != 1:
            raise PolicyError(f"Specify a registry connection ID for {host}.")
        app.connection = (
            get_object_or_404(connections, pk=registry) if registry else connections.get()
        )
    app.port = item.get("port", 8080)
    app.replicas = item.get("replicas", 1)
    env = item.get("environment", {})
    if not isinstance(env, dict) or any(
        not KEY.fullmatch(k) or not isinstance(v, str) or "\0" in v or "{{" in v
        for k, v in env.items()
    ):
        raise PolicyError("Use plain string environment values. Grant shared secrets separately.")
    app.environment = env
    app.environment_meta = {}
    command = item.get("command")
    if command is not None and (
        not isinstance(command, list)
        or not command
        or not all(isinstance(v, str) and "\0" not in v for v in command)
    ):
        raise PolicyError("Use a list of strings for command.")
    app.container_command = command
    checks = item.get("health", {})
    app.probes = validate_probes(
        {
            k: {"type": "http", "port": app.port, **v} if "command" not in v else v
            for k, v in checks.items()
        }
    )
    if "autoscaling" in item:
        scale = item["autoscaling"]
        if set(scale) - {"enabled", "minReplicas", "maxReplicas", "targetCPU"}:
            raise PolicyError("Unsupported autoscaling option.")
        if scale.get("enabled", True) and not app.cpu_millicores:
            raise PolicyError("Set a CPU limit before enabling autoscaling.")
        form = ScalingInput(
            data=dict(
                revision=0,
                automatic=scale.get("enabled", True),
                minimum=scale.get("minReplicas", 1),
                maximum=scale.get("maxReplicas", 5),
                cpu=scale.get("targetCPU", 70),
                replicas=app.replicas,
            )
        )
        form.is_valid(raise_exception=True)
        if form.validated_data["automatic"]:
            return {
                k: v for k, v in form.validated_data.items() if k not in ("revision", "replicas")
            }
    return {}


def compile_plan(fleet, manifest, apply=False):
    doc = parse(manifest["yaml"])
    kube = manifest["target"] == "kubernetes"
    if doc["metadata"]["name"] != fleet.name:
        raise PolicyError("Keep the Stack name unchanged.")
    preview, apps, seen = [], [], set()
    for slug, item in doc["services"].items():
        if not isinstance(item, dict):
            raise PolicyError("Each service needs a configuration.")
        app = fleet.scope.services.filter(slug=slug).first()
        if app and (kube or not fleet.members.filter(pk=app.pk).exists()):
            raise PolicyError("A service belongs to another Stack or was created separately.")
        app = app or Application(scope=fleet.scope, slug=slug)
        previous = app.updated_at.isoformat() if app.pk else ""
        resources = item.get("resources", {})
        if resources.keys() - {"cpu", "memory"}:
            raise PolicyError("Unsupported resource limit.")
        app.memory_mb = amount(resources.get("memory"), "Mi")
        app.cpu_millicores = amount(resources.get("cpu"), "m")
        policy = None
        if key := item.get("template"):
            if (
                kube
                or key not in DATABASE_TEMPLATES
                or set(item) - {"template", "node", "resources"}
            ):
                raise PolicyError(
                    "Managed database templates require Swarm and an explicit storage node."
                )
            if app.pk:
                if key != app.engine or item.get("node") != app.database_node_id:
                    raise PolicyError("The database engine and storage node are fixed.")
            else:
                ready = nodes()
                template = TEMPLATES[key]
                if item.get("node") not in {n.id for n in ready}:
                    raise PolicyError("Choose a ready node for each database.")
                form = InstallInput(data=dict(template=key, slug=slug, node=item["node"]))
                form.is_valid(raise_exception=True)
                app.image, app.port = template.image, template.port
                app.database_node_id = item["node"]
                app.template_revision = template.revision
                app.health_start_period = 90
                configure(app, form.validated_data, fleet.author, ready)
        else:
            policy = configure_image(app, item, kube)
        app.full_clean()
        if app.pk and app.bindings.filter(target__in=app.environment.keys()).exists():
            raise PolicyError(
                "A YAML variable would replace a shared setting. Choose a different name."
            )
        if app.pk and app.storage.exists() and (app.replicas != 1 or policy):
            raise PolicyError(
                "A volume attachment requires exactly one replica and no autoscaling."
            )
        hosts = item.get("domains", [])
        if not isinstance(hosts, list) or len(hosts) > MAX_DOMAINS:
            raise PolicyError("Use a list of domains within the service limit.")
        forms = []
        for host in hosts:
            host = normalize_hostname(host)
            instance = app.domains.filter(hostname=host).first() if app.pk else None
            form = DomainForm({"hostname": host}, app=app, instance=instance)
            if host in seen or not form.is_valid():
                raise PolicyError("Invalid or duplicate service hostname.")
            forms.append(form)
            seen.add(host)
        domains = [f.cleaned_data["hostname"] for f in forms]
        if app.pk and app.domains.exclude(hostname__in=domains).exists():
            raise PolicyError("Remove obsolete domains explicitly before applying this Stack.")
        preview.append(
            dict(
                name=slug,
                action="Apply" if kube else "Update" if app.pk else "Create",
                image=app.image,
                replicas=app.replicas,
                domains=domains,
                previous=previous,
            )
        )
        apps.append(app)
        if apply and not kube:
            app.save()
            fleet.members.add(app)
            app.assigned_members.add(fleet.author)
            for form in forms:
                form.instance.application = app
                form.save()
            if policy is not None:
                runtime, _ = ServiceRuntime.objects.get_or_create(application=app)
                runtime.scaling = policy
                runtime.scaling_revision += 1
                runtime.save(update_fields=["scaling", "scaling_revision"])
    if not kube:
        check_quota(fleet.scope, apps)
        for slug in fleet.members.exclude(slug__in=doc["services"]).values_list("slug", flat=True):
            preview.append(
                dict(name=slug, action="Retain", image="", replicas=0, domains=[], previous="")
            )
    return preview, apps


@transaction.atomic
def plan(fleet, raw, revision="", target="swarm"):
    fleet = Fleet.objects.select_for_update().get(pk=fleet.pk)
    last = fleet.plans.order_by("-id").first()
    if target not in ("swarm", "kubernetes") or (last and last.manifest["target"] != target):
        raise PolicyError("Choose a new Stack name to switch targets.")
    manifest = {"yaml": raw, "target": target}
    preview, apps = compile_plan(fleet, manifest)
    if target == "kubernetes":
        kubernetes.submit(fleet, apps, preview=True)
    row = fleet.plans.create(preview=preview, manifest=manifest, revision=revision)
    fleet.message = "Awaiting approval"
    fleet.revision = revision
    fleet.save()
    return row


@transaction.atomic
def apply_plan(row):
    fleet = Fleet.objects.select_for_update().get(pk=row.fleet_id)
    lock_scope(fleet.scope_id)
    row = fleet.plans.get(pk=row.pk)
    if row.applied_at:
        return
    if (
        not fleet.author
        or not fleet.author.is_active
        or not is_owner(fleet.author)
        or fleet.plans.filter(pk__gt=row.pk).exists()
        or row.created_at < timezone.now() - timedelta(hours=24)
        or (
            row.revision
            and (
                not fleet.connection
                or resolve_branch(fleet.connection, fleet.repository, fleet.branch) != row.revision
            )
        )
    ):
        raise PolicyError("Plan expired or superseded. Generate a new plan.")
    preview, apps = compile_plan(fleet, row.manifest, apply=True)
    if row.preview != preview:
        raise PolicyError("Services changed. Review a fresh plan.")
    if row.manifest["target"] == "kubernetes":
        kubernetes.submit(fleet, apps, preview=True)
        kubernetes.submit(fleet, apps, preview=False)
        fleet.message = "Kubernetes accepted the resources"
    else:
        row.deployments = [job_for(app).pk for app in apps]
        fleet.message = "Deployments queued"
    row.applied_at = timezone.now()
    row.save()
    fleet.save()


def sync(pk):
    with operation_lock(f"gitops-{pk}"):
        fleet = Fleet.objects.get(pk=pk)
        if (
            not fleet.connection
            or not fleet.author
            or not fleet.author.is_active
            or not is_owner(fleet.author)
        ):
            raise PolicyError("Git sync requires an active Owner and connection.")
        revision = resolve_branch(fleet.connection, fleet.repository, fleet.branch)
        if revision == fleet.revision:
            latest = fleet.plans.order_by("-pk").first()
            if latest and latest.applied_at:
                return
            if latest and latest.created_at >= timezone.now() - timedelta(hours=24):
                # An earlier attempt may have hit a temporary deployment conflict.
                # Reuse the approved revision and run the same freshness checks.
                if fleet.automatic and latest.revision == revision:
                    apply_plan(latest)
                return
        with TemporaryDirectory() as folder:
            root = Path(folder) / "repo"
            checkout(
                root, fleet.repository, revision, [fleet.connection], timeout=45, submodules=False
            )
            path = root / "bumblecd.yaml"
            if not path.exists() and not path.is_symlink():
                path = root / "waggle.yaml"
            if path.is_symlink() or not path.is_file() or path.stat().st_size > LIMIT:
                raise PolicyError("Missing or invalid bumblecd.yaml.")
            raw = path.read_text(encoding="utf-8")
        with transaction.atomic():
            current = Fleet.objects.select_for_update().get(pk=pk)
            if (
                current.updated_at != fleet.updated_at
                or not is_owner(current.author)
                or not current.author.is_active
            ):
                return
            row = plan(current, raw, revision)
        if current.automatic:
            apply_plan(row)


def poll():
    try:
        for pk in Fleet.objects.exclude(repository="").values_list("pk", flat=True):
            try:
                sync(pk)
            except LockBusy:
                continue
            except Exception:
                Fleet.objects.filter(pk=pk).update(
                    message="Sync failed. Review repository access, settings and manifest."
                )
            Fleet.objects.filter(pk=pk).update(checked=timezone.now())
    finally:
        close_old_connections()


def change(data, user):
    action = data["action"]
    if action == "apply":
        apply_plan(get_object_or_404(FleetPlan, pk=data["id"]))
        return "Stack applied."
    if action == "disconnect":
        fleet = get_object_or_404(Fleet, pk=data["id"])
        fleet.connection = None
        fleet.repository = fleet.revision = fleet.message = ""
        fleet.automatic = False
        fleet.save()
        return "Git sync disabled. Existing services retained."
    with transaction.atomic():
        scope = get_object_or_404(Environment, pk=data["scope"])
        name = parse(data["yaml"])["metadata"]["name"] if action == "plan" else data["name"]
        if not re.fullmatch("[a-z0-9][a-z0-9-]{0,59}", name):
            raise PolicyError("Enter the Stack name in the manifest.")
        fleet, _ = Fleet.objects.select_for_update().get_or_create(
            scope=scope, name=name, defaults={"author": user}
        )
        if fleet.connection:
            raise PolicyError("Disconnect the current repository before replacing it.")
        fleet.author = user
        fleet.save()
        if action == "plan":
            plan(fleet, data["yaml"], target=data.get("target", "swarm"))
            return "Plan ready for review."
        if action != "connect":
            raise PolicyError("Unknown Stack action.")
        latest = fleet.plans.order_by("-pk").first()
        if latest and latest.manifest["target"] != "swarm":
            raise PolicyError("Git sync currently targets Swarm Stacks.")
        fleet.repository = data["repository"]
        fleet.branch = data["branch"]
        fleet.connection = get_object_or_404(
            SourceConnection,
            pk=data["connection"],
            kind="git",
            host=repository_host(fleet.repository),
        )
        fleet.automatic = data.get("automatic") is True
        fleet.message = "Waiting for Git sync"
        fleet.full_clean(exclude=["checked"])
        fleet.save()
        return "Connected. The controller checks bumblecd.yaml every minute."
