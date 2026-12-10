import re

from django import forms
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
from apps.deployments.models import Application, Environment, Project, SourceConnection, Tag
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
HEALTH_FIELDS = ("healthcheck", *HEALTH_DEFAULTS)
HEALTH_LABELS = {
    "healthcheck": "Health check command",
    "health_interval": "Interval (seconds)",
    "health_timeout": "Timeout (seconds)",
    "health_start_period": "Startup grace period (seconds)",
    "health_retries": "Retries",
}
HEALTH_HELP = {"healthcheck": "Optional shell command run inside the container. Exit code 0 means healthy."}


class HealthcheckFields:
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
        return Project.objects.create(**values)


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


class HealthcheckForm(StyledForm, HealthcheckFields, forms.ModelForm):
    class Meta:
        model = Application
        fields = HEALTH_FIELDS
        labels = HEALTH_LABELS
        help_texts = HEALTH_HELP


class ApplicationForm(StyledForm, HealthcheckFields, forms.ModelForm):
    tags = forms.CharField(required=False, max_length=800, help_text="Comma-separated tags.")
    container_command = ArgumentField(
        label="Command", required=False,
        help_text="Overrides image CMD. Example: npm start or [\"npm\", \"start\"].",
    )
    container_entrypoint = ArgumentField(
        label="Entrypoint", required=False,
        help_text="Overrides image ENTRYPOINT. Example: /usr/local/bin/entrypoint.sh.",
    )

    class Meta:
        model = Application
        fields = (
            "slug", "connection", "image", "repository", "revision", "git_branch", "build_registry", "port", "replicas",
            *BUILD_FIELDS, *RUNTIME_FIELDS, "memory_mb", "cpu_millicores", *HEALTH_FIELDS,
        )
        labels = {
            "slug": "Service name", "connection": "Source connection", "image": "Image reference",
            "build_registry": "Build registry",
            "build_context": "Build directory", "dockerfile": "Dockerfile path",
            "container_workdir": "Container working directory", "container_user": "Container user",
            "container_init": "Run an init process",
            **HEALTH_LABELS,
        }
        help_texts = {
            "image": "Image reference such as nginx:1.27 or ghcr.io/org/api:latest.",
            "repository": "HTTPS Git URL ending in .git.",
            "revision": "Full 40-character Git commit.",
            "build_registry": "Registry where Waggle pushes this service’s built image.",
            "build_context": "Path from the repository root. Blank uses the root.",
            "dockerfile": "Path from the build directory. Blank uses Dockerfile.",
            "container_workdir": "Absolute runtime directory, such as /app. Blank uses the image default.",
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
        self.fields["connection"].required = not self.instance.database_engine
        self.oauth_accounts = {}
        submodule_choices = Q(oauth_provider="") | ~Q(credential="")
        if self.instance.pk:
            submodule_choices |= Q(pk__in=self.instance.submodule_connections.values("pk"))
        self.fields["submodule_connections"].queryset = SourceConnection.objects.filter(
            submodule_choices, kind=SourceConnection.Kind.GIT,
        ).defer("credential")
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
            if self.instance.database_engine:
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
