"""Release discovery and the request channel to the host upgrade service."""

import os
import re
import tempfile
from http.client import HTTPException
from pathlib import Path
from urllib.request import urlopen

from django import forms
from django.contrib import messages
from django.contrib.auth.decorators import login_required
from django.core.cache import cache
from django.core.exceptions import PermissionDenied
from django.shortcuts import redirect, render
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_http_methods

from apps.core.management_panels import form_schema, panel_response
from apps.deployments.domains import DomainError, normalize_hostname

from . import audit
from .models import DeploymentPolicy
from .version import BUILD_TAG, RELEASE_TAG

BRIDGE = Path("/run/waggle-upgrade")
RELEASES = "https://github.com/digglepress/waggle/releases"
RELEASE_METADATA = RELEASES + "/latest/download/waggle-release.env"
IMAGE = re.compile(r"ghcr\.io/digglepress/waggle@(sha256:[a-f0-9]{64})")


class ControlPlaneSettingsForm(forms.Form):
    domain = forms.CharField(max_length=254, label="Dashboard hostname or IPv4 address",
                             widget=forms.TextInput(attrs={"class": "input"}))
    public = forms.BooleanField(required=False, label="Publish the dashboard’s Docker port on all interfaces")
    web_memory = forms.IntegerField(min_value=256, max_value=32768, label="Web container memory limit (MiB)",
                                   widget=forms.NumberInput(attrs={"class": "input"}))

    def clean_domain(self):
        try:
            return normalize_hostname(self.cleaned_data["domain"])
        except DomainError as exc:
            raise forms.ValidationError(str(exc)) from exc


class DeploymentPolicyForm(forms.Form):
    convergence_timeout = forms.IntegerField(min_value=10, max_value=3600, label="Convergence timeout (seconds)")
    pull_timeout = forms.IntegerField(min_value=10, max_value=14400, label="Image pull timeout (seconds)")
    progress_interval = forms.IntegerField(min_value=1, max_value=300, label="Progress log interval (seconds)")
    auto_rollback = forms.BooleanField(required=False, label="Roll back failed service updates automatically")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        for name in ("convergence_timeout", "pull_timeout", "progress_interval"):
            self.fields[name].widget.attrs["class"] = "input"


def host_settings():
    try:
        domain, public, memory = (BRIDGE / "status" / "settings").read_text().split()
        return {"domain": domain, "public": public == "1", "web_memory": int(memory.removesuffix("m"))}
    except (OSError, ValueError):
        return None


def release_order(tag):
    match = RELEASE_TAG.fullmatch(tag)
    return tuple(map(int, match.groups())) if match else None


def latest_release():
    cached = cache.get("control-plane-release")
    if cached is not None:
        return cached
    try:
        with urlopen(RELEASE_METADATA, timeout=5) as response:
            raw = response.read(8193)
        if len(raw) > 8192:
            raise ValueError("release metadata is too large")
        metadata = dict(line.split("=", 1) for line in raw.decode().splitlines() if "=" in line)
        tag = metadata.get("WAGGLE_VERSION", "")
        image = IMAGE.fullmatch(metadata.get("WAGGLE_IMAGE", ""))
        if not release_order(tag) or not image or image[1] != metadata.get("WAGGLE_IMAGE_DIGEST"):
            raise ValueError("invalid release metadata")
    except (HTTPException, OSError, ValueError):
        cache.set("control-plane-release", "", 30)
        return ""
    cache.set("control-plane-release", tag, 60)
    return tag


def upgrade_status():
    try:
        fields = (BRIDGE / "status" / "state").read_text().split(maxsplit=1)
    except OSError:
        return "unavailable", ""
    phase = fields[0] if fields else "unavailable"
    tag = fields[1].strip() if len(fields) == 2 else ""
    requests = BRIDGE / "requests"
    if not requests.is_dir() or phase not in {"idle", "running", "succeeded", "failed"}:
        return "unavailable", ""
    if phase != "running" and (requests / "pending").exists():
        return "queued", ""
    return phase, tag


