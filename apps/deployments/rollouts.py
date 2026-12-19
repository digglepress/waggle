"""Keep the last deployed service intact until a staged revision is approved."""

import json
import time
from dataclasses import replace
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.db import close_old_connections, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone

from apps.core.locks import LockBusy, operation_lock
from apps.core.orchestration import get_orchestrator
from orchestrator.spec import RegistryAuth

from . import probes, readiness, services, shared, tasks
from .git_oauth import resolve_branch
from .models import ACTIVE_DEPLOYMENT_STATES, Application, ClusterEvent, Deployment, Rollout
from .monitoring import traffic, traffic_counters
from .scheduling import PolicyError, check_quota, check_revision, lock_scope


def validate(app, values):
    runtime = getattr(app, "runtime", None)
    if (
        app.engine
        or not runtime
        or runtime.stopped
        or not runtime.applied_id
        or runtime.scaling.get("automatic")
        or app.deployments.filter(state__in=ACTIVE_DEPLOYMENT_STATES).exists()
        or app.job_runs.filter(finished_at=None).exists()
    ):
        raise PolicyError(
            "Choose a running stateless service without autoscaling or pending operations."
        )
    previous = runtime.applied.spec
    for spec in [values, previous]:
        if (
            spec.get("volumes")
            or spec.get("storage")
            or spec.get("global_mode")
            or spec.get("domain_options")
            or not spec.get("domains")
            or any(v["type"] == "command" for v in spec.get("probes", {}).values())
            or any(
                spec.get(k) != values.get(k) for k in ["domains", "port", "network", "service_name"]
            )
        ):
            raise PolicyError(
                "Use replicated services with unchanged root domains, port and network, without mounts or command probes."
            )


def change(data):
    action = data["action"]
    if action == "start":
        app = get_object_or_404(Application, pk=data["service"])
        values = services.snapshot(app)
        if values.get("git_branch"):
            values["revision"] = resolve_branch(app.connection, app.repository, app.git_branch)
        threshold = int(data.get("threshold", 5))
        if not 1 <= threshold <= 100:
            raise PolicyError("Choose an error threshold from 1 to 100 percent.")
        with transaction.atomic():
            scope = lock_scope(app.scope_id)
            app.refresh_from_db()
            validate(app, values)
            check_revision(app, values)
            job = app.deployments.create(spec=values, state="preview")
            app.rollouts.create(candidate=job, baseline=app.runtime.applied, threshold=threshold)
            check_quota(scope)
        return "Candidate queued. Traffic stays on the current release."
    with transaction.atomic():
        row = get_object_or_404(Rollout.objects.select_for_update(), pk=data["id"], finished=False)
        if action == "abort" and row.state in ("pending", "checking", "ready"):
            row.state = "abort"
        elif action == "promote" and row.state == "ready" and row.weight == row.requested:
            row.state = "promote"
        elif (
            action == "traffic"
            and row.state == "ready"
            and data["weight"] in [0, 5, 10, 25, 50, 100]
        ):
            row.requested = data["weight"]
        else:
            raise PolicyError("Refresh the staged deployment before continuing.")
        row.save()
    return "The controller will apply this change after its next check."


def route(row, addresses, weight):
    path = Path(settings.READINESS_DIR) / f"preview-{row.application_id}.yml"
    if not weight:
        path.unlink(missing_ok=True)
        return
    source = row.candidate.spec
    name = f"canary-{row.pk}"
    stable = source["service_name"]
    if services.gated(row.baseline.spec):
        stable += f"-ready-{row.baseline_id}@file"
    else:
        stable += "@swarm"
    router = {
        "entryPoints": ["websecure" if settings.ROUTE_TLS else "web"],
        "rule": " || ".join(f"Host(`{h}`)" for h in source["domains"]),
        "priority": 100000,
        "service": name + "-split",
    }
    if settings.ROUTE_TLS:
        router["tls"] = {}
    backends = [{"name": name, "weight": weight}]
    if weight != 100:
        backends.append({"name": stable, "weight": 100 - weight})
    servers = [{"url": f"http://{ip}:{source['port']}"} for ip in sorted(addresses)]
    body = {
        "http": {
            "routers": {name: router},
            "services": {
                name: {"loadBalancer": {"servers": servers}},
                name + "-split": {"weighted": {"services": backends}},
            },
        }
    }
    readiness.write_route(path, json.dumps(body, sort_keys=True))


def prepare(engine, row, name):
    job = row.candidate
    values = job.spec
    connection = services._deployment_connection(job)
    if values["image"]:
        image = values["image"]
        auth = (
            RegistryAuth(connection.host, connection.username, connection.credential)
            if connection and connection.credential
            else None
        )
    else:
        image = services.build_image(job, connection)
        auth = services._built_image_auth(values, image)
    spec = services.make_spec(job, image, auth)
    shared.ensure_files(engine, values)
    labels = {"bumblecd.preview": str(row.pk), "traefik.enable": "false"}
    engine.create_service(replace(spec, name=name, network_aliases={}, labels=labels))
    job.image = image
    job.save(update_fields=["image"])


