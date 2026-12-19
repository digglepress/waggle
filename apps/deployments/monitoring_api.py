"""The dashboard reads stored samples only. No Docker or SSH calls in a web request."""

from datetime import timedelta

from django.db import transaction
from django.shortcuts import get_object_or_404
from django.urls import path
from django.utils import timezone
from rest_framework.response import Response

from apps.core import audit
from apps.core.access import has_permission
from apps.core.locks import LockBusy, operation_lock

from .models import (
    ACTIVE_DEPLOYMENT_STATES,
    Application,
    ClusterEvent,
    ResourceSample,
    ServiceRuntime,
)
from .monitoring import MAX_AGE, RETENTION
from .resources.access import visible
from .scaling import ScalingInput, admit_target, desired_count, eligibility
from .scheduling import PolicyError
from .ui_api import SessionView, recent_events


def _total(replicas, key):
    if replicas and all(key in row for row in replicas):
        return round(sum(row[key] for row in replicas), 3)
    return None


def _point(sample):
    data = sample.data
    rows = data["replicas"].values()
    return {
        "at": sample.collected_at,
        "running": len(rows),
        "desired": data["desired"],
        **{key: _total(rows, key) for key in ("cpu", "memory", "rx_rate", "tx_rate")},
        **{key: data.get(key) for key in ("requests", "latency", "errors")},
    }


def _stale(sample):
    return not sample or (timezone.now() - sample.collected_at).total_seconds() > MAX_AGE


def _cluster_point(sample):
    nodes = list(sample.data["nodes"].values())
    ready = [n for n in nodes if n["state"] == "ready"]
    cpus = _total(ready, "cpu_total")
    return {
        "at": sample.collected_at,
        "cpu": round(sum(n["cpu"] * n["cpu_total"] for n in ready) / cpus, 1)
        if cpus and all("cpu" in n for n in ready)
        else None,
        "memory": _total(ready, "memory"),
        "disk": _total(ready, "disk"),
        **{
            key: sum(n.get(key, 0) for n in ready) if any(key in n for n in ready) else None
            for key in ("rx_rate", "tx_rate")
        },
    }


class Monitoring(SessionView):
    def get(self, request, pk=None):
        user = request.user
        if not has_permission(user, "services.view" if pk else "servers.view"):
            self.permission_denied(request)
        app = get_object_or_404(visible(user, Application.objects.all()), pk=pk) if pk else None
        duration = request.query_params.get("window", "60")
        if duration not in {"15", "60", "360"}:
            return Response({"detail": "Select 15, 60 or 360 minutes."}, status=400)
        since = timezone.now() - min(RETENTION, timedelta(minutes=int(duration)))
        samples = list(
            ResourceSample.objects.filter(application=app, collected_at__gte=since).order_by(
                "-collected_at"
            )[:750]
        )
        latest = samples[0] if samples else None
        data = latest.data if latest else {}
        response = {
            "stale": _stale(latest),
            "events": recent_events(user, app),
            "history": [(_point if app else _cluster_point)(s) for s in reversed(samples)],
        }
        if app:
            response.update(
                name=app.slug,
                replicas=sorted(
                    [
                        {
                            "task": task[:12],
                            **{k: v for k, v in row.items() if k not in ("rx", "tx")},
                        }
                        for task, row in data.get("replicas", {}).items()
                    ],
                    key=lambda r: r["slot"],
                ),
            )
        else:
            changes = ClusterEvent.objects.filter(code="replica.started", created_at__gte=since)
            if not has_permission(user, "services.view"):
                changes = changes.none()
            else:
                changes = changes.filter(application__in=visible(user, Application.objects.all()))
            response.update(
                nodes=[
                    {k: v for k, v in row.items() if k != "ticks"}
                    for row in data.get("nodes", {}).values()
                ],
                replacements=changes.count(),
            )
        return Response(response)


