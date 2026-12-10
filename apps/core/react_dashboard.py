"""Opt-in Django HTML shell for pages with a native React implementation."""
import json

from django.conf import settings
from django.contrib.messages import get_messages
from django.contrib.staticfiles import finders
from django.middleware.csrf import get_token
from django.shortcuts import get_object_or_404, render
from django.urls import reverse
from django.utils.cache import add_never_cache_headers

from apps.deployments import git_oauth, git_views
from apps.deployments.models import Application, Deployment, Environment, Project
from apps.servers.models import Server

PAGES = {
    "core:cluster": ("cluster", None),
    "servers:list": ("servers", None),
    "core:dashboard": ("dashboard", None),
    "deployments:index": ("projects", None),
    "deployments:project": ("project", Project),
    "deployments:environment": ("environment", Environment),
    "deployments:new_project": ("newProject", None),
    "deployments:new_environment": ("newEnvironment", Project),
    "deployments:choose_source": ("catalog", Environment),
    "deployments:job": ("deployment", Application),
    "deployments:detail": ("service", Application),
}

STAFF_PAGES = {
    "deployments:history": ("history", Application),
    "deployments:logs": ("logs", Application),
    "deployments:tasks": ("containers", Application),
    "deployments:variables": ("variables", Application),
    "deployments:volumes": ("volumes", Application),
    "deployments:health_checks": ("health", Application),
    "deployments:terminal": ("terminal", Application),
    "deployments:files": ("files", Application),
    "deployments:database_backups": ("backups", Application),
    "deployments:git_integrations": ("integrations", None),
    "deployments:connections": ("registries", None),
    "deployments:edit_connection": ("editRegistry", None),
    "deployments:new_connection": ("newRegistry", None),
    "deployments:git_setup": ("oauthSetup", None),
    "servers:detail": ("serverDetail", Server),
    "servers:add": ("onboarding", None),
}

PANEL_ROUTES = {
    "deployments:edit": "services/{pk}/edit/",
    "deployments:new": "environments/{env_id}/new/{kind}/",
    "deployments:configure_database": "environments/{env_id}/databases/{engine_id}/",
    "deployments:domains": "services/{pk}/domains/",
    "deployments:edit_domain": "services/{pk}/domains/{domain_id}/",
    "deployments:database_webhooks": "services/{pk}/webhooks/",
    "deployments:delete_service": "services/{pk}/delete/",
    "deployments:notifications": "notifications/",
    "servers:keys": "keys/",
    "servers:key_add": "keys/add/",
    "core:audit": "audit/",
    "core:team": "team/",
    "core:upgrade": "upgrade/",
}


class ReactDashboardMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        return self.get_response(request)

    def process_view(self, request, view, args, kwargs):
        if not settings.REACT_DASHBOARD or request.method not in {"GET", "HEAD"}:
            return None
        if not request.user.is_authenticated:
            return None
        route = request.resolver_match.view_name
        panel = PANEL_ROUTES.get(route)
        if panel:
            if route in {"core:team", "core:upgrade"} and not request.user.is_superuser:
                return None
            if route != "deployments:notifications" and not request.user.is_staff:
                return None
        page = PAGES.get(route) or STAFF_PAGES.get(route) or (("panel", None) if panel else None)
        if route in STAFF_PAGES and (not request.user.is_staff or not request.user.is_active):
            return None
        if route == "deployments:git_setup" and (
            not request.user.is_superuser or kwargs.get("provider") not in git_oauth.PROVIDERS
        ):
            return None
        if route == "deployments:new_connection" and kwargs.get("kind") != "registry":
            return None
        if route == "deployments:edit_connection":
            from apps.deployments.models import SourceConnection

            if not SourceConnection.objects.filter(pk=kwargs.get("pk"), kind=SourceConnection.Kind.REGISTRY).exists():
                return None
        if page is None:
            return None
        if page[0] in {"catalog", "deployment", "newProject", "newEnvironment"} and not request.user.is_staff:
            return None
        if page[0] == "projects" and request.GET.get("tag"):
            return None
        manifest_path = finders.find("waggle-ui/manifest.json")
        if manifest_path is None:
            return None
        with open(manifest_path, encoding="utf-8") as source:
            entry = json.load(source)["src/main.tsx"]
        screen, model = page
        pk = kwargs.get("pk") or kwargs.get("env_id") or kwargs.get("project_id")
        if model is not None:
            get_object_or_404(model.objects.only("pk"), pk=pk)
        job_id = kwargs.get("job_id")
        if job_id is not None:
            get_object_or_404(Deployment.objects.only("pk"), pk=job_id, application_id=pk)
        response = render(request, "react/dashboard.html", {
            # Vite's chunks import the original entry filename. Serving the
            # Django-hashed alias would evaluate the entry module twice.
            "entry": settings.STATIC_URL + "waggle-ui/" + entry["file"],
            "styles": [settings.STATIC_URL + "waggle-ui/" + path for path in entry.get("css", [])],
            "bootstrap": {
                "screen": screen, "id": pk, "jobId": job_id, "provider": kwargs.get("provider"),
                "panelPath": "panels/" + panel.format(**kwargs) if panel else None, "csrf": get_token(request),
                "username": request.user.get_username(), "staff": request.user.is_staff,
                "superuser": request.user.is_superuser, "version": settings.APP_VERSION,
                "messages": [{"text": str(message), "level": message.level_tag} for message in get_messages(request)],
                "login": reverse("login"), "logout": reverse("logout"),
            },
        })
        if screen == "integrations":
            git_views._allow_oauth_redirects(response, [item["id"] for item in git_oauth.provider_options() if item["enabled"]])
        elif screen == "oauthSetup":
            git_views._allow_oauth_redirects(response, [kwargs["provider"]])
        add_never_cache_headers(response)
        return response
