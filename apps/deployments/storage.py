"""Owner-managed volumes. Only copy offline data and never overwrite a volume."""

import hashlib
import os
import re
import shlex
import shutil
import subprocess
import uuid
from pathlib import Path

import paramiko
from django.conf import settings
from django.db import transaction
from django.shortcuts import get_object_or_404

from apps.core.locks import operation_lock
from apps.core.orchestration import get_orchestrator
from apps.servers.models import Server
from config.huey import huey
from provisioning.ssh import load_private_key

from .models import ACTIVE_DEPLOYMENT_STATES, Application, StorageVolume
from .scheduling import PolicyError, check_quota, lock_scope
from .shared import path_valid
from .terminal import PinnedHostKey


def docker(node, *args, source=None, destination=None):
    swarm = get_orchestrator().swarm_info()
    if not swarm or not swarm.control_available:
        raise PolicyError("A Swarm manager is required.")
    if swarm.node_id == node:
        result = subprocess.run(
            ["docker", *args],
            check=True,
            timeout=3600,
            stdin=source or subprocess.DEVNULL,
            stdout=destination or subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        return result.stdout
    server = Server.objects.filter(
        cluster_id=swarm.cluster_id, swarm_node_id=node, is_local=False, ssh_key__isnull=False
    ).first()
    if not server or not server.ssh_host_key:
        raise PolicyError("The worker needs a pinned administrative SSH connection.")
    with paramiko.SSHClient() as client:
        client.set_missing_host_key_policy(PinnedHostKey(server.ssh_host_key))
        client.connect(
            server.address,
            port=server.ssh_port,
            username=server.ssh_user,
            pkey=load_private_key(server.ssh_key.private_key),
            allow_agent=False,
            look_for_keys=False,
            timeout=8,
            auth_timeout=8,
            banner_timeout=8,
        )
        prefix = [] if server.ssh_user == "root" else ["sudo", "-n"]
        stdin, stdout, _ = client.exec_command(
            shlex.join([*prefix, "docker", *args]) + " 2>/dev/null", timeout=300
        )
        if source:
            shutil.copyfileobj(source, stdin)
            stdin.flush()
        stdin.channel.shutdown_write()
        if destination:
            shutil.copyfileobj(stdout, destination)
            result = None
        else:
            result = stdout.read()
        if stdout.channel.recv_exit_status() != 0:
            raise PolicyError("The remote volume operation failed.")
        return result


def verify(node):
    if docker(node, "info", "--format", "{{.Swarm.NodeID}}").decode().strip() != node:
        raise PolicyError("The Docker node identity changed.")


def provision(node, driver):
    verify(node)
    # Only the operator may define driver options. Never accept them from a form.
    if driver not in settings.VOLUME_DRIVERS:
        raise PolicyError("Select an installed storage driver.")
    source = f"{settings.OBJECT_PREFIX}-volume-{uuid.uuid4().hex}"
    profile = settings.VOLUME_PROFILES.get(driver, {})
    plugin = profile.get("driver", driver)
    options = profile.get("options", {})
    if (
        plugin == "local"
        and options
        and (
            options.get("type") not in {"nfs", "nfs4"}
            or "{volume}" not in options.get("device", "")
        )
    ):
        raise PolicyError("NFS profiles require a separate export directory per volume.")
    flags = []
    for key, value in options.items():
        flags.extend(["--opt", key + "=" + value.replace("{volume}", source)])
    docker(
        node,
        "volume",
        "create",
        "--driver",
        plugin,
        *flags,
        "--label",
        "bumblecd.volume=" + source,
        source,
    )
    return source


def verify_volume(node, name):
    verify(node)
    lookup = '{{or (index .Labels "bumblecd.volume") (index .Labels "waggle.volume")}}'
    label = docker(node, "volume", "inspect", "--format", lookup, name)
    if label.decode().strip() != name:
        raise PolicyError("Volume ownership could not be verified.")


def helper(node, name, *args, source=None, destination=None):
    verify_volume(node, name)
    mount = f"type=volume,source={name},target=/data,volume-nocopy"
    return docker(
        node,
        "run",
        "--rm",
        "--network",
        "none",
        "--read-only",
        "-i",
        "--mount",
        mount if source else mount + ",readonly",
        "alpine:3.22",
        *args,
        source=source,
        destination=destination,
    )


def archive_path(row):
    root = Path(settings.DATA_DIR) / "volume-archives"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    return root / (row.token.hex + ".tgz")


def digest(stream):
    stream.seek(0)
    result = hashlib.file_digest(stream, "sha256").hexdigest()
    stream.seek(0)
    return result


def archive(volume):
    row = volume.archives.model(volume=volume)
    path = archive_path(row)
    with os.fdopen(
        os.open(path, os.O_CREAT | os.O_EXCL | os.O_RDWR | getattr(os, "O_BINARY", 0), 0o600), "w+b"
    ) as stream:
        helper(
            volume.node, volume.source, "tar", "-czf", "-", "-C", "/data", ".", destination=stream
        )
        stream.flush()
        row.size = os.fstat(stream.fileno()).st_size
        row.checksum = digest(stream)
        row.save()
    return row


def clone(row, node, driver):
    with archive_path(row).open("rb") as stream:
        if digest(stream) != row.checksum:
            raise PolicyError("Archive checksum mismatch.")
        name = provision(node, driver)
        helper(node, name, "tar", "-xzf", "-", "-C", "/data", source=stream)
        return name


def offline(app):
    scope = lock_scope(app.scope_id)
    runtime = getattr(app, "runtime", None)
    if (
        (runtime and runtime.applied_id and not runtime.stopped)
        or (not runtime and app.deployments.filter(state="submitted").exists())
        or app.deployments.filter(state__in=ACTIVE_DEPLOYMENT_STATES).exists()
        or app.rollouts.filter(finished=False).exists()
        or app.job_runs.filter(finished_at=None).exists()
    ):
        raise PolicyError("Stop the service and finish active operations first.")
    return scope


@huey.task()
def transfer(pk, action, generation, node, name, archive_id):
    with operation_lock(f"storage-{pk}"):
        volume = StorageVolume.objects.get(pk=pk)
        if volume.generation != generation or volume.state != action:
            return
        try:
            if action == "create":
                volume.source = provision(volume.node, volume.driver)
            elif action == "measure":
                volume.usage_bytes = (
                    int(helper(volume.node, volume.source, "du", "-sk", "/data").split()[0]) * 1024
                )
            elif action == "restore":
                row = volume.archives.get(pk=archive_id)
                StorageVolume.objects.create(
                    name=name,
                    node=node,
                    driver=volume.driver,
                    source=clone(row, node, volume.driver),
                )
            else:
                row = archive(volume)
                if action == "migrate":
                    new_source = clone(row, node, volume.driver)
                    with transaction.atomic():
                        previous = dict(
                            source=volume.source, node=volume.node, driver=volume.driver
                        )
                        volume.source, volume.node = new_source, node
                        volume.generation += 1
                        volume.save(update_fields=["source", "node", "generation"])
                        StorageVolume.objects.create(name=name, **previous)
            volume.state = "available"
            volume.save(update_fields=["source", "usage_bytes", "state", "updated_at"])
        except Exception:
            StorageVolume.objects.filter(pk=pk).update(state="failed")
            raise


def valid_name(name):
    if (
        not re.fullmatch("[a-z0-9][a-z0-9-]{0,59}", name)
        or StorageVolume.objects.filter(name=name).exists()
    ):
        raise PolicyError("Choose a unique lowercase volume name.")


@transaction.atomic
def change(data):
    action = data["action"]
    name, node = data.get("name", ""), data.get("node", "")
    if action in ("create", "restore", "migrate"):
        valid_name(name)
        if not node or not any(
            n.id == node and n.is_ready for n in get_orchestrator().list_nodes()
        ):
            raise PolicyError("Select a ready node.")
    if action == "create":
        driver = data.get("driver", "local")
        if driver not in settings.VOLUME_DRIVERS:
            raise PolicyError("Unknown storage driver.")
        volume = StorageVolume.objects.create(
            name=name, node=node, driver=driver, source="pending-" + uuid.uuid4().hex
        )
    else:
        volume = get_object_or_404(StorageVolume.objects.select_for_update(), pk=data["id"])
        if volume.generation != data["generation"] or volume.state not in ("available", "failed"):
            raise PolicyError("Volume changed or busy. Refresh the page.")
        if volume.source.startswith("pending-"):
            if action != "retry":
                raise PolicyError("Retry provisioning first.")
            action = "create"
        if action == "retry":
            raise PolicyError("Repeat the failed operation instead.")
        if volume.service_id and action not in ("measure", "restore"):
            offline(volume.service)
    if action in ("attach", "detach"):
        if action == "attach":
            app = get_object_or_404(
                Application, pk=data["service"], template_key="", database_engine=""
            )
            scope = offline(app)
            target = data["target"]
            if (
                volume.service_id
                or app.global_mode
                or app.replicas != 1
                or app.storage.exclude(node=volume.node).exists()
                or not path_valid(target)
                or app.storage.filter(target=target).exists()
                or any(m.get("target") == target for m in app.volumes)
            ):
                raise PolicyError(
                    "Select an unused path on a single-replica service on the same node."
                )
            volume.service, volume.target = app, target
        else:
            volume.service, volume.target = None, ""
        volume.generation += 1
        volume.save()
        if action == "attach":
            check_quota(scope)
        return "Attachment updated. Deploy the service to use the new configuration."
    if action == "migrate" and (
        node == volume.node
        or (volume.service_id and volume.service.storage.exclude(pk=volume.pk).exists())
    ):
        raise PolicyError("Choose another node and detach other volumes before moving.")
    if action == "restore":
        get_object_or_404(volume.archives, pk=data["archive"])
    if action not in ("create", "restore", "measure", "snapshot", "migrate"):
        raise PolicyError("Unknown volume operation.")
    volume.state = action
    volume.save()

    def enqueue():
        try:
            transfer(volume.pk, action, volume.generation, node, name, data.get("archive"))
        except Exception:
            StorageVolume.objects.filter(pk=volume.pk, state=action).update(state="failed")

    transaction.on_commit(enqueue)
    return "Volume operation queued. Refresh to check progress."
