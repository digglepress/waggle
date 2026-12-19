import re

from django import forms
from django.db import transaction
from django.db.models import Q
from django.utils.text import slugify

from apps.core.fields import PREFIX
from apps.deployments import git_oauth
from apps.deployments.docker_settings import (
    BUILD_FIELDS,
    RUNTIME_FIELDS,
    USER,
    ArgumentField,
    relative_path,
    runtime_directory,
)
from apps.deployments.models import (
    Application,
    BackupStorageConnection,
    Environment,
    Project,
    SourceConnection,
    Tag,
)
from apps.deployments.probes import validate_probes
from apps.deployments.scheduling import SCHEDULING_FIELDS, scheduling_errors
from apps.deployments.sources import (
    image_host,
    registry_host,
    registry_namespace,
    repository_host,
    source_host,
)

TAG = re.compile(r"[a-z0-9][a-z0-9-]{0,35}")
HEALTH_DEFAULTS = {
    "health_interval": 15, "health_timeout": 5, "health_start_period": 10, "health_retries": 3,
}
HEALTH_FIELDS = ("healthcheck", *HEALTH_DEFAULTS, "probes")
HEALTH_LABELS = {
    "healthcheck": "Health check command",
    "probes": "Advanced health checks",
    "health_interval": "Interval (seconds)",
    "health_timeout": "Timeout (seconds)",
    "health_start_period": "Startup grace period (seconds)",
    "health_retries": "Retries",
}
HEALTH_HELP = {"healthcheck": "Container shell command. Exit code 0 means healthy."}
HEALTH_HELP.update({
    "health_interval": "How often BumbleCD runs the health check, in seconds.",
    "health_timeout": "Time allowed for each check to finish.",
    "health_start_period": "Grace period after startup before health failures count.",
    "health_retries": "Failures in a row before marking a replica unhealthy.",
})


class HealthcheckFields:
    def clean_probes(self):
        if "probes" not in self.data:
            return self.instance.probes
        if self.data.get("probes") in ({}, ""):
            return {}
        try:
            return validate_probes(self.cleaned_data["probes"])
        except ValueError as exc:
            raise forms.ValidationError(str(exc)) from exc

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        for field, default in HEALTH_DEFAULTS.items():
            if field in self.fields:
                self.fields[field].required = False
                self.fields[field].widget.attrs["placeholder"] = default

    def clean(self):
        values = super().clean()
        for field, default in HEALTH_DEFAULTS.items():
            if field in values and values[field] is None:
                values[field] = default
        return values


class StyledForm:
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        for field in self.fields.values():
            field.widget.attrs["class"] = "input"


