"""Publish only verified, ready Swarm tasks to Traefik's private file provider."""

import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile

from django.conf import settings

from .probes import ready, task_address


def gated(values):
    checks = values.get("probes") or {}
    return bool(checks.keys() & {"startup", "readiness"})


def endpoints(labels):
    # Labels here are from the applied BumbleCD spec, never operator-provided URLs.
    for label, name in labels.items():
        if (
            label.startswith("traefik.http.routers.")
            and label.endswith(".service")
            and name.endswith("@file")
        ):
            route = label.removeprefix("traefik.http.routers.").removesuffix(".service")
            yield (
                name.removesuffix("@file"),
                labels[f"traefik.http.services.{route}.loadbalancer.server.port"],
            )


def publish(app_id, labels, tasks, replicas):
    if not settings.READINESS_DIR:
        return
    path = Path(settings.READINESS_DIR) / f"service-{app_id}.yml"
    routes = dict(endpoints(labels))
    if not routes:
        path.unlink(missing_ok=True)
        return
    addresses = sorted(
        {
            address
            for task in tasks
            if task.id in replicas and ready(replicas[task.id]) and (address := task_address(task, labels.get("bumblecd.environment-network")))
        }
    )
    config = {
        "http": {
            "services": {
                route: {
                    "loadBalancer": {
                        "servers": [{"url": f"http://{ip}:{port}"} for ip in addresses]
                    }
                }
                for route, port in routes.items()
            }
        }
    }
    # JSON is a YAML subset. Traefik watches YAML/TOML file extensions only.
    rendered = json.dumps(config, sort_keys=True)
    write_route(path, rendered)


def write_route(path, rendered):
    if path.exists() and path.read_text(encoding="utf-8") == rendered:
        return
    with NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8") as tmp:
        tmp.write(rendered)
    try:
        os.chmod(tmp.name, 0o644)
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def mirror_routes():
    """Publish local file notifications even when shared storage does not send them."""
    shared = Path(settings.READINESS_DIR)
    local = Path(settings.LOCAL_ROUTES_DIR)
    if not settings.READINESS_DIR or not settings.LOCAL_ROUTES_DIR or shared.samefile(local):
        return
    managed = re.compile(r"(?:service|preview)-[0-9]+\.yml")
    # iterdir propagates I/O failures. Never withdraw all routes on a failed read.
    sources = {p.name: p for p in shared.iterdir() if managed.fullmatch(p.name)}
    for name, source in sources.items():
        if source.is_symlink():
            continue
        write_route(local / name, source.read_text(encoding="utf-8"))
    for target in local.iterdir():
        if managed.fullmatch(target.name) and target.name not in sources:
            target.unlink(missing_ok=True)


def retain_applied(app_id, applied_id):
    """Withdraw a failed rollout without removing a still-live earlier revision."""
    if not settings.READINESS_DIR:
        return
    path = Path(settings.READINESS_DIR) / f"service-{app_id}.yml"
    if not path.exists():
        return
    routes = json.loads(path.read_text(encoding="utf-8"))["http"]["services"]
    if not applied_id or any(not name.endswith(f"-ready-{applied_id}") for name in routes):
        path.unlink(missing_ok=True)


def prune(active):
    if settings.READINESS_DIR:
        for path in Path(settings.READINESS_DIR).glob("service-*.yml"):
            match = re.fullmatch(r"service-(\d+)\.yml", path.name)
            if match and int(match[1]) not in active:
                path.unlink(missing_ok=True)
