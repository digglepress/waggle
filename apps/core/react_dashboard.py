"""Django HTML shell for pages with a native React implementation."""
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

SERVICE_TABS = [
    ("overview", "Overview", ""),
    ("deployments", "Deployments", "history/"),
    ("logs", "Logs", "logs/"),
    ("configuration", "Configuration", "edit/"),
    ("variables", "Environment variables", "variables/"),
    ("volumes", "Volumes", "volumes/"),
    ("health", "Health checks", "health-checks/"),
    ("domains", "Domains", "domains/"),
    ("backups", "Backups", "backups/"),
    ("webhooks", "Webhooks", "webhooks/"),
    ("terminal", "Terminal", "terminal/"),
    ("files", "Files", "files/"),
    ("containers", "Containers", "containers/"),
]

SERVICE_ROUTE_TAB = {
    "deployments:detail": "overview",
    "deployments:job": "deployments",
    "deployments:history": "deployments",
    "deployments:logs": "logs",
    "deployments:tasks": "containers",
    "deployments:variables": "variables",
    "deployments:volumes": "volumes",
    "deployments:health_checks": "health",
    "deployments:terminal": "terminal",
    "deployments:files": "files",
    "deployments:database_backups": "backups",
    "deployments:database_webhooks": "webhooks",
    "deployments:edit": "configuration",
    "deployments:domains": "domains",
    "deployments:edit_domain": "domains",
    "deployments:delete_service": "configuration",
}


def _crumb(label, href=None):
    return {"label": label, "href": href}


def _project_crumbs(project):
    return [
        _crumb("Projects", reverse("deployments:index")),
        _crumb(project.name, reverse("deployments:project", kwargs={"pk": project.pk})),
    ]


def _environment_crumbs(environment):
    return [
        *_project_crumbs(environment.project),
        _crumb(environment.name, reverse("deployments:environment", kwargs={"pk": environment.pk})),
    ]


def _service_crumbs(application):
    return [
        *_environment_crumbs(application.scope),
        _crumb(application.slug, reverse("deployments:detail", kwargs={"pk": application.pk})),
    ]


def _service_tabs(application, active, staff):
    if not staff:
        return []
    database = bool(application.database_engine)
    tabs = []
    for key, label, suffix in SERVICE_TABS:
        if key in {"backups", "webhooks"} and not database:
            continue
        if key == "domains" and database:
            continue
        if key in {"terminal", "files", "containers"} and not staff:
            continue
        tabs.append({
            "label": label,
            "href": reverse("deployments:detail", kwargs={"pk": application.pk}) + suffix,
            "current": key == active,
        })
    return tabs


