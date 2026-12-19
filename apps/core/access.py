"""BumbleCD roles and permission checks."""

from __future__ import annotations

from django.db import transaction
from django.utils.text import slugify
from rest_framework.permissions import BasePermission

from .models import TEAM_PERMISSION_CODES, TEAM_PERMISSIONS, TeamMemberAccess, TeamRole

OWNER_SLUG = "owner"

PERMISSION_GROUPS = {
    "stacks": "Stacks",
    "resources": "Resource managers",
    "projects": "Projects",
    "environments": "Environments",
    "services": "Services",
    "databases": "Databases",
    "servers": "Servers",
    "integrations": "Integrations",
    "backups": "Backups",
    "terminal": "Services",
    "audit": "Administration",
    "control_plane": "Administration",
    "team": "Administration",
}

# Bundled permissions created before granular access was introduced continue
# to grant the corresponding checklist items.
BUNDLED_PERMISSION_EXPANSIONS = {
    "projects.view": ("services.view", "databases.view"),
    "projects.manage": (
        "projects.create", "projects.change", "projects.delete", "environments.create", "environments.change",
        "environments.delete", "services.change_configuration", "services.add_deployment", "services.stop_deployment",
        "services.restart_deployment", "services.redeploy", "services.redeploy_without_cache", "services.delete",
        "services.add_environment_variable", "services.change_environment_variable", "services.delete_environment_variable",
        "services.add_domain", "services.change_domain", "services.delete_domain", "services.add_volume",
        "services.change_volume", "services.delete_volume", "services.change_healthcheck", "services.reconcile",
    ),
    "servers.manage": ("servers.add", "servers.change", "servers.delete"),
    "integrations.manage": ("integrations.view", "integrations.add", "integrations.change", "integrations.delete"),
    "databases.manage": ("databases.view", "databases.create", "databases.change", "databases.delete"),
    "backups.manage": ("backups.view", "backups.create", "backups.restore", "backups.change_schedule", "backups.download"),
    "terminal.execute": ("services.use_terminal", "services.browse_files"),
}
BUNDLED_PERMISSION_CODES = frozenset(BUNDLED_PERMISSION_EXPANSIONS)


def role_allows(role: TeamRole, codename: str) -> bool:
    if role.allows(codename):
        return True
    return any(role.allows(bundle) and codename in members
               for bundle, members in BUNDLED_PERMISSION_EXPANSIONS.items())


def permission_catalog() -> list[dict[str, str]]:
    return [{"codename": code, "label": label, "description": description,
             "group": PERMISSION_GROUPS.get(code.split(".", 1)[0], "Other")}
            for code, label, description in TEAM_PERMISSIONS if code not in BUNDLED_PERMISSION_CODES]


def owner_role() -> TeamRole:
    role, _ = TeamRole.objects.get_or_create(
        slug=OWNER_SLUG,
        defaults={"name": "Owner", "description": "Full access to every BumbleCD capability.", "permissions": ["*"], "is_system": True},
    )
    return role


def ensure_owner_access(user):
    role = owner_role()
    access, _ = TeamMemberAccess.objects.get_or_create(user=user, defaults={"role": role})
    if user.is_superuser and access.role_id != role.pk:
        access.role = role
        access.save(update_fields=["role", "updated_at"])
    return access


def member_access(user):
    if not getattr(user, "is_authenticated", False):
        return None
    try:
        return user.bumblecd_access
    except TeamMemberAccess.DoesNotExist:
        return ensure_owner_access(user) if user.is_superuser else None


def is_owner(user) -> bool:
    access = member_access(user)
    return bool(
        getattr(user, "is_superuser", False)
        or (access and access.role and access.role.slug == OWNER_SLUG)
    )


def has_permission(user, codename: str) -> bool:
    if not getattr(user, "is_authenticated", False) or not getattr(user, "is_active", False):
        return False
    access = member_access(user)
    if is_owner(user):
        return True
    if access is None and codename in {"environments.policy", "servers.labels", "services.scale", "services.manage_jobs"}:
        return False
    if access is None and codename.startswith(("resources.", "stacks.")):
        return False
    if access is None:
        # Preserve access for operators created before role management was
        # introduced; an owner can assign them a role at any time.
        if codename.endswith(".view"):
            return True
        return bool(getattr(user, "is_staff", False) and codename not in {"team.manage", "control_plane.manage"})
    if access.role is None:
        return False
    overrides = access.overrides or {}
    if codename in overrides:
        return bool(overrides[codename])
    for bundle, members in BUNDLED_PERMISSION_EXPANSIONS.items():
        if codename in members and bundle in overrides:
            return bool(overrides[bundle])
    return role_allows(access.role, codename)


def effective_permissions(user) -> list[str]:
    if is_owner(user):
        return list(TEAM_PERMISSION_CODES)
    access = member_access(user)
    if access is None or access.role is None:
        return [code for code in TEAM_PERMISSION_CODES if has_permission(user, code)]
    values = set(code for code in access.role.permissions if code in TEAM_PERMISSION_CODES)
    if "*" in (access.role.permissions or []):
        values = set(TEAM_PERMISSION_CODES)
    else:
        for bundle, members in BUNDLED_PERMISSION_EXPANSIONS.items():
            if bundle in values:
                values.update(members)
    overrides = access.overrides or {}
    for bundle, members in BUNDLED_PERMISSION_EXPANSIONS.items():
        if bundle not in overrides:
            continue
        if overrides[bundle]:
            values.add(bundle)
            values.update(members)
        else:
            values.discard(bundle)
            values.difference_update(members)
    for code, allowed in overrides.items():
        if code not in TEAM_PERMISSION_CODES or code in BUNDLED_PERMISSION_CODES:
            continue
        (values.add(code) if allowed else values.discard(code))
    return sorted(values)


@transaction.atomic
def create_role(name: str, description: str = "", permissions: list[str] | None = None) -> TeamRole:
    clean_name = name.strip()
    if not clean_name:
        raise ValueError("Enter a role name.")
    selected = sorted(set(permissions or []) & set(TEAM_PERMISSION_CODES))
    return TeamRole.objects.create(
        name=clean_name,
        slug=slugify(clean_name),
        description=description.strip(),
        permissions=selected,
    )


def role_permissions(role: TeamRole) -> list[str]:
    visible_codes = set(TEAM_PERMISSION_CODES) - BUNDLED_PERMISSION_CODES
    if role.allows("*"):
        return sorted(visible_codes)
    values = {code for code in role.permissions if code in visible_codes}
    for bundle, members in BUNDLED_PERMISSION_EXPANSIONS.items():
        if bundle in values:
            values.update(members)
    return sorted(values)


class BumbleCDPermission(BasePermission):
    """Session permission that honors Owner roles and per-member overrides."""

    def has_permission(self, request, view):
        resolver = getattr(view, "permission_for_request", None)
        code = resolver(request) if callable(resolver) else getattr(view, "permission_code", None)
        if isinstance(code, dict):
            code = code.get(request.method.upper()) or code.get("default")
        if isinstance(code, (tuple, list, set)):
            return all(has_permission(request.user, item) for item in code)
        if code:
            return has_permission(request.user, code)
        return bool(request.user and request.user.is_authenticated and request.user.is_staff)
