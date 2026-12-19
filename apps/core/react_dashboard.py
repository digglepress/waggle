"""Django HTML shell for pages with a native React implementation."""
import json

from django.conf import settings
from django.contrib.auth import views as auth_views
from django.contrib.messages import get_messages
from django.contrib.staticfiles import finders
from django.core.exceptions import ImproperlyConfigured, PermissionDenied
from django.http import Http404, JsonResponse
from django.middleware.csrf import get_token
from django.shortcuts import get_object_or_404, render
from django.urls import reverse
from django.utils.cache import add_never_cache_headers, patch_vary_headers

from apps.core.access import has_permission, is_owner
from apps.deployments import git_oauth, git_views
from apps.deployments.models import Application, Deployment, Environment, Project
from apps.servers.models import Server

PAGE_MEDIA_TYPE = "application/vnd.bumblecd.page+json"
PAGE_MEDIA_TYPES = (PAGE_MEDIA_TYPE, "application/vnd.waggle.page+json")

PAGES = {
    "password_change": ("account", None),
    "core:operations": ("operations", None),
    "core:monitoring": ("monitoring", None),
    "deployments:monitoring": ("monitoring", Application),
    "deployments:scaling": ("scaling", Application),
    "core:cluster": ("cluster", None),
    "servers:list": ("servers", None),
    "core:dashboard": ("dashboard", None),
    "deployments:index": ("projects", None),
    "deployments:project": ("project", Project),
    "deployments:environment": ("environment", Environment),
    "deployments:new_project": ("newProject", None),
    "deployments:new_environment": ("newEnvironment", Project),
    "deployments:choose_source": ("catalog", Environment),
    "deployments:install_template": ("install", Environment),
    "deployments:resource_manager": ("manage", Application),
    "deployments:job": ("deployment", Application),
    "deployments:detail": ("service", Application),
}

STAFF_PAGES = {
    "stacks": ("stacks", None),
    "stack_save": ("stacks", Application),
    "stack_detail": ("stacks", None),
    "stack_use": ("stacks", None),
    "stack_run": ("stacks", None),
    "deployments:jobs": ("jobs", Application),
    "deployments:history": ("history", Application),
    "deployments:logs": ("logs", Application),
    "deployments:tasks": ("containers", Application),
    "deployments:variables": ("variables", Application),
    "deployments:volumes": ("volumes", Application),
    "deployments:health_checks": ("health", Application),
    "deployments:terminal": ("terminal", Application),
    "deployments:files": ("files", Application),
    "deployments:database_backups": ("backups", Application),
    "deployments:integrations": ("integrations", None),
    "deployments:new_backup_storage": ("newBackupStorage", None),
    "deployments:edit_backup_storage": ("editBackupStorage", None),
    "deployments:edit_connection": ("editRegistry", None),
    "deployments:new_connection": ("newRegistry", None),
    "deployments:git_setup": ("oauthSetup", None),
    "servers:detail": ("serverDetail", Server),
    "servers:add": ("onboarding", None),
}

STAFF_ROUTE_PERMISSIONS = {
    "core:monitoring": "servers.view", "deployments:monitoring": "services.view", "deployments:scaling": "services.view",
    "stacks": "stacks.view", "stack_save": "stacks.create", "stack_detail": "stacks.view",
    "stack_use": "stacks.use", "stack_run": "stacks.view",
    "deployments:jobs": "services.manage_jobs",
    "deployments:history": "services.view", "deployments:logs": "services.view", "deployments:tasks": "services.view",
    "deployments:variables": "services.view", "deployments:volumes": "services.view",
    "deployments:health_checks": "services.view", "deployments:terminal": "services.use_terminal",
    "deployments:files": "services.browse_files", "deployments:database_backups": "backups.view",
    "deployments:edit_connection": "integrations.manage", "deployments:new_connection": "integrations.manage",
    "deployments:new_backup_storage": "integrations.add",
    "deployments:edit_backup_storage": "integrations.change",
    "deployments:git_setup": "integrations.manage", "servers:detail": "servers.view", "servers:add": "servers.add",
}

INTEGRATION_PERMISSIONS = (
    "integrations.manage", "backups.view", "integrations.add", "integrations.change", "integrations.delete",
)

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


def _react_assets():
    """Return the Vite entry assets shared by authenticated and auth shells."""
    manifest_path = finders.find("bumblecd-ui/manifest.json")
    if manifest_path is None:
        return None
    with open(manifest_path, encoding="utf-8") as source:
        entry = json.load(source)["src/main.tsx"]
    return {
        "entry": settings.STATIC_URL + "bumblecd-ui/" + entry["file"],
        "styles": [settings.STATIC_URL + "bumblecd-ui/" + path for path in entry.get("css", [])],
    }


