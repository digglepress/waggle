from __future__ import annotations

import hashlib
import secrets

from django.conf import settings
from django.db import models
from django.utils import timezone

RESOURCE_ACTIONS = {
    "install": "Install a service template",
    "inspect": "Inspect databases and storage",
    "read": "Read records, keys and documents",
    "insert": "Insert records, keys and documents",
    "edit": "Change records, keys and documents",
    "delete": "Delete records, keys and documents",
    "create_database": "Create databases and collections",
    "drop_database": "Drop databases and collections",
    "indexes": "Manage indexes",
    "accounts": "Manage users and access keys",
    "grants": "Manage grants and policies",
    "add_bucket": "Create buckets",
    "delete_bucket": "Delete buckets",
    "upload": "Upload and copy objects",
    "download": "Read and download objects",
    "delete_object": "Delete objects",
    "credentials": "Read or change managed credentials",
}
TEAM_PERMISSIONS = (
    ("stacks.view", "View stacks", "Browse assigned stacks, versions and instances."),
    ("stacks.create", "Create stacks", "Capture service configurations and duplicate stacks."),
    ("stacks.change", "Change stacks", "Edit a stack or restore an earlier version."),
    ("stacks.delete", "Delete stacks", "Remove a definition without deleting its services."),
    ("stacks.use", "Use stacks", "Plan and create services from a saved version."),
    ("stacks.manage_access", "Manage stack access", "Assign team members to stacks."),
    *((f"resources.{key}", label, f"{label} on assigned resources.") for key, label in RESOURCE_ACTIONS.items()),
    # Bundled permissions remain available for backwards compatibility. The
    # granular entries below are what new roles should normally select.
    ("projects.view", "View projects and services", "Read project, environment, and service status."),
    ("projects.manage", "Manage projects and services", "Create, edit, deploy, and remove workloads."),
    ("projects.create", "Create projects", "Create a new project workspace."),
    ("projects.change", "Change projects", "Rename and update project settings."),
    ("projects.delete", "Delete projects", "Remove a project and its environments."),
    ("environments.create", "Create environments", "Create deployment environments."),
    ("environments.change", "Change environments", "Update environment settings."),
    ("environments.policy", "Manage environment policies", "Change private networks and resource quotas."),
    ("environments.delete", "Delete environments", "Remove deployment environments."),
    ("services.view", "View services", "Inspect service status and configuration."),
    ("services.change_configuration", "Change service configuration", "Edit image, build, runtime, and resource settings."),
    ("services.add_deployment", "Add deployment", "Deploy a service from its current configuration."),
    ("services.stop_deployment", "Stop service", "Stop a running service."),
    ("services.restart_deployment", "Restart service", "Restart a running service."),
    ("services.redeploy", "Redeploy service", "Redeploy a service."),
    ("services.redeploy_without_cache", "Redeploy without cache", "Build and redeploy without using the build cache."),
    ("services.delete", "Delete service", "Remove a service and its deployment history."),
    ("services.add_environment_variable", "Add environment variable", "Add a runtime environment variable."),
    ("services.change_environment_variable", "Change environment variable", "Change an existing runtime environment variable."),
    ("services.delete_environment_variable", "Delete environment variable", "Remove a runtime environment variable."),
    ("services.add_domain", "Add domain", "Attach a hostname to a service."),
    ("services.change_domain", "Change domain", "Update a service hostname or route."),
    ("services.delete_domain", "Delete domain", "Remove a service hostname or route."),
    ("services.add_volume", "Add volume", "Add a persistent or temporary mount."),
    ("services.change_volume", "Change volume", "Update a service mount."),
    ("services.delete_volume", "Delete volume", "Remove a service mount."),
    ("services.manage_jobs", "Manage jobs", "Run and schedule commands in isolated service jobs. Requires terminal access."),
    ("services.scale", "Manage scaling", "Set replica counts and automatic scaling rules for stateless services."),
    ("services.reconcile", "Manage recovery", "Pause, monitor or automatically repair service drift."),
    ("services.change_healthcheck", "Change health check", "Configure service health checks."),
    ("services.use_terminal", "Use service terminal", "Run commands in service containers."),
    ("services.browse_files", "Browse service files", "Browse files in service containers."),
    ("databases.view", "View databases", "Inspect database resources and settings."),
    ("databases.create", "Create databases", "Create a database resource from a template."),
    ("databases.change", "Change databases", "Update database settings and webhooks."),
    ("databases.delete", "Delete databases", "Remove a database resource."),
    ("servers.view", "View servers and cluster", "Inspect nodes, servers, and cluster status."),
    ("servers.add", "Add servers", "Onboard a Swarm server."),
    ("servers.labels", "Manage node labels", "Edit Swarm scheduling labels on a server."),
    ("servers.change", "Change servers", "Update server settings and memory limits."),
    ("servers.delete", "Delete servers", "Remove a server from BumbleCD."),
    ("servers.manage", "Manage servers", "Onboard, configure, and remove Swarm servers."),
    ("integrations.view", "View integrations", "View connected Git providers and registries."),
    ("integrations.add", "Add integrations", "Connect a Git provider or registry."),
    ("integrations.change", "Change integrations", "Update integration settings."),
    ("integrations.delete", "Delete integrations", "Disconnect or remove an integration."),
    ("integrations.manage", "Manage integrations", "Connect Git providers and container registries."),
    ("backups.view", "View backups", "View backup schedules and runs."),
    ("backups.create", "Create backups", "Start an on-demand database backup."),
    ("backups.restore", "Restore backups", "Restore a database from a backup."),
    ("backups.change_schedule", "Change backup schedule", "Change or disable scheduled backups."),
    ("backups.download", "Download backups", "Download completed backup archives."),
    ("databases.manage", "Manage databases", "Create database resources and change database settings."),
    ("backups.manage", "Manage backups", "Schedule, create, and restore database backups."),
    ("terminal.execute", "Use terminal and files", "Run commands and browse files in service containers."),
    ("audit.view", "View audit log", "Inspect the control-plane audit history."),
    ("control_plane.manage", "Manage control plane", "Change BumbleCD control-plane settings and upgrades."),
    ("team.manage", "Manage team access", "Create roles and assign role or member permissions."),
)
TEAM_PERMISSION_CODES = tuple(code for code, _label, _description in TEAM_PERMISSIONS)


