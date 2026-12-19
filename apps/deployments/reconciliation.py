"""Service reconciliation. Swarm owns scheduling, BumbleCD owns the applied spec."""

import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import timedelta

from django.conf import settings
from django.db import close_old_connections
from django.utils import timezone

from apps.core import notify
from apps.core.locks import LockBusy, operation_lock
from apps.core.models import DeploymentPolicy
from apps.core.orchestration import get_orchestrator
from orchestrator.convert import placement_spec, resources_spec
from orchestrator.errors import OrchestratorError

from . import fleets, jobs, monitoring, readiness, rollouts
from .domains import DomainError, requested_domains, validate_routing
from .health import check_tasks, edge_available
from .models import (
    ACTIVE_DEPLOYMENT_STATES,
    Application,
    ClusterEvent,
    Deployment,
    Environment,
    ResourceSample,
    ServiceJobRun,
    ServiceRuntime,
)
from .probes import needs_restart, ready
from .scaling import autoscale
from .scheduling import network_name
from .services import DeploymentError, deploy, make_spec, service_name
from .terminal import TerminalError, run_terminal

log = logging.getLogger(__name__)
Policy = ServiceRuntime.Policy
MAX_REPAIRS = 3


def report(runtime, state, message, level="info"):
    now = timezone.now()
    changed = (state, message) != (runtime.state, runtime.message)
    if not changed and runtime.checked_at and now - runtime.checked_at < timedelta(seconds=30):
        return
    runtime.state, runtime.message, runtime.checked_at = state, message, now
    runtime.save(update_fields=["state", "message", "checked_at"])
    if changed:
        ClusterEvent.objects.create(
            application_id=runtime.application_id,
            code="service." + state,
            level=level,
            message=message,
        )
        if level == "error":
            notify.recovery_failed(runtime.application, message)


def attempt(runtime, message, operation):
    """Limit both failed writes and apparently successful but ineffective recoveries."""
    if runtime.policy == Policy.PAUSED:
        return report(runtime, "paused", "Recovery paused.")
    if runtime.policy != Policy.AUTO:
        return report(runtime, "drift", message, "warning")
    now = timezone.now()
    if runtime.retry_at and runtime.retry_at > now:
        if runtime.state not in {"repairing", "failed"}:
            return report(
                runtime, "waiting", "Recovery is waiting for the retry delay. " + message, "warning"
            )
        return
    if runtime.attempts >= MAX_REPAIRS:
        return report(
            runtime,
            "blocked",
            "Automatic recovery stopped after three attempts. " + message,
            "error",
        )
    # Recheck intent after potentially slow observations and just before a write.
    if not ServiceRuntime.objects.filter(
        pk=runtime.pk, stopped=False, policy=Policy.AUTO, applied_id=runtime.applied_id
    ).exists():
        return
    if runtime.application.deployments.filter(state__in=ACTIVE_DEPLOYMENT_STATES).exists():
        return
    runtime.retry_at = now + timedelta(seconds=30 * 2**runtime.attempts)
    runtime.attempts += 1
    runtime.save(update_fields=["attempts", "retry_at"])
    try:
        operation()
    except (DeploymentError, OrchestratorError, TerminalError, DomainError, OSError):
        return report(
            runtime, "failed", f"Recovery attempt {runtime.attempts} failed. {message}", "error"
        )
    report(runtime, "repairing", f"Recovery attempt {runtime.attempts}. {message}")


def repair_labels(live, desired):
    # Retain unrelated metadata, including labels supplied by an operator.
    route = rf"{re.escape(desired.name)}(?:-\d+)?"
    namespace = re.compile(
        rf"traefik\.http\.(?:services\.{route}\.loadbalancer\.server\.port|"
        rf"routers\.{route}\.(?:rule|entrypoints|service|tls(?:\.certresolver|\.domains\[\d+\]\.main)?))"
    )

    def managed(key):
        return key in (
            "traefik.enable",
            "traefik.swarm.network",
            "bumblecd.domains",
            "bumblecd.domain-options",
        ) or namespace.fullmatch(key)

    return {
        **{k: v for k, v in live.labels.items() if not managed(k)},
        **{k: v for k, v in desired.labels.items() if managed(k)},
    }


