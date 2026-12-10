"""Create and enqueue deployments from the web UI and the API."""

from __future__ import annotations

import logging

from django.db import IntegrityError, transaction

from apps.deployments.git_oauth import resolve_branch
from apps.deployments.models import Deployment
from apps.deployments.services import snapshot
from apps.deployments.tasks import deploy_application

logger = logging.getLogger("waggle.deployments")


class DeploymentConflict(RuntimeError):
    """The service already has queued or running deployment."""


class DeploymentQueueError(RuntimeError):
    """The job was created but the worker could not be reached."""


def queue_deployment(app, operation, *, target=None) -> Deployment:
    job = create_deployment(app, operation, target=target)
    enqueue_deployment(job)
    return job


def create_deployment(app, operation, *, target=None) -> Deployment:
    spec = target.spec if target else snapshot(app)
    if not target and operation in {Deployment.Operation.DEPLOY, Deployment.Operation.NO_CACHE} and app.git_branch:
        spec["revision"] = resolve_branch(app.connection, app.repository, app.git_branch)
    try:
        with transaction.atomic():
            return Deployment.objects.create(
                application=app,
                operation=operation,
                spec=spec,
                rollback_target=target,
                image=target.image if target else "",
            )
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
