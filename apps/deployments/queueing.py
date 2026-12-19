"""Create and enqueue deployments from the web UI and the API."""

from __future__ import annotations

import logging

from django.db import IntegrityError, transaction

from apps.deployments.git_oauth import resolve_branch
from apps.deployments.models import Deployment
from apps.deployments.scheduling import PolicyError, check_revision, lock_scope, network_name
from apps.deployments.services import snapshot
from apps.deployments.tasks import deploy_application

logger = logging.getLogger("bumblecd.deployments")


class DeploymentConflict(RuntimeError):
    """The service already has queued or running deployment."""


class DeploymentQueueError(RuntimeError):
    """The job was created but the worker could not be reached."""


def queue_deployment(app, operation, *, target=None) -> Deployment:
    job = create_deployment(app, operation, target=target)
    enqueue_deployment(job)
    return job


def create_deployment(app, operation, *, target=None, resolved_revision=None) -> Deployment:
    # Historical builds inherit the destination network, never a retired shared network.
    revision = None
    if not target and operation in {Deployment.Operation.DEPLOY, Deployment.Operation.NO_CACHE} and app.git_branch:
        revision = resolved_revision or resolve_branch(app.connection, app.repository, app.git_branch)
    try:
        with transaction.atomic():
            scope = lock_scope(app.scope_id)
            app.scope = scope
            spec = {**target.spec, "network": network_name(scope)} if target else snapshot(app)
            if revision:
                spec["revision"] = revision
            if operation != Deployment.Operation.STOP and app.storage.exclude(
                state__in=["available", "failed", "measure", "restore"]
            ).exists():
                raise DeploymentConflict("Wait for the volume operation to finish.")
            if app.rollouts.filter(finished=False).exists():
                raise DeploymentConflict("Finish or abort the staged deployment first.")
            if operation == Deployment.Operation.DELETE:
                if app.job_runs.filter(finished_at=None).exists():
                    raise DeploymentConflict("Wait for active jobs to finish or cancel them first.")
            if operation in (Deployment.Operation.DEPLOY, Deployment.Operation.NO_CACHE, Deployment.Operation.ROLLBACK):
                check_revision(app, spec)
            return Deployment.objects.create(
                application=app,
                operation=operation,
                spec=spec,
                rollback_target=target,
                image=target.image if target else "",
            )
    except PolicyError as exc:
        raise DeploymentConflict(str(exc)) from exc
    except IntegrityError as exc:
        raise DeploymentConflict from exc


def enqueue_deployment(job):
    try:
        deploy_application(job.pk)
    except Exception as exc:  # noqa: BLE001 - surface a clean API/UI error
        logger.exception("Could not enqueue deployment %s", job.pk)
        Deployment.objects.filter(pk=job.pk, state=Deployment.State.QUEUED).update(
            state=Deployment.State.FAILED,
            error="Could not queue deployment. Check the worker logs.",
        )
        raise DeploymentQueueError from exc
