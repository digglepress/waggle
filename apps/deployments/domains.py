import re

from django import forms
from django.conf import settings
from django.http import HttpResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET

from apps.deployments.models import ServiceDomain

LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
HOSTNAME = re.compile(rf"(?:{LABEL}\.)+{LABEL}")
HOST_RULE = re.compile(r"Host\(`([a-z0-9.-]+)`\)", re.IGNORECASE)
ROUTE_PATH = re.compile(r"/[a-zA-Z0-9._~/-]*")
MAX_DOMAINS = 20


class DomainError(ValueError):
    pass


def normalize_hostname(value):
    if not isinstance(value, str):
        raise DomainError("A hostname must be text.")
    hostname = value.strip().lower().removesuffix(".")
    if len(hostname) > 253 or not HOSTNAME.fullmatch(hostname):
        raise DomainError("Enter DNS hostnames without a scheme, port, path, or wildcard.")
    return hostname


@never_cache
@require_GET
def allow_certificate(request):
    if not settings.CADDY_EDGE or request.get_host().split(":", 1)[0] != "127.0.0.1":
        return HttpResponse(status=404)
    try:
        hostname = normalize_hostname(request.GET.get("domain"))
    except DomainError:
        return HttpResponse(status=404)
    allowed = ServiceDomain.objects.filter(hostname=hostname).exists()
    return HttpResponse(status=204 if allowed else 404)


def requested_domains(values):
    """New snapshots use a list; older deployment history saved one hostname."""
    candidates = values.get("domains")
    if candidates is None:
        candidates = [values["domain"]] if values.get("domain") else []
    if not isinstance(candidates, list) or len(candidates) > MAX_DOMAINS:
        raise DomainError(f"Use at most {MAX_DOMAINS} domains per service.")
    return list(dict.fromkeys(normalize_hostname(candidate) for candidate in candidates))


def domain_path(value):
    if not isinstance(value, str) or len(value) > 200 or (value and not ROUTE_PATH.fullmatch(value)):
        raise DomainError("Enter a path prefix such as /api/v3 without a query or fragment.")
    return value.rstrip("/")


def domain_options(domains):
    return {
        item.hostname: {"port": item.target_port, "path": item.path_prefix}
        for item in domains if item.target_port or item.path_prefix
    }


def service_hostnames(labels):
    if labels.get("bumblecd.domains"):
        names = labels["bumblecd.domains"].split(",")
    else:
        names = [
            hostname for key, value in labels.items()
            if key.startswith("traefik.http.routers.") and key.endswith(".rule")
            for hostname in HOST_RULE.findall(value)
        ]
    return {name.lower() for name in names if HOSTNAME.fullmatch(name.lower())}


def service_tls_enabled(labels):
    return any(
        key.startswith("traefik.http.routers.") and key.endswith(".tls") and value.lower() == "true"
        for key, value in labels.items()
    )


def validate_routing(orchestrator, app, domains):
    if not domains:
        return
    assigned = set(app.domains.filter(hostname__in=domains).values_list("hostname", flat=True))
    unassigned = sorted(set(domains) - assigned)
    if unassigned:
        raise DomainError(f"Assign {', '.join(unassigned)} to this service in Domains before deploying or rolling back.")
    for service in orchestrator.list_services():
        if service.labels.get("bumblecd.app-id") == str(app.pk):
            continue
        active = sorted(set(domains) & service_hostnames(service.labels))
        if active:
            raise DomainError(f"{', '.join(active)} is still routed by {service.name}. Remove the domain there and redeploy first.")


class DomainForm(forms.ModelForm):
    hostname = forms.CharField(
        max_length=254, label="Hostname",
        widget=forms.TextInput(attrs={"class": "input", "spellcheck": "false",
                                      "placeholder": "api.example.org"}),
    )
    target_port = forms.IntegerField(required=False, min_value=1, max_value=65535, label="Container port",
                                     widget=forms.NumberInput(attrs={"class": "input"}))
    path_prefix = forms.CharField(required=False, max_length=200, label="Path prefix",
                                  widget=forms.TextInput(attrs={"class": "input", "placeholder": "/api/v3"}))

    class Meta:
        model = ServiceDomain
        fields = ["hostname", "target_port", "path_prefix"]

    def clean(self):
        from .resources.runtime import check_storage_route
        data=super().clean()
        try:
            check_storage_route(self.app, data.get("target_port") or self.app.port, data.get("path_prefix"))
        except ValueError as exc:
            raise forms.ValidationError(str(exc)) from exc
        return data

    def clean_path_prefix(self):
        try:
            return domain_path(self.cleaned_data["path_prefix"])
        except DomainError as exc:
            raise forms.ValidationError(str(exc)) from exc

    def __init__(self, *args, app, **kwargs):
        self.app = app
        super().__init__(*args, **kwargs)
        self.instance.application = app

    def clean_hostname(self):
        try:
            hostname = normalize_hostname(self.cleaned_data["hostname"])
        except DomainError as exc:
            raise forms.ValidationError(str(exc)) from exc
        if ServiceDomain.objects.filter(hostname=hostname).exclude(pk=self.instance.pk).exists():
            raise forms.ValidationError(f"{hostname} is already assigned to a service.")
        if self.app.pk and self.instance.pk is None and self.app.domains.count() >= MAX_DOMAINS:
            raise forms.ValidationError(f"Use at most {MAX_DOMAINS} domains per service.")
        return hostname