def _breadcrumbs(route, kwargs, screen):
    """Build a consistent trail for every React page, including panel routes."""
    if route == "core:dashboard":
        return [_crumb("Dashboard")]
    if route == "core:cluster":
        return [_crumb("Cluster")]
    if route == "servers:list":
        return [_crumb("Servers")]
    if route == "servers:add":
        return [_crumb("Servers", reverse("servers:list")), _crumb("Add server")]
    if route == "servers:detail":
        server = get_object_or_404(Server, pk=kwargs.get("pk"))
        return [_crumb("Servers", reverse("servers:list")), _crumb(server.name)]
    if route == "deployments:index":
        return [_crumb("Projects")]
    if route == "deployments:new_project":
        return [_crumb("Projects", reverse("deployments:index")), _crumb("New project")]
    if route == "deployments:project":
        project = get_object_or_404(Project, pk=kwargs.get("pk"))
        return _project_crumbs(project)
    if route == "deployments:new_environment":
        project = get_object_or_404(Project, pk=kwargs.get("project_id"))
        return [*_project_crumbs(project), _crumb("New environment")]
    if route == "deployments:environment":
        environment = get_object_or_404(Environment.objects.select_related("project"), pk=kwargs.get("pk"))
        return _environment_crumbs(environment)
    if route == "deployments:choose_source":
        environment = get_object_or_404(Environment.objects.select_related("project"), pk=kwargs.get("env_id"))
        return [*_environment_crumbs(environment), _crumb("Add a resource")]

    service_route = route in SERVICE_ROUTE_TAB or route in {
        "deployments:edit", "deployments:domains", "deployments:edit_domain",
        "deployments:delete_service", "deployments:database_webhooks",
    }
    if service_route:
        application = get_object_or_404(
            Application.objects.select_related("scope__project"), pk=kwargs.get("pk"),
        )
        crumbs = _service_crumbs(application)
        if route == "deployments:job":
            crumbs.append(_crumb("Deployments", f"/apps/{application.pk}/history/"))
            crumbs.append(_crumb(f"Deployment #{kwargs.get('job_id')}"))
        elif route == "deployments:history":
            crumbs.append(_crumb("Deployments"))
        elif route == "deployments:logs":
            crumbs.append(_crumb("Logs"))
        elif route == "deployments:tasks":
            crumbs.append(_crumb("Containers"))
        elif route == "deployments:variables":
            crumbs.append(_crumb("Variables"))
        elif route == "deployments:volumes":
            crumbs.append(_crumb("Volumes"))
        elif route == "deployments:health_checks":
            crumbs.append(_crumb("Health checks"))
        elif route == "deployments:terminal":
            crumbs.append(_crumb("Terminal"))
        elif route == "deployments:files":
            crumbs.append(_crumb("Container files"))
        elif route == "deployments:database_backups":
            crumbs.append(_crumb("Backups"))
        elif route == "deployments:database_webhooks":
            crumbs.append(_crumb("Webhooks"))
        elif route == "deployments:edit":
            crumbs.append(_crumb("Configuration"))
        elif route in {"deployments:domains", "deployments:edit_domain"}:
            crumbs.append(_crumb("Domains", f"/apps/{application.pk}/domains/"))
            if route == "deployments:edit_domain":
                crumbs.append(_crumb("Edit domain"))
        elif route == "deployments:delete_service":
            crumbs.append(_crumb("Delete service"))
        return crumbs

    if route == "deployments:new":
        environment = get_object_or_404(Environment.objects.select_related("project"), pk=kwargs.get("env_id"))
        return [*_environment_crumbs(environment), _crumb("New service")]
    if route == "deployments:configure_database":
        environment = get_object_or_404(Environment.objects.select_related("project"), pk=kwargs.get("env_id"))
        return [*_environment_crumbs(environment), _crumb("New database")]

    if route == "deployments:git_integrations":
        return [_crumb("Git integrations")]
    if route == "deployments:git_setup":
        provider = str(kwargs.get("provider", "")).title()
        return [
            _crumb("Git integrations", reverse("deployments:git_integrations")),
            _crumb(f"{provider} setup"),
        ]
    if route == "deployments:connections":
        return [_crumb("Container registries")]
    if route == "deployments:new_connection":
        return [
            _crumb("Container registries", reverse("deployments:connections")),
            _crumb("New connection"),
        ]
    if route == "deployments:edit_connection":
        return [
            _crumb("Container registries", reverse("deployments:connections")),
            _crumb("Edit connection"),
        ]
    if route == "deployments:notifications":
        return [_crumb("Notifications")]
    if route == "servers:keys":
        return [_crumb("SSH keys")]
    if route == "servers:key_add":
        return [_crumb("SSH keys", reverse("servers:keys")), _crumb("Add SSH key")]
    if route == "core:audit":
        return [_crumb("Audit log")]
    if route == "core:team":
        return [_crumb("Team")]
    if route == "core:upgrade":
        return [_crumb("Control plane")]

    labels = {
        "catalog": "Add a resource",
        "service": "Service",
        "projects": "Projects",
        "environment": "Environment",
        "project": "Project",
        "deployment": "Deployment",
    }
    return [_crumb(labels.get(screen, "Waggle"))]


def _resource_tabs(route, kwargs, staff):
    if not staff or route not in SERVICE_ROUTE_TAB:
        return []
    application = get_object_or_404(
        Application.objects.select_related("scope__project"), pk=kwargs.get("pk"),
    )
    return _service_tabs(application, SERVICE_ROUTE_TAB[route], staff)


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
                "breadcrumbs": _breadcrumbs(route, kwargs, screen),
                "tabs": _resource_tabs(route, kwargs, request.user.is_staff),
                "route_tls": settings.ROUTE_TLS,
                "login": reverse("login"), "logout": reverse("logout"),
            },
        })
        if screen == "integrations":
            git_views._allow_oauth_redirects(response, [item["id"] for item in git_oauth.provider_options() if item["enabled"]])
        elif screen == "oauthSetup":
            git_views._allow_oauth_redirects(response, [kwargs["provider"]])
        add_never_cache_headers(response)
        return response