def reconcile(runtime, engine, live, maintenance):
    app, job = runtime.application, runtime.applied
    if runtime.policy == Policy.PAUSED and not (job and job.spec.get("probes")):
        return report(runtime, "paused", "Recovery paused.")
    if runtime.stopped:
        readiness.publish(app.pk, {}, [], {})
        return report(runtime, "stopped", "Stopped by an operator.")
    if not job or job.application_id != app.pk or job.state != Deployment.State.SUBMITTED:
        return report(runtime, "pending", "No verified deployment to reconcile.")
    if not job.image:
        return report(runtime, "pending", "No resolved deployment image. Redeploy to resume.")
    if job.spec.get("service_name", service_name(app)) != service_name(app):
        return report(
            runtime, "blocked", "The service name changed. Review and redeploy.", "warning"
        )
    staging = app.rollouts.filter(finished=False).exists()
    desired = make_spec(job, job.image)
    if runtime.target_replicas and not app.engine and not desired.mounts:
        desired = replace(desired, replicas=runtime.target_replicas)
    checks = job.spec.get("probes") or {}
    if not live:
        readiness.publish(app.pk, {}, [], {})
        if (
            staging
            or app.engine
            or desired.mounts
            or not re.search(r"@sha256:[0-9a-f]{64}$", job.image)
            or maintenance
        ):
            return report(
                runtime,
                "missing",
                "Service missing. Review storage, node availability and image before redeploying.",
                "error",
            )
        return attempt(
            runtime,
            "Recreate missing stateless service from its pinned image.",
            lambda: deploy(job, resolved_image=job.image, create_only=True, replicas=desired.replicas),
        )
    if (
        live.labels.get("bumblecd.app-id") != str(app.pk)
        or live.labels.get("bumblecd.managed") != "true"
        or live.mode != ("global" if desired.global_mode else "replicated")
    ):
        readiness.publish(app.pk, {}, [], {})
        return report(
            runtime, "blocked", "Service ownership or mode changed. Review manually.", "error"
        )
    if desired.global_mode:
        desired = replace(desired, replicas=live.replicas_desired)
        if not desired.replicas:
            return report(runtime, "waiting", "No eligible nodes for this global workload.", "warning")
    if not live.replicas_desired:
        readiness.publish(app.pk, {}, [], {})
        return report(runtime, "stopped", "Swarm is scaled to zero. Redeploy to resume.")
    if live.update_state in {"updating", "paused", "rollback_started", "rollback_paused"}:
        return report(runtime, "waiting", "Swarm rollout or rollback in progress.", "warning")
    revision = live.labels.get("bumblecd.deployment-id")
    if (revision and revision != str(job.pk)) or (
        live.image != job.image and not live.image.startswith(job.image + "@sha256:")
    ):
        readiness.publish(app.pk, {}, [], {})
        return report(
            runtime,
            "revision",
            "Live deployment differs from the applied revision. Review before redeploying.",
            "warning",
        )
    if live.labels.get("bumblecd.environment-network") != desired.labels.get("bumblecd.environment-network"):
        readiness.publish(app.pk, {}, [], {})
        return report(runtime, "blocked", "Environment network changed. Review before redeploying.", "error")
    tasks = [
        t
        for t in engine.service_tasks(live.id)
        if t.service_id == live.id and t.desired_state == "running"
    ]
    # Swarm can replace a crashed task between sweeps, with no change to the
    # replica count. Keep task identities even on services without probes.
    running = {task.id: {} for task in tasks if task.is_running}
    started = len(running.keys() - runtime.replicas.keys())
    if runtime.replicas and started:
        message = (
            "Swarm started a new replica."
            if started == 1
            else f"Swarm started {started} new replicas."
        )
        ClusterEvent.objects.create(application=app, code="replica.started", message=message)
    if not checks and running != runtime.replicas:
        runtime.replicas = running
        runtime.save(update_fields=["replicas"])
    current = {}
    if checks:
        current = check_tasks(engine, app, desired, tasks, runtime, checks)
    # The stable service still receives traffic while a candidate is being tested.
    # Keep its endpoints fresh but leave changes to the rollout controller.
    if staging:
        return report(runtime, "waiting", "A staged deployment is being evaluated.")
    if runtime.policy == Policy.PAUSED:
        return report(runtime, "paused", "Recovery paused. Traffic checks remain active.")
    if any(t.node_id in maintenance for t in tasks) or app.database_node_id in maintenance:
        return report(runtime, "maintenance", "A hosting node is drained or paused.")
    if any(
        phrase in (task.error + task.message).lower()
        for task in tasks
        for phrase in ("insufficient", "no suitable node")
    ):
        return report(
            runtime,
            "capacity",
            "No suitable node. Check available memory, CPU and placement constraints.",
            "error",
        )

    # Do not silently move persistent workloads or overwrite operator constraints.
    # Check the placement keys explicitly requested by the applied configuration.
    if any(live.placement.get(k) != v for k, v in placement_spec(desired).items()):
        return report(runtime, "drift", "Node placement changed. Review before redeploying.", "warning")
    labels = repair_labels(live, desired)
    limits = dict(live.limits)
    for key in ("MemoryBytes", "NanoCPUs"):
        limits.pop(key, None)
    resources = resources_spec(desired)
    limits.update(resources.get("Limits", {}))
    reservations = resources.get("Reservations", {})
    drift = [
        name
        for name, differs in (
            ("replicas", desired.replicas != live.replicas_desired),
            ("routes", labels != live.labels),
            ("resource limits", limits != live.limits),
            ("reservations", any(live.reservations.get(k) != v for k, v in reservations.items())),
        )
        if differs
    ]
    if drift:

        def restore():
            validate_routing(engine, app, requested_domains(job.spec))
            if not edge_available(engine, desired):
                raise DeploymentError("Refresh the readiness provider.")
            engine.repair_service(
                live, replicas=desired.replicas, labels=labels, limits=limits, reservations=reservations,
            )

        return attempt(runtime, "Restore applied " + ", ".join(drift) + ".", restore)

    for task in tasks:
        if needs_restart(current.get(task.id, {})):

            def replace_replica(task=task):
                result = run_terminal(engine, app, task.id, "replace", replace=True)
                if result["exit_code"]:
                    raise TerminalError("Replica replacement was not acknowledged.")

            return attempt(
                runtime,
                f"Replace replica {task.slot} after failed startup or liveness checks.",
                replace_replica,
            )
    if live.replicas_running != desired.replicas:
        return report(
            runtime,
            "converging",
            f"Swarm is running {live.replicas_running} of {desired.replicas} replicas.",
            "warning",
        )
    if checks:
        if any(p["state"] == "unknown" for result in current.values() for p in result.values()):
            return report(
                runtime,
                "unknown",
                "Probe unavailable. Check worker access and overlay networking.",
                "error",
            )
        count = sum(ready(result) for result in current.values())
        if count != desired.replicas:
            return report(
                runtime,
                "unready",
                f"{count} of {desired.replicas} replicas ready for traffic.",
                "warning",
            )
        if any(result.get("liveness", {}).get("state") == "waiting" for result in current.values()):
            return report(runtime, "waiting", "Waiting for liveness checks to pass.")
    if (
        runtime.attempts
        and runtime.retry_at
        and timezone.now() > runtime.retry_at + timedelta(minutes=3)
    ):
        runtime.attempts, runtime.retry_at = 0, None
        runtime.save(update_fields=["attempts", "retry_at"])
    if runtime.previous_replicas:
        ServiceRuntime.objects.filter(pk=runtime.pk, scaling_revision=runtime.scaling_revision).update(
            previous_replicas=None,
        )
        runtime.previous_replicas = None
    if target := autoscale(runtime, set(running)):
        engine.repair_service(
            live, replicas=target, labels=live.labels, limits=live.limits, reservations=live.reservations,
        )
        return report(runtime, "converging", f"Scaling to {target} replicas.")
    report(
        runtime,
        "healthy",
        f"All {desired.replicas} replicas running. Applied configuration matches Swarm.",
    )