def auth_context(request, screen, **extra):
    """Bootstrap a public React page without exposing any account data."""
    assets = _react_assets()
    if assets is None:
        raise ImproperlyConfigured("React assets are missing; run `npm run build` in frontend/.")
    return {
        **assets,
        "bootstrap": {
            "screen": screen, "id": None, "csrf": get_token(request), "username": "",
            "staff": False, "superuser": False, "owner": False, "version": settings.APP_VERSION,
            "login": reverse("login"), "logout": reverse("logout"), **extra,
        },
    }


class ReactLoginView(auth_views.LoginView):
    """Django's session login flow rendered through the React auth surface."""

    template_name = "react/login.html"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        form = context.get("form")
        context.update(auth_context(
            self.request, "login", next=context.get("next", ""), loginError=bool(form and form.errors),
        ))
        return context


react_login_view = ReactLoginView.as_view()


SERVICE_TABS = [
    ("overview", "Overview", ""),
    ("manage", "Manage", "manage/"),
    ("deployments", "Deployments", "history/"),
    ("logs", "Logs", "logs/"),
    ("monitoring", "Monitoring", "monitoring/"),
    ("scaling", "Scaling", "scaling/"),
    ("jobs", "Jobs", "jobs/"),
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
    "deployments:resource_manager": "manage",
    "deployments:job": "deployments",
    "deployments:history": "deployments",
    "deployments:logs": "logs",
    "deployments:monitoring": "monitoring",
    "deployments:scaling": "scaling",
    "deployments:jobs": "jobs",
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


def _service_tabs(application, active, user):
    if not user.is_staff:
        return []
    from apps.deployments.jobs import authorized
    from apps.deployments.resources.access import assigned
    from apps.deployments.resources.actions import actions
    if application.engine and not assigned(user, application):
        return []
    database = bool(application.database_engine)
    tabs = []
    required = {
        "monitoring": "services.view", "scaling": "services.view",
        "deployments": "services.view", "logs": "services.view", "configuration": "services.change_configuration",
        "variables": "services.view", "volumes": "services.view", "health": "services.view",
        "domains": "services.view", "backups": "backups.view", "webhooks": "databases.view",
        "terminal": "services.use_terminal", "files": "services.browse_files", "containers": "services.view",
    }
    for key, label, suffix in SERVICE_TABS:
        if key == "jobs" and (application.engine or not authorized(user)):
            continue
        if key == "scaling" and (application.engine or application.global_mode or application.volumes):
            continue
        if key == "manage" and (not application.engine or not (is_owner(user) or actions(application, user))):
            continue
        if application.engine and key in {"variables","volumes","health","terminal","files","configuration","containers"} and not has_permission(user,"resources.credentials"):
            continue
        if key in {"backups", "webhooks"} and not database:
            continue
        if key == "domains" and database:
            continue
        if key in required and not has_permission(user, required[key]):
            continue
        tabs.append({
            "label": label,
            "href": reverse("deployments:detail", kwargs={"pk": application.pk}) + suffix,
            "current": key == active,
        })
    return tabs


def _breadcrumbs(route, kwargs, screen):
    """Build a consistent trail for every React page, including panel routes."""
    if route == "password_change":
        return [_crumb("Account")]
    if route == "core:dashboard":
        return [_crumb("Dashboard")]
    if route == "core:operations":
        return [_crumb("Operations")]
    if route == "core:monitoring":
        return [_crumb("Monitoring")]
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
        elif route in {"deployments:monitoring", "deployments:scaling", "deployments:jobs"}:
            crumbs.append(_crumb(screen.title()))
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

    if route == "deployments:install_template":
        env=get_object_or_404(Environment,pk=kwargs["env_id"])
        return [*_environment_crumbs(env),_crumb("Configure resource")]
    if route == "deployments:new":
        environment = get_object_or_404(Environment.objects.select_related("project"), pk=kwargs.get("env_id"))
        return [*_environment_crumbs(environment), _crumb("New service")]
    if route == "deployments:configure_database":
        environment = get_object_or_404(Environment.objects.select_related("project"), pk=kwargs.get("env_id"))
        return [*_environment_crumbs(environment), _crumb("New database")]

    if route == "deployments:integrations":
        return [_crumb("Integrations")]
    if route == "deployments:git_setup":
        provider = str(kwargs.get("provider", "")).title()
        return [
            _crumb("Integrations", reverse("deployments:integrations", fragment="git")),
            _crumb(f"{provider} setup"),
        ]
    if screen in {"newBackupStorage", "editBackupStorage", "newRegistry", "editRegistry"}:
        storage = screen in {"newBackupStorage", "editBackupStorage"}
        action = "Add" if screen.startswith("new") else "Edit"
        return [
            _crumb("Integrations", reverse("deployments:integrations", fragment="s3" if storage else "registries")),
            _crumb(f"{action} S3 connection" if storage else f"{action} registry"),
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
        "stacks": "Stacks",
        "catalog": "Add a resource",
        "service": "Service",
        "projects": "Projects",
        "environment": "Environment",
        "project": "Project",
        "deployment": "Deployment",
    }
    return [_crumb(labels.get(screen, "BumbleCD"))]


def _resource_tabs(route, kwargs, user):
    if not user.is_staff or route not in SERVICE_ROUTE_TAB:
        return []
    application = get_object_or_404(
        Application.objects.select_related("scope__project"), pk=kwargs.get("pk"),
    )
    return _service_tabs(application, SERVICE_ROUTE_TAB[route], user)


class ReactDashboardMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        return self.get_response(request)

    def process_view(self, request, view, args, kwargs):
        if request.method not in {"GET", "HEAD"}:
            return None
        if not request.user.is_authenticated:
            return None
        route = request.resolver_match.view_name
        if route == "core:operations" and not is_owner(request.user):
            raise PermissionDenied
        panel = PANEL_ROUTES.get(route)
        if panel:
            if route == "core:team" and not is_owner(request.user):
                raise PermissionDenied
            if route == "core:upgrade" and not has_permission(request.user, "control_plane.manage"):
                raise PermissionDenied
            # The staff-only audit view redirects direct visits to sign-in.
            if route == "core:audit" and not request.user.is_staff and request.headers.get("Accept") not in PAGE_MEDIA_TYPES:
                return None
            if route != "deployments:notifications" and not request.user.is_staff:
                raise PermissionDenied
        page = PAGES.get(route) or STAFF_PAGES.get(route) or (("panel", None) if panel else None)
        if route in STAFF_PAGES and (not request.user.is_staff or not request.user.is_active):
            raise PermissionDenied
        if route in STAFF_ROUTE_PERMISSIONS and not has_permission(request.user, STAFF_ROUTE_PERMISSIONS[route]):
            raise PermissionDenied
        if route == "deployments:jobs":
            from apps.deployments.jobs import authorized

            if not authorized(request.user):
                raise PermissionDenied
            get_object_or_404(Application, pk=kwargs["pk"], database_engine="", template_key="")
        if route == "deployments:git_setup":
            if not is_owner(request.user):
                raise PermissionDenied
            if kwargs.get("provider") not in git_oauth.PROVIDERS:
                raise Http404
        if route == "deployments:new_connection" and kwargs.get("kind") != "registry":
            return None
        if route == "deployments:edit_connection":
            from apps.deployments.models import SourceConnection

            if not SourceConnection.objects.filter(pk=kwargs.get("pk"), kind=SourceConnection.Kind.REGISTRY).exists():
                return None
        if page is None:
            return None
        if page[0] in {"catalog", "install", "deployment", "newProject", "newEnvironment"} and not request.user.is_staff:
            raise PermissionDenied
        integration_permissions = [
            code for code in INTEGRATION_PERMISSIONS if has_permission(request.user, code)
        ] if request.user.is_staff else []
        if page[0] == "integrations" and not {"integrations.manage", "backups.view"}.intersection(integration_permissions):
            raise PermissionDenied
        assets = _react_assets()
        if assets is None:
            raise ImproperlyConfigured("React assets are missing; run `npm run build` in frontend/.")
        screen, model = page
        pk = kwargs.get("pk") or kwargs.get("env_id") or kwargs.get("project_id")
        if model is not None:
            get_object_or_404(model.objects.only("pk"), pk=pk)
        job_id = kwargs.get("job_id")
        if job_id is not None:
            get_object_or_404(Deployment.objects.only("pk"), pk=job_id, application_id=pk)
        bootstrap = {
            "canMonitor": has_permission(request.user, "servers.view"),
            "stackPermissions": [action for action in ("view", "create", "change", "delete", "use", "manage_access")
                                 if request.user.is_staff and has_permission(request.user, "stacks." + action)],
            "screen": screen, "id": pk, "jobId": job_id, "provider": kwargs.get("provider"),
            "panelPath": "panels/" + panel.format(**kwargs) if panel else None, "csrf": get_token(request),
            "username": request.user.get_username(), "staff": request.user.is_staff,
            "integrationPermissions": integration_permissions,
            "superuser": request.user.is_superuser, "owner": is_owner(request.user), "version": settings.APP_VERSION,
            "messages": [{"text": str(message), "level": message.level_tag} for message in get_messages(request)],
            "breadcrumbs": _breadcrumbs(route, kwargs, screen),
            "tabs": _resource_tabs(route, kwargs, request.user),
            "route_tls": settings.ROUTE_TLS,
            "login": reverse("login"), "logout": reverse("logout"),
        }
        # React Router requests only the session and resource metadata on navigation.
        # Both responses pass through the same access and object checks above.
        if request.headers.get("Accept") in PAGE_MEDIA_TYPES:
            response = JsonResponse(bootstrap)
        else:
            response = render(request, "react/dashboard.html", {**assets, "bootstrap": bootstrap})
        patch_vary_headers(response, ("Accept",))
        if screen == "integrations" and "integrations.manage" in integration_permissions:
            git_views._allow_oauth_redirects(response, [item["id"] for item in git_oauth.provider_options() if item["enabled"]])
        elif screen == "oauthSetup":
            git_views._allow_oauth_redirects(response, [kwargs["provider"]])
        add_never_cache_headers(response)
        return response
