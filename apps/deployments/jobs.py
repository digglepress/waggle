"""One-off and UTC cron jobs run on Swarm, never inside a serving replica."""

import logging
from dataclasses import replace
from datetime import timedelta
from functools import lru_cache

from django.conf import settings
from django.db import close_old_connections, transaction
from django.db.models import Q
from django.utils import timezone
from huey import crontab

from apps.core.access import has_permission
from orchestrator.errors import OrchestratorError
from orchestrator.spec import RegistryAuth, RestartPolicy

from .models import (
    ACTIVE_DEPLOYMENT_STATES,
    ClusterEvent,
    ServiceJob,
    ServiceJobRun,
    ServiceRuntime,
)
from .scheduling import PolicyError, check_quota, lock_scope, network_name
from .services import (
    DeploymentError,
    _built_image_auth,
    _deployment_connection,
    make_spec,
    owned_service,
)
from .shared import redact

log = logging.getLogger(__name__)
INTERVAL = 5


def authorized(user):
    return bool(
        user
        and user.is_staff
        and all(
            has_permission(user, permission)
            for permission in (
                "services.view",
                "services.use_terminal",
                "services.manage_jobs",
            )
        )
    )


@lru_cache(maxsize=256)
def cron_match(schedule):
    parts = schedule.split()
    if len(parts) != 5 or not schedule.isascii():
        raise ValueError("Enter five numeric cron fields in UTC.")
    minute, hour, day, month, weekday = parts
    try:
        if not day.startswith("*") and not weekday.startswith("*"):
            # Traditional cron treats two restricted day fields as alternatives.
            by_date = crontab(minute, hour, day, month, "*", strict=True)
            by_week = crontab(minute, hour, "*", month, weekday, strict=True)
            return lambda instant: by_date(instant) or by_week(instant)
        return crontab(*parts, strict=True)
    except (ValueError, OverflowError) as exc:
        raise ValueError(
            "Invalid UTC schedule. Use numeric fields, lists, ranges or steps."
        ) from exc


def event(run, state):
    ClusterEvent.objects.create(
        application_id=run.application_id,
        code="job." + state,
        level="warning" if state in {"failed", "skipped", "timed_out"} else "info",
        message=f"Job {run.name} #{run.pk} {state.replace('_', ' ')}.",
    )


def applied(app):
    runtime = ServiceRuntime.objects.select_related("applied").filter(application=app).first()
    if (
        app.engine
        or not runtime
        or runtime.stopped
        or not runtime.applied
        or not runtime.applied.image
        or runtime.applied.state != "submitted"
    ):
        raise PolicyError("Deploy and start this Git or image service before running jobs.")
    if app.rollouts.filter(finished=False).exists() or app.deployments.filter(state__in=ACTIVE_DEPLOYMENT_STATES).exists():
        raise PolicyError("Wait for the current deployment to finish.")
    if runtime.applied.spec.get("network", settings.PROXY_NETWORK) != network_name(app.scope):
        raise PolicyError("Redeploy the service on the current environment network.")
    return runtime.applied


def enqueue(job, actor, scope, slot=None):
    """The caller holds the environment admission lock and the definition row."""
    deployment = None
    try:
        if not authorized(actor):
            raise PolicyError("The job author no longer has permission to run jobs.")
        if job.runs.filter(finished_at=None).exists():
            raise PolicyError("This job already has an active run.")
        deployment = applied(job.application)
        check_quota(
            scope,
            extra=(
                ("new-job", job.pk),
                {
                    **deployment.spec,
                    "replicas": 1, "global_mode": False,
                    "volumes": [],
                },
            ),
        )
        status = {}
    except PolicyError as exc:
        if slot is None:
            raise
        status = {"state": "skipped", "finished_at": timezone.now(), "message": str(exc)}
    run = ServiceJobRun.objects.create(
        job=job,
        actor=actor,
        application=job.application,
        deployment=deployment,
        scheduled_for=slot,
        name=job.name,
        command=job.command,
        timeout=job.timeout,
        **status,
    )
    event(run, run.state)
    return run


@transaction.atomic
def schedule_job(pk, scope_id, slot):
    scope = lock_scope(scope_id)
    job = ServiceJob.objects.select_for_update().filter(pk=pk, enabled=True).first()
    if (
        not job
        or not job.schedule
        or (job.last_slot and job.last_slot >= slot)
        or not cron_match(job.schedule)(slot)
    ):
        return
    job.last_slot = slot
    job.save(update_fields=["last_slot"])
    enqueue(job, job.author, scope, slot)


def resource_name(run):
    return f"{settings.OBJECT_PREFIX}-job-{run.token.hex}"