def recover_job(job):
    """Called with the same exclusive file lock held throughout deployment."""
    from .queueing import enqueue_deployment

    if timezone.now() - job.updated_at < timedelta(minutes=5):
        return
    rows = Deployment.objects.filter(pk=job.pk, state=job.state, updated_at=job.updated_at)
    if job.state == Deployment.State.QUEUED:
        if rows.update(updated_at=timezone.now()):
            ClusterEvent.objects.create(
                application_id=job.application_id,
                code="deployment.requeued",
                level="warning",
                message=f"Requeued unclaimed deployment #{job.pk}.",
            )
            enqueue_deployment(job)
        return
    message = "Worker interrupted. Check the live service before retrying."
    if rows.update(state=Deployment.State.FAILED, error=message, updated_at=timezone.now()):
        job.state, job.error = Deployment.State.FAILED, message
        ClusterEvent.objects.create(
            application_id=job.application_id,
            code="deployment.interrupted",
            level="error",
            message=f"Deployment #{job.pk}. {message}",
        )
        applied_id = (
            ServiceRuntime.objects.filter(application_id=job.application_id)
            .values_list("applied_id", flat=True)
            .first()
        )
        readiness.retain_applied(job.application_id, applied_id)
        notify.deployment_finished(job)


def next_probe(replicas):
    """Return the earliest probe deadline, excluding completed one-shot startup checks."""
    return min(
        (
            check["next"]
            for results in replicas.values()
            for kind, check in results.items()
            if kind != "startup" or check["state"] != "passed"
        ),
        default=None,
    )