class Scaling(SessionView):
    def application(self, request, pk):
        if not has_permission(request.user, "services.view"):
            self.permission_denied(request)
        return get_object_or_404(visible(request.user, Application.objects.all()), pk=pk)

    def get(self, request, pk):
        app = self.application(request, pk)
        runtime = ServiceRuntime.objects.select_related("applied").filter(application=app).first()
        runtime = runtime or ServiceRuntime(application=app)
        job = runtime.applied
        spec = job.spec if job else {}
        blocked = eligibility(app, job, {})
        if runtime.stopped:
            blocked = "Deploy the stopped service to resume scaling."
        elif runtime.policy != ServiceRuntime.Policy.AUTO:
            blocked = "Set recovery to Automatic on the service overview to apply replica changes."
        latest = app.samples.order_by("-collected_at").first()
        return Response(
            {
                "name": app.slug,
                "can_manage": has_permission(request.user, "services.scale"),
                "blocked": blocked,
                "policy": runtime.scaling,
                "revision": runtime.scaling_revision,
                "replicas": desired_count(runtime) or app.replicas,
                "status": runtime.scaling_status,
                "cpu_limit": spec.get("cpu_millicores"),
                "memory_limit": spec.get("memory_mb"),
                "current": _point(latest) if latest and not _stale(latest) else None,
                "events": list(
                    app.events.filter(code__startswith="scaling.").values(
                        "id",
                        "created_at",
                        "code",
                        "level",
                        "message",
                        "application_id",
                        "application__slug",
                    )[:20]
                ),
            }
        )

    def post(self, request, pk):
        app = self.application(request, pk)
        if not has_permission(request.user, "services.scale"):
            self.permission_denied(request)
        serializer = ScalingInput(data=request.data)
        if not serializer.is_valid():
            field = next(iter(serializer.errors))
            return Response({"detail": str(serializer.errors[field][0])}, status=400)
        values = dict(serializer.validated_data)
        revision = values.pop("revision")
        manual = values.pop("replicas", None)
        policy = values if values["automatic"] else {}
        try:
            with operation_lock(f"runtime-{pk}"), transaction.atomic():
                runtime = ServiceRuntime.objects.filter(application=app).first()
                if not runtime or runtime.stopped or runtime.policy != ServiceRuntime.Policy.AUTO:
                    return Response(
                        {"detail": "Scaling requires a running service and automatic recovery."},
                        status=409,
                    )
                if (
                    revision != runtime.scaling_revision
                    or app.deployments.filter(state__in=ACTIVE_DEPLOYMENT_STATES).exists()
                ):
                    return Response(
                        {"detail": "The service changed. Refresh and review the current settings."},
                        status=409,
                    )
                if reason := eligibility(app, runtime.applied, policy):
                    return Response({"detail": reason}, status=400)
                current = desired_count(runtime)
                target = current if policy else manual
                admit_target(runtime, policy.get("minimum", target))
                runtime.scaling = policy
                runtime.scaling_revision += 1
                runtime.previous_replicas = max(runtime.previous_replicas or 0, current)
                runtime.attempts, runtime.retry_at = 0, None
                runtime.target_replicas = target
                runtime.scaled_at = timezone.now()
                runtime.scaling_status = "Waiting for the next readings." if policy else ""
                runtime.save(
                    update_fields=[
                        "scaling",
                        "scaling_revision",
                        "target_replicas",
                        "previous_replicas",
                        "attempts",
                        "retry_at",
                        "scaled_at",
                        "scaling_status",
                    ]
                )
                message = (
                    f"Automatic scaling enabled for {policy['minimum']}–{policy['maximum']} replicas."
                    if policy
                    else f"Manual replica count set to {target}."
                )
                ClusterEvent.objects.create(application=app, code="scaling.policy", message=message)
                audit.record(
                    request,
                    "service.scaling",
                    target=app,
                    detail={"policy": policy, "target": target},
                )
        except LockBusy:
            return Response(
                {"detail": "BumbleCD is checking this service. Try again shortly."}, status=409
            )
        except PolicyError as exc:
            return Response({"detail": str(exc)}, status=400)
        return Response({"message": message})


urlpatterns = [
    path("monitoring/", Monitoring.as_view()),
    path("services/<int:pk>/monitoring/", Monitoring.as_view()),
    path("services/<int:pk>/scaling/", Scaling.as_view()),
]
