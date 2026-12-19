import logging

from django.db import close_old_connections, transaction
from django.db.models import F
from django.utils import timezone

from apps.core import notify
from apps.core.locks import LockBusy, operation_lock
from apps.core.logs import deployment_log_path
from apps.deployments import readiness, shared
from apps.deployments.build_logs import deployment_line
from apps.deployments.models import ClusterEvent, Deployment, ServiceRuntime
from apps.deployments.service_deletion import delete_service
from apps.deployments.services import DeploymentError, change_service_state, deploy, rollback
from config.huey import huey
from orchestrator.errors import OrchestratorError

logger = logging.getLogger("bumblecd.deployments")


@huey.task()
def deploy_application(pk):
    close_old_connections()
    try:
        _run(pk)
    finally:
        close_old_connections()


def _run(pk):
    app_id = Deployment.objects.filter(pk=pk).values_list("application_id", flat=True).first()
    if app_id is None:
        return
    try:
        with operation_lock(f"runtime-{app_id}"):
            _execute(pk)
    except LockBusy:
        # A short controller sweep or another worker owns this service.
        if Deployment.objects.filter(pk=pk, state=Deployment.State.QUEUED).exists():
            deploy_application.schedule((pk,), delay=3)


def _execute(pk):
    state = Deployment.State
    if not Deployment.objects.filter(pk=pk, state=state.QUEUED).update(state=state.RUNNING, updated_at=timezone.now()):
        return
    job = Deployment.objects.select_related("application").get(pk=pk)
    path = deployment_log_path(pk)
    runtime, _ = ServiceRuntime.objects.get_or_create(application=job.application)
    applied = runtime.applied
    ClusterEvent.objects.create(application=job.application, code="deployment.started",
                                message=f"{job.get_operation_display()} #{pk} started.")

    def write_line(message):
        try:
            deployment_line(path, shared.redact(message, job.spec))
        except OSError:
            logger.warning("Could not write deployment log %s", pk)

    def mark_converging():
        job.state = state.CONVERGING
        Deployment.objects.filter(pk=pk).update(state=state.CONVERGING, updated_at=timezone.now())
        if job.operation == Deployment.Operation.STOP:
            mark_removed()
            write_line("Waiting for the running tasks to stop.")
        else:
            write_line("Waiting for the new tasks to become healthy.")

    def log_progress(progress):
        write_line(progress.message)

    def mark_removed():
        # Only suppress recovery once deletion preflight has succeeded.
        runtime.stopped = True
        runtime.save(update_fields=["stopped"])
        readiness.publish(job.application_id, {}, [], {})

    try:
        deployment_line(path, f"Starting {job.get_operation_display().lower()} for {job.application.slug}.")
        if job.operation == Deployment.Operation.DELETE:
            delete_service(job, log=write_line, on_removed=mark_removed)
            return
        if job.operation in {Deployment.Operation.STOP, Deployment.Operation.RESTART}:
            change_service_state(job.application, job.operation, on_converge=mark_converging,
                                 on_progress=log_progress)
            job.state = state.SUBMITTED
        elif job.operation == Deployment.Operation.ROLLBACK and not job.image:
            applied = rollback(job.application, on_progress=log_progress)
            job.state = state.SUBMITTED
        else:
            job.image = deploy(
                job, resolved_image=job.image or None,
                on_converge=mark_converging, on_progress=log_progress,
            )
            applied = job
            job.state = state.SUBMITTED
    except (DeploymentError, OrchestratorError, shared.PolicyError) as exc:
        job.state, job.error = state.FAILED, shared.redact(str(exc), job.spec)[:2000]
    except Exception:
        logger.exception("Deployment %s failed unexpectedly", pk)
        job.state, job.error = state.FAILED, "Unexpected failure. Check the worker logs."
    try:
        if job.state == state.SUBMITTED:
            message = (
                "Service stopped." if job.operation == Deployment.Operation.STOP
                else "Deployment converged and is running."
            )
            deployment_line(path, message)
        else:
            deployment_line(path, job.error or "Deployment failed.")
    except OSError:
        logger.warning("Could not write deployment log %s", pk)
    with transaction.atomic():
        job.save(update_fields=["state", "image", "error", "updated_at"])
        success = job.state == state.SUBMITTED
        if success:
            stopped = job.operation == Deployment.Operation.STOP
            ServiceRuntime.objects.filter(pk=runtime.pk).update(
                applied=applied, stopped=stopped, state="stopped" if stopped else "pending",
                message="", attempts=0, retry_at=None, checked_at=None,
                **({
                    "target_replicas": None, "previous_replicas": None, "scaling_status": "", "scaled_at": timezone.now(),
                    "scaling_revision": F("scaling_revision") + 1,
                } if stopped or applied != runtime.applied else {}),
                **({"replicas": {}} if stopped or not applied or not applied.spec.get("probes") else {}),
            )
        ClusterEvent.objects.create(
            application=job.application, code="deployment.completed" if success else "deployment.failed",
            level="info" if success else "error",
            message=f"{job.get_operation_display()} #{pk} {'completed' if success else 'failed'}.",
        )
    try:
        if not success:
            readiness.retain_applied(job.application_id, runtime.applied_id)
        elif stopped or not applied or not readiness.gated(applied.spec):
            readiness.publish(job.application_id, {}, [], {})
    finally:
        notify.deployment_finished(job)
