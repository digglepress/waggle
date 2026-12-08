"""Release discovery and the request channel to the host upgrade service."""

import os
import re
import tempfile
from http.client import HTTPException
from pathlib import Path
from urllib.request import urlopen

from django.contrib import messages
from django.contrib.auth.decorators import login_required
from django.core.cache import cache
from django.core.exceptions import PermissionDenied
from django.shortcuts import redirect, render
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_http_methods

from . import audit
from .version import BUILD_TAG, RELEASE_TAG

BRIDGE = Path("/run/waggle-upgrade")
RELEASES = "https://github.com/digglepress/waggle/releases"
RELEASE_METADATA = RELEASES + "/latest/download/waggle-release.env"
IMAGE = re.compile(r"ghcr\.io/digglepress/waggle@(sha256:[a-f0-9]{64})")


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
    installed = release_order(BUILD_TAG)
    available = latest_release() if not busy and installed else ""
    candidate = release_order(available)
    newer = bool(installed and candidate and candidate > installed)
    can_upgrade = newer and not busy and phase != "unavailable"

    if request.method == "POST":
        if not can_upgrade or request.POST.get("version") != available:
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
        return redirect("core:upgrade")

    return render(request, "core/upgrade.html", {
        "build_tag": BUILD_TAG if installed else "",
        "available": available,
        "release_url": f"{RELEASES}/tag/{available}" if available else RELEASES,
        "newer": newer,
        "can_upgrade": can_upgrade,
        "phase": phase,
        "target": target,
        "busy": busy,
    })