class TimeStampedModel(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class AuditEvent(models.Model):
    """Append-only record of security-relevant operator actions.

    Detail dictionaries must never contain credentials or environment values.
    """

    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="audit_events",
    )
    action = models.CharField(max_length=80)
    target_type = models.CharField(max_length=80, blank=True)
    target_id = models.CharField(max_length=64, blank=True)
    target_label = models.CharField(max_length=200, blank=True)
    detail = models.JSONField(default=dict, blank=True)
    request_id = models.CharField(max_length=64, blank=True)
    ip = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.CharField(max_length=300, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-id"]
        indexes = [
            models.Index(fields=["action", "created_at"]),
            models.Index(fields=["target_type", "target_id"]),
        ]

    def __str__(self) -> str:
        return f"{self.action} {self.target_label}".strip()


class DeploymentPolicy(models.Model):
    convergence_timeout = models.PositiveIntegerField()
    pull_timeout = models.PositiveIntegerField()
    progress_interval = models.PositiveIntegerField()
    auto_rollback = models.BooleanField()

    def __str__(self) -> str:
        return "Control-plane deployment policy"

    @classmethod
    def current(cls):
        return cls.objects.filter(pk=1).first() or cls(
            convergence_timeout=settings.DEPLOY_CONVERGE_TIMEOUT,
            pull_timeout=settings.DEPLOY_PULL_TIMEOUT,
            progress_interval=settings.DEPLOY_PROGRESS_INTERVAL,
            auto_rollback=settings.DEPLOY_AUTO_ROLLBACK,
        )


class ControlPlaneBackupSchedule(models.Model):
    """The singleton schedule for backing up BumbleCD's own database."""

    interval_hours = models.PositiveSmallIntegerField(
        default=24, choices=[(1, "Hourly"), (24, "Daily"), (168, "Weekly")],
    )
    storage_connection = models.ForeignKey(
        "deployments.BackupStorageConnection", null=True, blank=True,
        on_delete=models.SET_NULL, related_name="control_plane_schedules",
    )
    next_run = models.DateTimeField()
    last_run_at = models.DateTimeField(null=True, blank=True)
    last_success_at = models.DateTimeField(null=True, blank=True)
    last_error = models.CharField(max_length=240, blank=True)
    last_storage_key = models.CharField(max_length=500, blank=True)

    def __str__(self):
        return "BumbleCD database backup schedule"


class APIToken(models.Model):
    """A scoped bearer token for automation.

    Only a SHA-256 digest is stored. The raw token is shown once when it is
    issued and cannot be recovered later.
    """

    class Scope(models.TextChoices):
        READ = "read", "Read services and deployments"
        DEPLOY = "deploy", "Queue deployments and rollbacks"

    name = models.CharField(max_length=100)
    prefix = models.CharField(max_length=16, db_index=True)
    digest = models.CharField(max_length=64, unique=True)
    scopes = models.JSONField(default=list, blank=True)
    active = models.BooleanField(default=True)
    last_used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-id"]

    def __str__(self) -> str:
        return f"{self.name} ({self.prefix})"

    @classmethod
    def issue(cls, name: str, scopes: list[str]) -> tuple[APIToken, str]:
        raw = f"wgl_{secrets.token_hex(4)}_{secrets.token_urlsafe(32)}"
        token = cls.objects.create(
            name=name,
            prefix=raw.split("_", 2)[1],
            digest=hashlib.sha256(raw.encode("utf-8")).hexdigest(),
            scopes=sorted(set(scopes)),
        )
        return token, raw

    @classmethod
    def authenticate(cls, raw: str) -> APIToken | None:
        parts = raw.split("_", 2) if raw else []
        if len(parts) != 3 or parts[0] != "wgl" or not parts[1] or not parts[2]:
            return None
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
        token = cls.objects.filter(prefix=parts[1], digest=digest, active=True).first()
        if token is not None:
            now = timezone.now()
            if token.last_used_at is None or (now - token.last_used_at).total_seconds() > 60:
                cls.objects.filter(pk=token.pk).update(last_used_at=now)
        return token

    def allows(self, scope: str) -> bool:
        return scope in (self.scopes or [])


class TeamRole(TimeStampedModel):
    """Named permission bundle used by BumbleCD members."""

    name = models.CharField(max_length=80, unique=True)
    slug = models.SlugField(max_length=90, unique=True)
    description = models.CharField(max_length=240, blank=True)
    permissions = models.JSONField(default=list, blank=True)
    is_system = models.BooleanField(default=False)

    class Meta:
        ordering = ["name", "id"]

    def __str__(self) -> str:
        return self.name

    def allows(self, codename: str) -> bool:
        return "*" in (self.permissions or []) or codename in (self.permissions or [])


class TeamMemberAccess(TimeStampedModel):
    """A member's role plus explicit allow/deny overrides.

    ``overrides`` maps permission codenames to booleans.  This lets two
    members sharing one role have different effective permissions without
    mutating the role itself.
    """

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="bumblecd_access")
    role = models.ForeignKey(TeamRole, null=True, blank=True, on_delete=models.PROTECT, related_name="members")
    overrides = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["user__username", "id"]

    def __str__(self) -> str:
        return f"{self.user} access"