def finish(engine, row, name, message):
    if settings.READINESS_DIR:
        route(row, [], 0)
        if row.weight or row.state in ("promote", "promoting"):
            # Let the edge consume the route withdrawal before removing the backend.
            time.sleep(3)
    preview = engine.get_service(name)
    if preview and preview.labels.get("bumblecd.preview") == str(row.pk):
        engine.remove_service(preview.id)
    promoted = Deployment.objects.filter(pk=row.candidate_id, state="submitted").exists()
    with transaction.atomic():
        if not promoted:
            Deployment.objects.filter(pk=row.candidate_id, state="preview").update(
                state="failed", error=message
            )
        row.state = "promoted" if promoted else "withdrawn"
        row.message = "Promotion complete." if promoted else message
        row.weight = 0
        row.finished = True
        row.save()
        ClusterEvent.objects.create(
            application=row.application,
            code="rollout." + row.state,
            message=row.message,
            level="info" if promoted else "warning",
        )


def evaluate(row, engine, name):
    if row.state == "abort":
        return finish(engine, row, name, "Candidate withdrawn by an operator.")
    if not settings.READINESS_DIR or not engine.readiness_available():
        raise PolicyError("Enable the Traefik file provider on the controller.")
    job, app = row.candidate, row.application
    if job.state == "submitted":
        return finish(engine, row, name, "Promotion complete.")
    if row.state == "promoting":
        raise PolicyError("The promotion was interrupted. Check the live service before retrying.")
    if job.state != "preview" or app.runtime.applied_id != row.baseline_id:
        raise PolicyError("Baseline changed or promotion failed.")
    validate(app, job.spec)
    stable = services.owned_service(engine, app)
    if (
        not stable
        or stable.labels.get("bumblecd.deployment-id") != str(row.baseline_id)
        or not stable.is_converged
        or not stable.replicas_running
    ):
        raise PolicyError("Stable service changed or became unavailable.")
    services.validate_routing(engine, app, job.spec["domains"])
    candidate = engine.get_service(name)
    if not candidate and row.state == "pending":
        prepare(engine, row, name)
        Rollout.objects.filter(pk=row.pk, state="pending").update(state="checking")
        return
    if not candidate or candidate.labels.get("bumblecd.preview") != str(row.pk):
        raise PolicyError("Candidate missing or ownership changed.")
    values = job.spec
    checks = values.get("probes") or probes.validate_probes(
        {"readiness": {"type": "tcp", "port": values["port"]}}
    )
    previous = row.counters or {}
    addresses = []
    results = {}
    for task in engine.service_tasks(candidate.id):
        if task.is_running and task.desired_state == "running":
            status = probes.evaluate(
                checks,
                previous.get("tasks", {}).get(task.id, {}),
                lambda check, t=task: probes.probe(engine, app, t, check, values["network"]),
            )
            results[task.id] = status
            if all(status.get(k, {}).get("state") == "passed" for k in checks):
                if address := probes.task_address(task, values["network"]):
                    addresses.append(address)
    if len(addresses) != values["replicas"]:
        if row.state in ("ready", "promote") or timezone.now() - row.created_at > timedelta(
            minutes=10
        ):
            raise PolicyError("The candidate failed its health checks.")
        Rollout.objects.filter(pk=row.pk, state__in=["pending", "checking"]).update(
            state="checking", counters={"tasks": results}
        )
        return
    counters = traffic_counters(engine.edge_metrics())
    metrics = traffic(counters, [f"canary-{row.pk}@file"], previous, 1)
    if row.weight and counters is None:
        raise PolicyError("Traffic metrics unavailable. Candidate withdrawn.")
    if (
        row.weight
        and metrics.get("requests", 0) >= 10
        and (metrics["errors"] or 0) >= row.threshold
    ):
        raise PolicyError("Candidate exceeded its HTTP error threshold.")
    if row.weight and 0 <= metrics.get("requests", -1) < 10:
        # Keep the start of the sample window for low-traffic services.
        metrics["counters"] = previous.get("counters")
    if row.state == "promote":
        if not Rollout.objects.filter(pk=row.pk, state="promote").update(state="promoting"):
            return
        route(row, addresses, 100)
        time.sleep(3)
        Deployment.objects.filter(pk=job.pk, state="preview").update(
            state="queued", image=candidate.image
        )
        tasks._execute(job.pk)
        finish(engine, row, name, "Promotion failed. Check the deployment log.")
        return
    if row.requested and counters is None:
        raise PolicyError("Traffic metrics unavailable. Check the edge.")
    route(row, addresses, row.requested)
    Rollout.objects.filter(pk=row.pk, state=row.state).update(
        state="ready",
        weight=row.requested,
        counters={"tasks": results, "counters": metrics.get("counters")},
        message=f"{len(addresses)} healthy replicas",
    )


def tick(pk):
    try:
        row = Rollout.objects.get(pk=pk, finished=False)
        engine = get_orchestrator()
        with operation_lock(f"runtime-{row.application_id}"):
            row.refresh_from_db()
            if row.finished:
                return
            name = f"{settings.OBJECT_PREFIX}-preview-{row.pk}"
            try:
                evaluate(row, engine, name)
            except PolicyError as exc:
                finish(engine, row, name, str(exc))
            except Exception:
                finish(
                    engine,
                    row,
                    name,
                    "Candidate could not be verified. Check the image, edge and service configuration.",
                )
    except (LockBusy, Rollout.DoesNotExist):
        pass
    finally:
        close_old_connections()
