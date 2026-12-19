"""Session-authenticated endpoints used by the BumbleCD dashboard."""
from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.shortcuts import get_object_or_404
from django.urls import path, reverse
from rest_framework import serializers
from rest_framework.authentication import SessionAuthentication
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core import audit
from apps.core.access import has_permission
from apps.core.orchestration import cluster_status
from apps.deployments import api
from apps.deployments.database_templates import DATABASE_TEMPLATES
from apps.deployments.domains import service_hostnames, service_tls_enabled
from apps.deployments.forms import NameForm
from apps.deployments.models import (
    ACTIVE_DEPLOYMENT_STATES,
    Application,
    ClusterEvent,
    Deployment,
    Environment,
    Project,
    ServiceRuntime,
)
from apps.deployments.resources.access import visible, visible_swarm_services
from apps.deployments.scheduling import (
    QUOTAS,
    PolicyError,
    check_quota,
    discovery_alias,
    lock_scope,
    network_name,
    usage,
)
from apps.deployments.services import service_name
from apps.servers.models import Server


class SessionView(APIView):
    authentication_classes = [SessionAuthentication]
    permission_classes = [IsAuthenticated]
    renderer_classes = api.JSON_RENDERERS

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store"
        return response


class Overview(SessionView):
    def get(self, request):
        cluster = cluster_status(include_services=True)
        recent_projects = Project.objects.annotate(environment_count=Count("environments")).order_by(
            "-updated_at", "-id",
        )[:6]
        services = visible(request.user, Application.objects.all())
        recent_services = services.select_related("scope__project").order_by(
            "-updated_at", "-id",
        )[:6]
        recent_databases = services.filter(database_engine__gt="").select_related(
            "scope__project",
        ).order_by("-updated_at", "-id")[:6]
        return Response({
            "cluster_ready": cluster.ok,
            "projects": Project.objects.count(),
            "services": services.count(),
            "active_services": sum(item.replicas_running > 0 for item in visible_swarm_services(request.user, cluster.services)),
            "nodes_ready": len(cluster.ready_nodes),
            "nodes_total": len(cluster.nodes),
            "servers": list(Server.objects.values("id", "name", "status", "is_local").order_by("name")[:20]),
            "deployments": [
                {**api._deployment(job), "service": job.application.slug, "service_id": job.application_id}
                for job in Deployment.objects.filter(application__in=services).select_related("application").defer("spec")[:8]
            ],
            "recent_projects": [{
                "id": project.pk,
                "name": project.name,
                "slug": project.slug,
                "environment_count": project.environment_count,
                "updated_at": project.updated_at.isoformat(),
            } for project in recent_projects],
            "recent_services": [{
                "id": service.pk,
                "slug": service.slug,
                "project": service.scope.project.name,
                "environment": service.scope.name,
                "image": service.image,
                "database": bool(service.database_engine),
                "updated_at": service.updated_at.isoformat(),
            } for service in recent_services],
            "recent_databases": [{
                "id": database.pk,
                "slug": database.slug,
                "project": database.scope.project.name,
                "environment": database.scope.name,
                "engine": database.database_engine,
                "updated_at": database.updated_at.isoformat(),
            } for database in recent_databases],
        })


class NameInput(serializers.Serializer):
    name = serializers.CharField(max_length=80)


class Projects(SessionView):
    def post(self, request, pk=None):
        required = "environments.create" if pk is not None else "projects.create"
        if not has_permission(request.user, required):
            self.permission_denied(request)
        parent = get_object_or_404(Project, pk=pk) if pk is not None else None
        serializer = NameInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        form = NameForm(serializer.validated_data, project=parent)
        if not form.is_valid():
            return Response({"errors": form.errors.get_json_data()}, status=400)
        try:
            item = form.save()
        except IntegrityError:
            return Response({"errors": {"name": [{"message": "A name with this URL slug already exists."}]}}, status=409)
        audit.record(request, "environment.create" if parent else "project.create", target=item)
        return Response({"url": reverse("deployments:environment" if parent else "deployments:project",
                                        kwargs={"pk": item.pk})}, status=201)

    def get(self, request, pk=None):
        if not has_permission(request.user, "projects.view"):
            self.permission_denied(request)
        projects = Project.objects.prefetch_related("environments")
        if pk is not None:
            projects = [get_object_or_404(projects, pk=pk)]
        elif tag := request.query_params.get("tag", "").strip().lower()[:36]:
            projects = projects.filter(environments__services__tags__name=tag).distinct()
        return Response([{
            "id": project.pk, "name": project.name, "slug": project.slug,
            "environments": [{"id": env.pk, "name": env.name} for env in project.environments.all()],
        } for project in projects])


def policy_summary(scope, user):
    can_manage = has_permission(user, "environments.policy")
    result = {"private": scope.private_network, "network": network_name(scope), "can_manage": can_manage}
    if can_manage:
        result.update(version=scope.updated_at.isoformat(), usage=usage(scope),
                      limits={key: getattr(scope, "max_" + key) for key in QUOTAS})
    return result