def inspect_service(app_id, engine, maintenance):
    try:
        with operation_lock(f"runtime-{app_id}"):
            active = Deployment.objects.filter(
                application_id=app_id, state__in=ACTIVE_DEPLOYMENT_STATES
            ).first()
            if active:
                return recover_job(active)
            runtime = (
                ServiceRuntime.objects.select_related("application", "applied")
                .filter(application_id=app_id)
                .first()
            )
            if not runtime or (
                runtime.policy == Policy.PAUSED
                and not (runtime.applied and runtime.applied.spec.get("probes"))
            ):
                return
            if not runtime.applied_id and not runtime.stopped:
                return
            if runtime.applied:
                runtime.applied.application = runtime.application
            try:
                live = (
                    engine.get_service(service_name(runtime.application))
                    if not runtime.stopped
                    else None
                )
                reconcile(runtime, engine, live, maintenance)
                if (
                    live
                    and live.replicas_desired
                    and runtime.applied
                    and runtime.applied.spec.get("probes")
                ):
                    return next_probe(runtime.replicas)
            except (OrchestratorError, DeploymentError, DomainError, OSError, ValueError, KeyError):
                report(
                    runtime,
                    "error",
                    "Reconciliation failed. Check Swarm and the applied configuration.",
                    "error",
                )
    except LockBusy:
        # A live process is still in charge. Warn only, even if its rollout
        # exceeds the time budget. Never start a second deployment alongside it.
        warn_if_stalled(app_id)


def warn_if_stalled(app_id):
    job = (
        Deployment.objects.filter(application_id=app_id, state__in=ACTIVE_DEPLOYMENT_STATES)
        .only("id", "state", "updated_at")
        .first()
    )
    if not job or (timezone.now() - job.updated_at).total_seconds() < 300:
        return
    policy = DeploymentPolicy.current()
    budget = {
        Deployment.State.RUNNING: 2 * settings.BUILD_TIMEOUT,
        Deployment.State.CONVERGING: policy.pull_timeout + 2 * policy.convergence_timeout,
    }.get(job.state, 300)
    if (timezone.now() - job.updated_at).total_seconds() >= budget:
        ClusterEvent.objects.get_or_create(
            application_id=app_id,
            code="deployment.slow",
            level="warning",
            message=f"Deployment #{job.pk} is taking longer than expected. Check the worker logs.",
        )


def _inspect(app_id, engine, maintenance):
    close_old_connections()
    try:
        return inspect_service(app_id, engine, maintenance)
    except Exception:
        log.exception("Could not inspect service %s", app_id)
    finally:
        close_old_connections()


def check_nodes(engine, previous):
    try:
        swarm = engine.swarm_info()
        if not swarm or not swarm.control_available:
            raise OrchestratorError("Manager unavailable")
        nodes = engine.list_nodes()
    except OrchestratorError:
        if previous.get("manager") is not False:
            ClusterEvent.objects.create(
                code="cluster.unavailable", message="Swarm manager unreachable.", level="error"
            )
        previous["manager"] = False
        return None
    if previous.get("manager") is False:
        ClusterEvent.objects.create(
            code="cluster.recovered", message="Swarm manager reachable again."
        )
    previous["manager"] = True
    before = previous.get("nodes", {})
    after = {node.id: (node.hostname, node.state, node.availability) for node in nodes}
    for key in before.keys() | after.keys():
        hostname, state, availability = after.get(
            key, (before.get(key, ("",))[0], "removed", "unknown")
        )
        if before.get(key) == after.get(key) or (
            "nodes" not in previous and state == "ready" and availability == "active"
        ):
            continue
        ClusterEvent.objects.create(
            code="node." + state,
            node=key,
            level="info" if state == "ready" else "warning",
            message=f"{hostname} is {state} ({availability}).",
        )
    previous["nodes"] = after
    return {n.id for n in nodes if n.availability != "active" or n.state != "ready"}


