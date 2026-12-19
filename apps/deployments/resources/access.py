"""Scope session access to managed instances, including legacy service URLs."""

import re

from django.db.models import Q
from django.http import JsonResponse

from apps.core.access import has_permission, is_owner
from apps.deployments.models import Application

SESSION_PATH = re.compile(r"^/(?:api/ui/v1/(?:panels/)?services|apps)/(\d+)/(.*)$")


def assigned(user, app):
    return is_owner(user) or app.assigned_members.filter(pk=user.pk).exists()


def storage_for(user):
    from apps.deployments.models import BackupStorageConnection

    items = BackupStorageConnection.objects.all()
    if is_owner(user):
        return items
    return items.filter(Q(storage_service__isnull=True) | Q(storage_service__assigned_members=user))


def visible(user, queryset):
    if is_owner(user):
        return queryset
    ordinary = Q(database_engine="", template_key="")
    if not has_permission(user, "services.view"):
        return queryset.filter(ordinary)
    return queryset.filter(ordinary | Q(pk__in=user.managed_resources.values("pk")))


def visible_swarm_services(user, services):
    if is_owner(user):
        return services
    allowed = set(visible(user, Application.objects.all()).values_list("pk", flat=True))
    return [
        item
        for item in services
        if not (pk := item.labels.get("bumblecd.app-id")) or (pk.isdigit() and int(pk) in allowed)
    ]


def available(user, queryset):
    return queryset if is_owner(user) else queryset.filter(assigned_members=user)


class ResourceAccess:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        match = SESSION_PATH.match(request.path_info)
        if match and request.user.is_authenticated and not is_owner(request.user):
            pk, tail = match.groups()
            app = Application.objects.filter(pk=pk).only("database_engine", "template_key").first()
            if app and app.engine and tail != "webhooks/deploy/":
                user = request.user
                path = tail.split("/")[0]
                permissions = {
                    "terminal": "services.use_terminal",
                    "files": "services.browse_files",
                    "backups": "backups.view",
                    "variables": "resources.credentials",
                    "webhooks": "databases.change",
                    "edit": "services.change_configuration",
                    "delete": "services.delete",
                    "deploy": "services.add_deployment",
                    "rollback": "services.redeploy",
                    "logs": "services.view",
                    "history": "services.view",
                }
                code = permissions.get(path, "services.view")
                allowed = (
                    assigned(user, app)
                    and has_permission(user, "services.view")
                    and has_permission(user, code)
                )
                if path in {
                    "files",
                    "terminal",
                    "edit",
                    "volumes",
                    "health",
                    "health-checks",
                    "containers",
                }:
                    allowed &= has_permission(user, "resources.credentials")
                if path == "backups" and tail.endswith("/download/"):
                    allowed &= has_permission(user, "backups.download")
                if request.path_info.startswith("/apps/") and request.method == "POST":
                    # Mutations for members go through the permission-checked DRF endpoints.
                    allowed = False
                if not allowed:
                    return JsonResponse(
                        {"error": "This operation requires access to the selected resource."},
                        status=403,
                    )
        return self.get_response(request)