class NameForm(StyledForm, forms.Form):
    name = forms.CharField(max_length=80)

    def __init__(self, *args, project=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.project = project

    def clean_name(self):
        name = self.cleaned_data["name"]
        slug = slugify(name)
        if not slug:
            raise forms.ValidationError("Use at least one letter or number that can form a URL.")
        choices = self.project.environments if self.project else Project.objects
        if choices.filter(slug=slug).exists():
            raise forms.ValidationError("A name with this URL slug already exists.")
        self.slug = slug
        return name

    def save(self):
        values = {"name": self.cleaned_data["name"], "slug": self.slug}
        if self.project:
            return Environment.objects.create(project=self.project, **values)
        with transaction.atomic():
            project = Project.objects.create(**values)
            Environment.objects.bulk_create([
                Environment(project=project, name=name, slug=slugify(name))
                for name in ("Production", "Staging", "Testing")
            ])
        return project


class ConnectionForm(StyledForm, forms.ModelForm):
    credential = forms.CharField(
        required=False, strip=False, max_length=4096,
        widget=forms.PasswordInput(render_value=False),
    )

    class Meta:
        model = SourceConnection
        fields = ("name", "host", "registry_namespace", "username", "credential")
        labels = {"registry_namespace": "Image namespace"}
        help_texts = {
            "registry_namespace": "Prefix for Git build images, such as an organization or project. "
                                  "Docker Hub uses the account username when this is blank.",
        }

    def __init__(self, *args, kind, **kwargs):
        super().__init__(*args, **kwargs)
        self.instance.kind = kind
        self.fields["host"].help_text = (
            "e.g. github.com or gitlab.com" if kind == SourceConnection.Kind.GIT
            else "e.g. docker.io, ghcr.io or registry.example.com:5000"
        )
        if kind == SourceConnection.Kind.GIT:
            self.fields.pop("username")
            self.fields.pop("registry_namespace")
            self.fields["credential"].label = "Git access token"
            self.fields["credential"].help_text = "Leave blank for public repositories."
        else:
            self.fields["credential"].label = "Registry password or access token"
            self.fields["credential"].help_text = "Leave both credentials blank for a public registry."
        if self.instance.pk:
            self.fields["host"].disabled = True
            self.fields["credential"].help_text = "Enter a new credential to rotate it, or leave blank to keep it."

    def clean_host(self):
        normalize = source_host if self.instance.kind == SourceConnection.Kind.GIT else registry_host
        try:
            return normalize(self.cleaned_data["host"])
        except ValueError as exc:
            raise forms.ValidationError(str(exc)) from exc

    def clean_credential(self):
        credential = self.cleaned_data["credential"]
        if not credential and self.instance.pk:
            return self.instance.credential
        if credential.startswith(PREFIX) or any(char in credential for char in ("\0", "\r", "\n")):
            raise forms.ValidationError("Enter a single-line password or access token.")
        return credential

    def clean_registry_namespace(self):
        try:
            return registry_namespace(self.cleaned_data["registry_namespace"])
        except ValueError as exc:
            raise forms.ValidationError(str(exc)) from exc

    def clean(self):
        values = super().clean()
        if self.instance.kind == SourceConnection.Kind.REGISTRY:
            if bool(values.get("username")) != bool(values.get("credential")):
                self.add_error("credential", "Provide both username and credential, or leave both blank.")
        return values


class BackupStorageForm(StyledForm, forms.ModelForm):
    secret_access_key = forms.CharField(
        required=False, strip=False, max_length=4096,
        widget=forms.PasswordInput(render_value=False),
    )

    class Meta:
        model = BackupStorageConnection
        fields = (
            "name", "endpoint", "bucket", "region", "prefix", "access_key_id",
            "secret_access_key", "path_style",
        )
        labels = {
            "endpoint": "S3 endpoint",
            "bucket": "Bucket",
            "region": "Region",
            "prefix": "Object key prefix",
            "access_key_id": "Access key ID",
            "secret_access_key": "Secret access key",
            "path_style": "Use path-style addressing",
        }
        help_texts = {
            "endpoint": "Leave blank for Amazon S3, or enter an S3-compatible endpoint URL.",
            "bucket": "The bucket where BumbleCD writes backup archives.",
            "region": "S3 region, such as us-east-1.",
            "prefix": "Optional folder-like prefix for backup object keys.",
            "access_key_id": "The access key used only for this backup destination.",
            "secret_access_key": "Stored encrypted. Leave blank when editing to keep the current secret.",
            "path_style": "Enable for providers that require path-style bucket URLs.",
        }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["secret_access_key"].required = not bool(self.instance.pk)

    def clean_endpoint(self):
        return self.cleaned_data["endpoint"].rstrip("/")

    def clean_prefix(self):
        return self.cleaned_data["prefix"].strip().strip("/")

    def clean_secret_access_key(self):
        value = self.cleaned_data["secret_access_key"]
        if not value and self.instance.pk:
            return self.instance.secret_access_key
        if any(char in value for char in ("\0", "\r", "\n")):
            raise forms.ValidationError("Enter a single-line secret access key.")
        return value

    def clean(self):
        values = super().clean()
        if values.get("access_key_id") and not values.get("secret_access_key") and not self.instance.pk:
            self.add_error("secret_access_key", "Enter the secret access key.")
        return values


class HealthcheckForm(StyledForm, HealthcheckFields, forms.ModelForm):
    probes = forms.JSONField(required=False, initial=dict)

    class Meta:
        model = Application
        fields = HEALTH_FIELDS
        labels = HEALTH_LABELS
        help_texts = HEALTH_HELP


class ApplicationForm(StyledForm, HealthcheckFields, forms.ModelForm):
    probes = forms.JSONField(required=False, initial=dict)
    tags = forms.CharField(required=False, max_length=800, help_text="Comma-separated tags.")
    container_command = ArgumentField(
        label="Command", required=False,
        help_text="Overrides the image command, such as npm start.",
    )
    container_entrypoint = ArgumentField(
        label="Entrypoint", required=False,
        help_text="Overrides the image entrypoint, such as /start.sh.",
    )

    class Meta:
        model = Application
        fields = (
            "slug", "connection", "image", "repository", "revision", "git_branch", "build_registry", "port", "replicas",
            *BUILD_FIELDS, *RUNTIME_FIELDS, "memory_mb", "cpu_millicores", *SCHEDULING_FIELDS, *HEALTH_FIELDS,
        )
        labels = {
            "reserve_memory_mb": "Reserve memory (MiB)", "reserve_cpu_millicores": "Reserve CPU (millicores)",
            "required_labels": "Required node labels", "spread_by": "Spread by label", "max_per_node": "Replicas per node",
            "global_mode": "Global workload", "recreate": "Recreate on deploy",
            "node_role": "Eligible nodes",
            "slug": "Service name", "connection": "Source connection", "image": "Image reference",
            "build_registry": "Build registry",
            "build_context": "Build directory", "dockerfile": "Dockerfile path",
            "container_workdir": "Container working directory", "container_user": "Container user",
            "container_init": "Run an init process",
            **HEALTH_LABELS,
        }
        help_texts = {
            "reserve_memory_mb": "Minimum memory per replica, up to its limit.",
            "reserve_cpu_millicores": "Reserved CPU per replica. 1000 is one core.",
            "required_labels": "Match all labels, such as region=lagos, storage=ssd.",
            "spread_by": "Distribute replicas across values of a label, such as zone.",
            "max_per_node": "Maximum replicas of this service per node.",
            "global_mode": "One task per eligible node. Overrides the replica count. Choose before first deployment.",
            "recreate": "Stop all old replicas together before starting replacements. Causes downtime.",
            "node_role": "Leave blank to allow workers and managers.",
            "slug": "Lowercase name for URLs and Docker Swarm.",
            "connection": "Git provider or registry for this service.",
            "image": "Image reference such as nginx:1.27 or ghcr.io/org/api:latest.",
            "repository": "HTTPS Git URL ending in .git.",
            "revision": "Use HEAD for the latest commit or a 40-character SHA.",
            "git_branch": "Branch to build. BumbleCD resolves it to the latest commit.",
            "build_registry": "Registry for the built image.",
            "port": "Container port that receives routed traffic.",
            "replicas": "Number of identical container replicas to keep running.",
            "build_context": "Path from the repository root. Blank uses the root.",
            "dockerfile": "Path from the build directory. Blank uses Dockerfile.",
            "container_workdir": "Absolute path inside the container, such as /app.",
            "container_user": "Optional user or user:group, such as 1000:1000.",
            "container_init": "Forward signals and reap child processes inside the container.",
            "build_target": "Optional Dockerfile stage name (buildx --target).",
            "submodule_connections": "Optional credentials for private HTTPS Git submodules on other hosts.",
            "memory_mb": "Optional per-replica memory limit in MiB.",
            "cpu_millicores": "Optional per-replica CPU limit. 1000 is one core.",
            **HEALTH_HELP,
        }

    def __init__(self, *args, scope, kind, **kwargs):
        super().__init__(*args, **kwargs)
        self.scope = scope
        self.kind = kind
        self.instance.scope = scope
        self.fields["container_init"].widget.attrs.pop("class", None)
        choices = SourceConnection.objects.filter(kind=kind).defer("credential")
        if kind == SourceConnection.Kind.GIT:
            choices = choices.filter(Q(oauth_provider="") | ~Q(credential="") | Q(pk=self.instance.connection_id))
        self.fields["connection"].queryset = choices
        self.fields["connection"].required = not self.instance.engine
        self.oauth_accounts = {}
        submodule_choices = Q(oauth_provider="") | ~Q(credential="")
        if self.instance.pk:
            submodule_choices |= Q(pk__in=self.instance.submodule_connections.values("pk"))
        self.fields["submodule_connections"].queryset = SourceConnection.objects.filter(
            submodule_choices, kind=SourceConnection.Kind.GIT,
        ).defer("credential")
        if self.instance.engine:
            for key in SCHEDULING_FIELDS[2:]:
                self.fields.pop(key)
        if self.instance.pk:
            for field in HEALTH_FIELDS:
                self.fields.pop(field)
        if kind == SourceConnection.Kind.GIT:
            self.fields.pop("image")
            self.fields["build_registry"].queryset = SourceConnection.objects.filter(
                kind=SourceConnection.Kind.REGISTRY,
            ).defer("credential")
            self.fields["git_branch"].widget = forms.HiddenInput()
            self.oauth_accounts = dict(
                self.fields["connection"].queryset.exclude(oauth_provider="")
                .values_list("pk", "oauth_provider")
            )
        else:
            self.fields.pop("repository")
            self.fields.pop("revision")
            self.fields.pop("git_branch")
            self.fields.pop("build_registry")
            for field in BUILD_FIELDS:
                self.fields.pop(field)
        if self.instance.pk:
            self.fields["slug"].disabled = True
            if self.instance.engine:
                self.fields["image"].disabled = True
                self.fields["connection"].disabled = True
                self.fields["replicas"].disabled = True
                self.fields["port"].disabled = True
            self.initial["tags"] = ", ".join(self.instance.tags.values_list("name", flat=True))

    @property
    def docker_build_fields(self):
        return [self[name] for name in BUILD_FIELDS if name in self.fields]

    @property
    def docker_runtime_fields(self):
        return [self[name] for name in RUNTIME_FIELDS]

    @property
    def health_fields(self):
        return [self[name] for name in HEALTH_FIELDS if name in self.fields]

    @property
    def service_fields(self):
        source = ("connection", "repository", "revision", "git_branch", "build_registry", "slug", "port", "replicas")
        hidden = (*BUILD_FIELDS, *RUNTIME_FIELDS, *HEALTH_FIELDS,
                  *(source if self.kind == SourceConnection.Kind.GIT else ()))
        return [field for field in self if field.name not in hidden]

    def clean_container_user(self):
        value = self.cleaned_data["container_user"]
        if value and not USER.fullmatch(value):
            raise forms.ValidationError("Enter a user or a user:group using names or numeric IDs.")
        return value

    def clean_tags(self):
        tags = list(dict.fromkeys(t.strip().lower() for t in self.cleaned_data["tags"].split(",") if t.strip()))
        if len(tags) > 20 or any(not TAG.fullmatch(tag) for tag in tags):
            raise forms.ValidationError("Use up to 20 lowercase tags containing letters, numbers or hyphens.")
        return tags

    def save(self, commit=True):
        instance = super().save(commit=commit)
        if commit:
            instance.tags.set([Tag.objects.get_or_create(name=name)[0] for name in self.cleaned_data["tags"]])
        return instance

    def clean_slug(self):
        slug = self.cleaned_data["slug"]
        if self.scope.services.filter(slug=slug).exclude(pk=self.instance.pk).exists():
            raise forms.ValidationError("A service with this name already exists in this environment.")
        return slug

    def clean(self):
        values = super().clean()
        if self.instance.pk and self.instance.global_mode != values.get("global_mode", False) and self.instance.deployments.exists():
            self.add_error("global_mode", "Create a separate service to change the workload mode.")
        if values.get("global_mode") and (self.scope.max_cpu_millicores is not None or self.scope.max_memory_mb is not None):
            self.add_error("global_mode", "Global workloads require an environment without fixed CPU or memory quotas.")
        for key, error in scheduling_errors(values, bool(self.instance.engine)).items():
            self.add_error(key, error)
        for field, normalize in (
            ("build_context", relative_path), ("dockerfile", relative_path),
            ("container_workdir", runtime_directory),
        ):
            if values.get(field):
                try:
                    values[field] = normalize(values[field])
                except ValueError as exc:
                    self.add_error(field, str(exc))
        connection = values.get("connection")
        git = self.kind == SourceConnection.Kind.GIT
        field = "repository" if git else "image"
        if field in values:
            try:
                authority = (repository_host if git else image_host)(values[field])
                if connection and authority != connection.host:
                    self.add_error(field, f"The source host must match {connection.host}.")
            except ValueError as exc:
                self.add_error(field, str(exc))
        if git:
            if connection and connection.oauth_provider:
                if not self.errors.get("repository") and not self.errors.get("git_branch"):
                    try:
                        values["revision"] = git_oauth.resolve_branch(
                            connection, values.get("repository", ""), values.get("git_branch", ""),
                        )
                    except git_oauth.GitProviderError as exc:
                        self.add_error("git_branch", str(exc))
            else:
                values["git_branch"] = ""
                if not re.fullmatch(r"[a-fA-F0-9]{40}", values.get("revision", "")):
                    self.add_error("revision", "Use a full 40-character Git commit.")
            target = values.get("build_target", "")
            if target and not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", target):
                self.add_error("build_target", "Enter a Dockerfile stage name.")
            hosts = [item.host for item in values.get("submodule_connections", [])]
            if len(hosts) != len(set(hosts)) or (connection and connection.host in hosts):
                self.add_error("submodule_connections", "Choose at most one connection per additional Git host.")
        return values