def job_spec(run, engine):
    deployment = applied(run.application)
    if deployment.pk != run.deployment_id:
        raise PolicyError("The applied revision changed. Start a new run.")
    live = owned_service(engine, run.application)
    if (
        not live
        or not live.replicas_desired
        or live.labels.get("bumblecd.deployment-id") != str(deployment.pk)
        or (
            live.image != deployment.image
            and not live.image.startswith(deployment.image + "@sha256:")
        )
    ):
        raise PolicyError("The running service does not match the applied deployment.")
    if deployment.spec["image"]:
        source = _deployment_connection(deployment)
        auth = (
            RegistryAuth(source.host, source.username, source.credential)
            if source and source.credential
            else None
        )
    else:
        auth = _built_image_auth(deployment.spec, live.image)
    spec = make_spec(deployment, live.image, auth)
    labels = {"bumblecd.job-run": run.token.hex, "traefik.enable": "false"}
    return replace(
        spec,
        name=resource_name(run),
        single_run=True,
        global_mode=False,
        replicas=1,
        command=("/bin/sh", "-c"),
        args=(run.command,),
        restart_policy=RestartPolicy(condition="none", max_attempts=0),
        healthcheck=None,
        disable_image_healthcheck=True,
        labels=labels,
        container_labels=labels,
        network_aliases={},
        mounts=(),
        ports=(),
        secrets=(),
        configs=(),
    )


def finish(run, state, message=""):
    with transaction.atomic():
        run.finished_at = timezone.now()
        run.state = state
        run.message = message
        run.save(update_fields=["state", "message", "finished_at", "exit_code", "output"])
        event(run, state)


def cleanup(engine, run, service, state, message=""):
    # Persist the result before removal. A restart during cleanup must not
    # reinterpret a missing service as a new dispatch or lose its exit code.
    if run.state != "cleaning":
        try:
            lines = engine.service_logs(service.id, tail=200)
            run.output = redact("\n".join(lines), run.deployment.spec)[-32768:]
        except Exception:
            run.output = "Job output unavailable."
        run.state = "cleaning"
        run.message = message
        run.result = state
        run.save(update_fields=["state", "message", "output", "result", "exit_code"])
    if service:
        engine.remove_service(service.id)
    finish(run, run.result, run.message)


def inspect_run(engine, run, now):
    service = engine.get_service(resource_name(run))
    if service and service.labels.get("bumblecd.job-run") != run.token.hex:
        return finish(run, "failed", "A different Swarm resource owns this name.")
    if run.state == "cleaning":
        return cleanup(engine, run, service, "")
    reason = ""
    if run.cancel_requested:
        reason = "Cancelled by an operator."
    elif not authorized(run.actor):
        reason = "The operator no longer has permission to run jobs."
    if not service:
        if reason:
            return finish(run, "cancelled", reason)
        if run.state != "queued":
            # A worker can lose the create response. Never blindly replay commands.
            if run.state == "starting" and now < run.started_at + timedelta(seconds=30):
                return
            return finish(
                run, "failed", "Swarm job missing. Check previous effects before retrying."
            )
        if now > run.created_at + timedelta(minutes=5):
            return finish(
                run, "skipped", "The queued run expired while the worker was unavailable."
            )
        try:
            spec = job_spec(run, engine)
        except (DeploymentError, PolicyError, ValueError) as exc:
            return finish(run, "failed", str(exc)[:240])
        if not ServiceJobRun.objects.filter(
            pk=run.pk, state="queued", cancel_requested=False
        ).update(
            state="starting",
            started_at=now,
        ):
            return
        engine.create_service(spec)
        return
    if not run.started_at:
        return finish(run, "failed", "Unexpected Swarm job already exists.")
    if reason:
        return cleanup(engine, run, service, "cancelled", reason)
    tasks = engine.service_tasks(service.id)
    for task in tasks:
        if task.state == "complete" or task.is_failed or task.state in {"shutdown", "remove"}:
            run.exit_code = task.exit_code
            if task.state == "complete" and task.exit_code in (0, None):
                return cleanup(engine, run, service, "succeeded")
            return cleanup(engine, run, service, "failed", f"Swarm task {task.state}.")
    if now >= run.started_at + timedelta(seconds=run.timeout):
        return cleanup(engine, run, service, "timed_out", "Run exceeded its time limit.")
    if run.state == "starting" and any(task.is_running for task in tasks):
        run.state = "running"
        run.save(update_fields=["state"])
        event(run, "running")


def sweep(engine):
    now = timezone.now()
    slot = now.replace(second=0, microsecond=0)
    due = (
        ServiceJob.objects.filter(enabled=True)
        .exclude(schedule="")
        .filter(Q(last_slot__lt=slot) | Q(last_slot=None))
    )
    for pk, scope_id, schedule in due.values_list("pk", "application__scope_id", "schedule"):
        try:
            if cron_match(schedule)(slot):
                schedule_job(pk, scope_id, slot)
        except Exception:
            log.exception("Could not schedule job %s", pk)
    active = ServiceJobRun.objects.filter(finished_at=None)
    for pk in list(active.values_list("pk", flat=True)):
        try:
            # run_controller owns the shared directory lock and one scheduler thread.
            run = active.select_related("actor", "application__scope").filter(pk=pk).first()
            if run:
                inspect_run(engine, run, timezone.now())
        except OrchestratorError:
            log.warning("Swarm unavailable for job run %s. Will check again.", pk)
        except Exception:
            log.exception("Could not reconcile job run %s", pk)


def collect(engine):
    try:
        sweep(engine)
    except Exception:
        log.exception("Job controller sweep failed")
    finally:
        close_old_connections()