def queue_upgrade(tag):
    requests = BRIDGE / "requests"
    # Publish the complete request atomically, with one winner on concurrent submissions.
    handle = tempfile.NamedTemporaryFile(dir=requests, delete=False)
    staged = Path(handle.name)
    try:
        with handle:
            handle.write(tag.encode("ascii") + b"\n")
        os.link(staged, requests / "pending")
    finally:
        staged.unlink(missing_ok=True)


@login_required
@never_cache
@require_http_methods(["GET", "POST"])
def upgrade(request):
    if not request.user.is_superuser:
        raise PermissionDenied
    phase, target = upgrade_status()
    busy = phase in {"queued", "running"}
    current_settings = host_settings()
    settings_form = ControlPlaneSettingsForm(initial=current_settings) if current_settings else None
    policy = DeploymentPolicy.current()
    policy_form = DeploymentPolicyForm(initial={name: getattr(policy, name) for name in DeploymentPolicyForm.base_fields})
    installed = release_order(BUILD_TAG)
    available = latest_release() if not busy and installed else ""
    candidate = release_order(available)
    newer = bool(installed and candidate and candidate > installed)
    can_upgrade = newer and not busy and phase != "unavailable"

    if request.method == "POST":
        action = request.POST.get("action")
        if action == "deployment_policy":
            policy_form = DeploymentPolicyForm(request.POST)
            if policy_form.is_valid():
                DeploymentPolicy.objects.update_or_create(pk=1, defaults=policy_form.cleaned_data)
                audit.record(request, "control_plane.deployment_policy_saved", detail=policy_form.cleaned_data)
                messages.success(request, "Deployment policy saved.")
                return redirect("core:upgrade")
        elif action == "settings":
            if busy or phase == "unavailable" or settings_form is None:
                messages.error(request, "The host service cannot apply settings right now.")
                return redirect("core:upgrade")
            settings_form = ControlPlaneSettingsForm(request.POST)
            if settings_form.is_valid():
                values = settings_form.cleaned_data
                if values == current_settings:
                    return redirect("core:upgrade")
                try:
                    queue_upgrade(f"settings {values['domain']} {int(values['public'])} {values['web_memory']}")
                except OSError:
                    messages.error(request, "The host service could not accept the settings change.")
                else:
                    audit.record(request, "control_plane.settings_requested", detail=values)
                    messages.success(request, "Settings queued. The dashboard may briefly disconnect.")
                return redirect("core:upgrade")
        elif not can_upgrade or request.POST.get("version") != available:
            messages.error(request, "This upgrade is no longer available. Check the current status.")
        else:
            try:
                queue_upgrade(available)
            except FileExistsError:
                messages.info(request, "An upgrade is already queued.")
            except OSError:
                messages.error(request, "The upgrade service could not accept the request.")
            else:
                audit.record(request, "control_plane.upgrade_requested", detail={"version": available})
        if action not in {"settings", "deployment_policy"}:
            return redirect("core:upgrade")

    if getattr(request, "management_panel", False):
        return panel_response("Control plane", sections=[
            form_schema(settings_form, submit="Save control-plane settings", fixed={"action": "settings"}),
            form_schema(policy_form, submit="Save deployment policy", fixed={"action": "deployment_policy"}),
        ], rows=[{"title": "Upgrade status", "detail": f"{phase} {target or ''}".strip()}],
            links=[{"label": "Release notes", "href": f"{RELEASES}/tag/{available}" if available else RELEASES}],
            extra={"note": f"Installed version {BUILD_TAG}" if installed else "Development build",
                   "action": {"label": f"Upgrade to {available}", "fields": {"version": available}}
                   if can_upgrade else None},
            invalid=bool(request.method == "POST"))
    return render(request, "core/upgrade.html", {
        "build_tag": BUILD_TAG if installed else "",
        "available": available,
        "release_url": f"{RELEASES}/tag/{available}" if available else RELEASES,
        "newer": newer,
        "can_upgrade": can_upgrade,
        "phase": phase,
        "target": target,
        "busy": busy,
        "settings_form": settings_form,
        "policy_form": policy_form,
    })