class EnvironmentPolicy(SessionView):
    @transaction.atomic
    def post(self, request, pk):
        if not all(has_permission(request.user, code) for code in ("projects.view", "environments.policy")):
            self.permission_denied(request)
        try:
            scope = lock_scope(pk)
        except Environment.DoesNotExist:
            return Response({"error": "Environment not found."}, status=404)
        data = request.data
        if not isinstance(data, dict) or data.get("version") != scope.updated_at.isoformat():
            return Response({"error": "Environment changed. Reload before saving."}, status=409)
        private, limits = data.get("private"), data.get("limits")
        if type(private) is not bool or not isinstance(limits, dict) or set(limits) != set(QUOTAS):
            return Response({"error": "Include the network mode and all four quotas."}, status=400)
        if private != scope.private_network:
            if data.get("confirm_network") is not True:
                return Response({"error": "Confirm the network change before saving."}, status=400)
            if (scope.services.filter(job_runs__isnull=False, job_runs__finished_at=None).exists()
                    or scope.services.filter(deployments__state__in=ACTIVE_DEPLOYMENT_STATES).exists()
                    or scope.services.filter(deployments__state="submitted").exclude(runtime__stopped=True).exists()):
                return Response({"error": "Stop all deployed services in this environment before switching networks."}, status=409)
            scope.private_network = private
        for key, value in limits.items():
            if value is not None and (type(value) is not int or not 0 <= value <= 2147483647):
                return Response({"error": "Use whole numbers from 0 to 2147483647 or leave quotas blank."}, status=400)
            setattr(scope, "max_" + key, value)
        try:
            check_quota(scope)
        except PolicyError as exc:
            return Response({"error": str(exc)}, status=400)
        scope.save()
        audit.record(request, "environment.policy", target=scope, detail={"private": private, "limits": limits})
        return Response(policy_summary(scope, request.user))


class EnvironmentDetail(SessionView):
    def get(self, request, pk):
        if not has_permission(request.user, "projects.view"):
            self.permission_denied(request)
        scope = get_object_or_404(Environment.objects.select_related("project"), pk=pk)
        cluster = cluster_status(include_services=True)
        live_by_app = {
            (item.name, item.labels.get("bumblecd.app-id")): item
            for item in cluster.services
        }
        services = []
        for app in visible(request.user, scope.services.all()).select_related("scope__project").prefetch_related("domains", "tags"):
            item = api._service(app)
            live = live_by_app.get((service_name(app), str(app.pk)))
            db_template = DATABASE_TEMPLATES.get(app.database_engine)
            item.update({
                "database_engine": app.database_engine,
                "database_label": db_template.name if db_template else app.database_engine,
                "database_host": service_name(app) if app.database_engine else "",
                "discovery": discovery_alias(app.slug) if scope.private_network else service_name(app),
                "git_branch": app.git_branch,
                "live": {"running": live.replicas_running, "desired": live.replicas_desired} if live else None,
            })
            services.append(item)
        siblings = [
            {"id": env.pk, "name": env.name, "slug": env.slug}
            for env in scope.project.environments.all()
        ]
        return Response({
            "id": scope.pk,
            "name": scope.name,
            "slug": scope.slug,
            "project": {"id": scope.project_id, "name": scope.project.name, "slug": scope.project.slug},
            "siblings": siblings,
            "policy": policy_summary(scope, request.user),
            "cluster_ready": cluster.ok,
            "services": services,
        })


def recent_events(user, app=None):
    events = ClusterEvent.objects.all()
    if app:
        events = events.filter(application=app)
    else:
        allowed = Q(pk__in=[])
        if has_permission(user, "servers.view"):
            allowed |= Q(application__isnull=True)
        if has_permission(user, "services.view"):
            allowed |= Q(application__in=visible(user, Application.objects.all()))
        events = events.filter(allowed)
    return list(events.values("id", "created_at", "level", "code", "message", "application_id",
                              "application__slug")[:25 if app else 50])


def runtime_data(app, user):
    runtime = ServiceRuntime.objects.filter(application=app).first() or ServiceRuntime(application=app)
    return {
        "policy": runtime.policy, "state": runtime.state, "message": runtime.message,
        "checked_at": runtime.checked_at, "applied_id": runtime.applied_id,
        "can_manage": has_permission(user, "services.reconcile"),
        "replicas": [
            {"task": task[:12], "checks": {kind: check["state"] for kind, check in checks.items()}}
            for task, checks in runtime.replicas.items() if checks
        ],
    }