def reconnect_networks(engine):
    try:
        _restore_memberships(engine)
    finally:
        close_old_connections()


def _restore_memberships(engine):
    # Compose replaces containers during upgrades. Restore their memberships
    # without redeploying any application or reattaching stopped environments.
    scopes = Environment.objects.filter(private_network=True, services__runtime__stopped=False,
                                        services__runtime__applied__isnull=False).distinct()
    for scope in scopes:
        try:
            engine.ensure_environment_network(network_name(scope), routed=scope.services.filter(domains__isnull=False).exists())
        except OrchestratorError:
            log.warning("Could not restore management network for environment %s", scope.pk)


def run_controller(stop):
    """One bounded controller per shared BumbleCD data directory, independent of Huey's job slots."""
    with (
        operation_lock("service-controller") as heartbeat,
        ThreadPoolExecutor(max_workers=4) as pool,
        ThreadPoolExecutor(max_workers=1, thread_name_prefix="monitor") as sampler,
        ThreadPoolExecutor(max_workers=1, thread_name_prefix="jobs") as scheduler,
        ThreadPoolExecutor(max_workers=1, thread_name_prefix="gitops") as git,
        ThreadPoolExecutor(max_workers=3, thread_name_prefix="preview") as previews,
    ):
        previous, deadlines, pending = {}, {}, {}
        engine = get_orchestrator()
        next_sweep = next_cleanup = next_sample = next_job = 0
        sampling = dispatch = syncing = None
        next_git = next_preview = 0
        staging = {}
        maintenance = network_task = None
        while not stop.is_set():
            if heartbeat:
                heartbeat()
            try:
                now = time.monotonic()
                # Check the whole cluster on the regular sweep. Between sweeps,
                # wake only services whose next probe is due.
                for pk, future in list(pending.items()):
                    if future.done():
                        del pending[pk]
                        deadline = future.result()
                        if deadline is not None:
                            deadlines[pk] = deadline
                if now >= next_sweep:
                    maintenance = check_nodes(engine, previous)
                    # Docker network joins can take seconds. Do not block probe deadlines.
                    if network_task and network_task.done():
                        finished, network_task = network_task, None
                        finished.result()
                    if maintenance is not None and network_task is None and not settings.HA:
                        network_task = pool.submit(reconnect_networks, engine)
                    ids = set(
                        ServiceRuntime.objects.filter(applied__isnull=False).values_list(
                            "application_id", flat=True
                        )
                    )
                    ids.update(
                        Deployment.objects.filter(state__in=ACTIVE_DEPLOYMENT_STATES).values_list(
                            "application_id", flat=True
                        )
                    )
                    deadlines.clear()
                    next_sweep = now + 15
                else:
                    wall_time = time.time()
                    ids = {pk for pk, when in deadlines.items() if when <= wall_time}
                if maintenance is not None:
                    for pk in ids - pending.keys():
                        deadlines.pop(pk, None)
                        pending[pk] = pool.submit(_inspect, pk, engine, maintenance)
                if now >= next_sample and (sampling is None or sampling.done()):
                    sampling = sampler.submit(monitoring.collect, engine)
                    next_sample = now + monitoring.INTERVAL
                if now >= next_job and (dispatch is None or dispatch.done()):
                    dispatch = scheduler.submit(jobs.collect, engine)
                    next_job = now + jobs.INTERVAL
                if now >= next_git and (syncing is None or syncing.done()):
                    syncing = git.submit(fleets.poll)
                    next_git = now + 60
                if now >= next_preview:
                    for pk, future in list(staging.items()):
                        if future.done():
                            del staging[pk]
                            future.result()
                    for pk in rollouts.Rollout.objects.filter(finished=False).values_list("pk", flat=True):
                        if pk not in staging:
                            staging[pk] = previews.submit(rollouts.tick, pk)
                    next_preview = now + 5
                if now >= next_cleanup:
                    ServiceJobRun.objects.filter(finished_at__lt=timezone.now() - timedelta(days=14)).delete()
                    ResourceSample.objects.filter(collected_at__lt=timezone.now() - monitoring.RETENTION).delete()
                    cutoff = timezone.now() - timedelta(days=14)
                    ClusterEvent.objects.filter(created_at__lt=cutoff).delete()
                    readiness.prune(set(Application.objects.values_list("pk", flat=True)))
                    next_cleanup = now + 3600
            except Exception:
                log.exception("Service controller sweep failed")
            finally:
                close_old_connections()
            stop.wait(1)
