"""Session-authenticated endpoints used by the Waggle dashboard."""
from django.db import IntegrityError
from django.shortcuts import get_object_or_404
from django.urls import path, reverse
from rest_framework import serializers
from rest_framework.authentication import SessionAuthentication
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core import audit
from apps.core.orchestration import cluster_status
from apps.deployments import api
from apps.deployments.database_templates import DATABASE_TEMPLATES
from apps.deployments.forms import NameForm
from apps.deployments.models import Application, Deployment, Environment, Project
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
        return Response({
            "cluster_ready": cluster.ok,
            "projects": Project.objects.count(),
            "services": Application.objects.count(),
            "nodes_ready": len(cluster.ready_nodes),
            "nodes_total": len(cluster.nodes),
            "servers": list(Server.objects.values("id", "name", "status", "is_local").order_by("name")[:20]),
            "deployments": [
                {**api._deployment(job), "service": job.application.slug, "service_id": job.application_id}
                for job in Deployment.objects.select_related("application").defer("spec")[:8]
            ],
        })


class NameInput(serializers.Serializer):
    name = serializers.CharField(max_length=80)


class Projects(SessionView):
    def post(self, request, pk=None):
        if not request.user.is_staff:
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
        projects = Project.objects.prefetch_related("environments")
        if pk is not None:
            projects = [get_object_or_404(projects, pk=pk)]
        return Response([{
            "id": project.pk, "name": project.name, "slug": project.slug,
            "environments": [{"id": env.pk, "name": env.name} for env in project.environments.all()],
        } for project in projects])


class EnvironmentDetail(SessionView):
    def get(self, request, pk):
        scope = get_object_or_404(Environment.objects.select_related("project"), pk=pk)
        return Response({
            "id": scope.pk, "name": scope.name,
            "project": {"id": scope.project_id, "name": scope.project.name},
            "services": [
                api._service(app) for app in scope.services.select_related("scope__project")
                .prefetch_related("domains", "tags")
            ],
        })


class ServiceDetail(SessionView):
    def get(self, request, pk):
        app = get_object_or_404(Application.objects.select_related("scope__project"), pk=pk)
        detail = api._service(app)
        cluster = cluster_status(include_services=True)
        live = next((item for item in cluster.services
                     if item.name == service_name(app) and item.labels.get("waggle.app-id") == str(app.pk)), None)
        detail.update({
            "database_engine": app.database_engine,
            "scope_id": app.scope_id,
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
        if not request.user.is_staff:
            self.permission_denied(request)
        app = get_object_or_404(Application, pk=pk)
        serializer = ServiceActionInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        operation = serializer.validated_data["operation"]
        if operation == Deployment.Operation.NO_CACHE and not app.repository:
            raise serializers.ValidationError({"operation": "Build caching only applies to Git services."})
        return api._enqueue(request, app, operation)


class ResourceCatalog(SessionView):
    def get(self, request, pk):
        if not request.user.is_staff:
            self.permission_denied(request)
        scope = get_object_or_404(Environment.objects.select_related("project"), pk=pk)
        return Response({
            "name": scope.name, "project": scope.project.name,
            "engines": [{"key": key, "name": item.name, "description": item.description}
                        for key, item in DATABASE_TEMPLATES.items()],
        })


class DeploymentDetail(SessionView):
    def get(self, request, pk, job_id):
        if not request.user.is_staff:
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
            "nodes": [{"id": node.id, "hostname": node.hostname, "role": node.role,
                       "state": node.state, "availability": node.availability}
                      for node in cluster.nodes],
            "services": [{"name": service.name, "running": service.replicas_running,
                          "desired": service.replicas_desired}
                         for service in cluster.services],
        })


class Servers(SessionView):
    def get(self, request):
        return Response(list(Server.objects.values("id", "name", "status", "is_local").order_by("name")))


urlpatterns = [
    path("cluster/", Cluster.as_view()),
    path("servers/", Servers.as_view()),
    path("environments/<int:pk>/catalog/", ResourceCatalog.as_view()),
    path("services/<int:pk>/deployments/<int:job_id>/", DeploymentDetail.as_view()),
    path("overview/", Overview.as_view()),
    path("projects/", Projects.as_view()),
    path("projects/<int:pk>/", Projects.as_view()),
    path("environments/<int:pk>/", EnvironmentDetail.as_view()),
    path("services/<int:pk>/", ServiceDetail.as_view()),
    path("services/<int:pk>/actions/", ServiceAction.as_view()),
]