class RecoveryPolicy(SessionView):
    def post(self, request, pk):
        if not all(has_permission(request.user, code) for code in ("services.view", "services.reconcile")):
            self.permission_denied(request)
        app = get_object_or_404(visible(request.user, Application.objects.all()), pk=pk)
        policy = request.data.get("policy") if isinstance(request.data, dict) else None
        if policy not in ServiceRuntime.Policy.values:
            raise serializers.ValidationError({"policy": "Choose a recovery policy."})
        runtime, _ = ServiceRuntime.objects.update_or_create(
            application=app,
            defaults={"policy": policy, "attempts": 0, "retry_at": None, "checked_at": None,
                      "message": "", "state": "paused" if policy == ServiceRuntime.Policy.PAUSED else "pending"},
        )
        ClusterEvent.objects.create(application=app, code="recovery.policy",
                                    message=f"Recovery policy set to {runtime.get_policy_display()}.")
        audit.record(request, "service.reconciliation", target=app, detail={"policy": policy})
        return Response({"message": "Recovery policy saved."})


class ServiceDetail(SessionView):
    def get(self, request, pk):
        if not has_permission(request.user, "services.view"):
            self.permission_denied(request)
        app = get_object_or_404(Application.objects.select_related("scope__project"), pk=pk)
        detail = api._service(app)
        cluster = cluster_status(include_services=True)
        live = next((item for item in cluster.services
                     if item.name == service_name(app) and item.labels.get("bumblecd.app-id") == str(app.pk)), None)
        detail.update({
            "domains": sorted(service_hostnames(live.labels)) if live else [],
            "route_tls": bool(live and (settings.CADDY_EDGE or service_tls_enabled(live.labels))),
            "database_engine": app.database_engine,
            "scope_id": app.scope_id,
            "runtime": runtime_data(app, request.user),
            "events": recent_events(request.user, app),
            "database_host": service_name(app) if app.database_engine else "",
            "live": {"running": live.replicas_running, "desired": live.replicas_desired} if live else None,
            "cluster_ready": cluster.ok,
        })
        return Response(detail)


class ServiceActionInput(serializers.Serializer):
    operation = serializers.ChoiceField(choices=[
        Deployment.Operation.DEPLOY, Deployment.Operation.STOP,
        Deployment.Operation.RESTART, Deployment.Operation.NO_CACHE,
    ])


class ServiceAction(SessionView):
    def post(self, request, pk):
        serializer = ServiceActionInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        operation = serializer.validated_data["operation"]
        required = {
            Deployment.Operation.DEPLOY: "services.add_deployment",
            Deployment.Operation.STOP: "services.stop_deployment",
            Deployment.Operation.RESTART: "services.restart_deployment",
            Deployment.Operation.NO_CACHE: "services.redeploy_without_cache",
        }.get(operation, "services.redeploy")
        if not has_permission(request.user, required):
            self.permission_denied(request)
        app = get_object_or_404(Application, pk=pk)
        if operation == Deployment.Operation.NO_CACHE and not app.repository:
            raise serializers.ValidationError({"operation": "Build caching only applies to Git services."})
        return api._enqueue(request, app, operation)


class ResourceCatalog(SessionView):
    def get(self, request, pk):
        from .resources.install import catalog
        if not any(has_permission(request.user,code) for code in ("databases.create","resources.install","services.change_configuration")):
            self.permission_denied(request)
        return Response(catalog(get_object_or_404(Environment.objects.select_related("project"),pk=pk),request.user))


class DeploymentDetail(SessionView):
    def get(self, request, pk, job_id):
        if not has_permission(request.user, "services.view"):
            self.permission_denied(request)
        job = get_object_or_404(Deployment.objects.select_related("application").defer("spec"),
                                pk=job_id, application_id=pk)
        return Response({
            **api._deployment(job),
            "service": job.application.slug,
            "operation_label": job.get_operation_display(),
        })


class Cluster(SessionView):
    def get(self, request):
        cluster = cluster_status(include_services=True)
        return Response({
            "ready": cluster.ok,
            "events": recent_events(request.user),
            "nodes": [{"id": node.id, "hostname": node.hostname, "role": node.role,
                       "state": node.state, "availability": node.availability}
                      for node in cluster.nodes],
            "services": [{"name": service.name, "running": service.replicas_running,
                          "desired": service.replicas_desired}
                         for service in visible_swarm_services(request.user, cluster.services)],
        })


class Servers(SessionView):
    def get(self, request):
        return Response(list(Server.objects.values("id", "name", "status", "is_local").order_by("name")))


urlpatterns = [
    path("cluster/", Cluster.as_view()),
    path("servers/", Servers.as_view()),
    path("environments/<int:pk>/policy/", EnvironmentPolicy.as_view()),
    path("environments/<int:pk>/catalog/", ResourceCatalog.as_view()),
    path("services/<int:pk>/deployments/<int:job_id>/", DeploymentDetail.as_view()),
    path("overview/", Overview.as_view()),
    path("projects/", Projects.as_view()),
    path("projects/<int:pk>/", Projects.as_view()),
    path("environments/<int:pk>/", EnvironmentDetail.as_view()),
    path("services/<int:pk>/", ServiceDetail.as_view()),
    path("services/<int:pk>/reconciliation/", RecoveryPolicy.as_view()),
    path("services/<int:pk>/actions/", ServiceAction.as_view()),
]
