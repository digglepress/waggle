import json
import re
from dataclasses import dataclass

from django.core.serializers.json import DjangoJSONEncoder

from apps.core.orchestration import get_orchestrator
from apps.deployments.database_templates import managed_environment
from apps.deployments.services import owned_service, service_name
from orchestrator.errors import OrchestratorError

from .catalog import TEMPLATES


class Problem(Exception):
    """A safe message suitable for the dashboard."""


def require(condition, message="Check the selected resource and the supplied values."):
    if not condition:
        raise Problem(message)


def ident(value):
    require(
        isinstance(value, str) and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,62}", value),
        "Use letters, digits and underscores for names.",
    )
    return value


def number(value, maximum=1000000):
    require(str(value).isdigit() and 0 <= int(value) <= maximum, "Invalid numeric value.")
    return int(value)


def document(value, kind=dict):
    try:
        obj = json.loads(value) if isinstance(value, str) else value
    except ValueError as exc:
        raise Problem("Enter valid JSON.") from exc
    require(isinstance(obj, kind) and obj, "Enter a non-empty JSON value of the expected type.")
    return obj


def table(rows, **kwargs):
    # Keep binary and oversized results out of the JSON renderer.
    payload = json.dumps(rows, cls=DjangoJSONEncoder, default=str, allow_nan=False)
    require(len(payload) < 2_000_000, "Results too large. Narrow your selection.")
    return {"rows": json.loads(payload), **kwargs}


@dataclass
class Target:
    app: object
    host: str
    port: int
    env: dict

    @property
    def key(self):
        return self.app.engine


def target(app):
    try:
        service = owned_service(get_orchestrator(), app)
    except OrchestratorError as exc:
        raise Problem("Cannot reach this Swarm service.") from exc
    require(
        service and service.replicas_running == 1,
        "Wait for a running replica before opening the manager.",
    )
    job = (
        app.deployments.filter(state="submitted")
        .exclude(operation__in=["stop", "restart"])
        .order_by("-updated_at", "-pk")
        .first()
    )
    require(job, "Deploy this service before opening its manager.")
    return Target(app, service_name(app), TEMPLATES[app.engine].port, managed_environment(job.spec["environment"]))


SYSTEM = {
    "postgres",
    "template0",
    "template1",
    "information_schema",
    "performance_schema",
    "mysql",
    "sys",
    "pg_catalog",
}
