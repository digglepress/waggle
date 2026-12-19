"""Remove a managed application and its named volumes from current Swarm nodes."""

import re
import shlex
import time
from contextlib import ExitStack

from apps.core.orchestration import get_orchestrator
from apps.deployments.models import Application, Deployment
from apps.deployments.services import DeploymentError, owned_service, service_name
from apps.servers.models import Server
from apps.servers.services import build_executor
from orchestrator.errors import OrchestratorError, ServiceNotFound

VOLUME_NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*")
NODE_CHECK = 'set -eu; test "$(docker info --format "{{.Swarm.NodeID}}")" = "$1"; shift'
REMOVE_VOLUMES = NODE_CHECK + """
volumes=$(docker volume ls --format '{{.Name}}')
for volume do
    if grep -Fxq -- "$volume" <<< "$volumes"; then
        docker volume rm -- "$volume" || exit 1
    fi
done
"""


def deletion_volumes(app):
    """Include named mounts from configurations that may previously have been deployed."""
    mounts = list(app.volumes)
    for spec in app.deployments.exclude(operation=Deployment.Operation.DELETE).values_list("spec", flat=True).iterator():
        mounts.extend(spec.get("volumes", []))
    prefix = service_name(app) + "-"
    names = {
        prefix + mount["name"] for mount in mounts
        if mount.get("name") and (mount.get("schema") != 1 or mount.get("type") == "volume")
    }
    if any(not VOLUME_NAME.fullmatch(name) for name in names):
        raise DeploymentError("One of the service's volumes has an invalid name.")
    if names and app.legacy_service_name:
        other_prefixes = [
            service_name(other) + "-"
            for other in Application.objects.filter(legacy_service_name=True).exclude(pk=app.pk)
        ]
        if any(name.startswith(other_prefix) for name in names for other_prefix in other_prefixes):
            raise DeploymentError("A legacy volume name overlaps another service. Review the volume ownership first.")
    return sorted(names)


def _node_command(executor, script, node_id, names=()):
    return executor.run(
        shlex.join(["bash", "-c", script, "bumblecd-volume-cleanup", node_id, *names]),
        check=False, timeout=15,
    )


def delete_service(job, *, log, on_removed=None):
    app = job.application
    if app.job_runs.filter(finished_at=None).exists():
        raise DeploymentError("Wait for active jobs to finish or cancel them first.")
    if app.bucket_connections.exists() or app.consumers.exists():
        raise DeploymentError('Disconnect dependent services or backup connections first.')
    if app.database_engine:
        raise DeploymentError("Database resources are protected from service deletion.")
    names = job.spec["delete_volumes"]
    if names is not None and names != deletion_volumes(app):
        raise DeploymentError("The volume list changed. Review it and confirm deletion again.")

    orchestrator = get_orchestrator()
    service = owned_service(orchestrator, app)
    with ExitStack() as stack:
        remotes = []
        if names:
            swarm = orchestrator.swarm_info()
            if not swarm or not swarm.control_available:
                raise DeploymentError("Volume cleanup requires a Swarm manager.")
            servers = {
                item.swarm_node_id: item for item in Server.objects.filter(
                    cluster_id=swarm.cluster_id, is_local=False,
                ).select_related("ssh_key")
            }
            for node in orchestrator.list_nodes():
                if node.id == swarm.node_id:
                    continue
                server = servers.get(node.id)
                if not node.is_ready or not server or not server.ssh_key_id or not server.ssh_host_key:
                    raise DeploymentError(f"Volume cleanup requires pinned SSH access to {node.hostname}.")
                try:
                    executor = stack.enter_context(build_executor(server))
                    if not _node_command(executor, NODE_CHECK, node.id).ok:
                        raise ConnectionError
                except (OSError, RuntimeError) as exc:
                    raise DeploymentError(f"Could not verify Docker access on {node.hostname}.") from exc
                remotes.append((node, executor))

        if service:
            orchestrator.remove_service(service.id)
            log("Swarm service removed.")
        if on_removed:
            on_removed()
        if names:
            # Docker may briefly retain a stopped task's container. Retry without
            # forcing removal, so volumes still mounted by another service are safe.
            for name in names:
                for attempt in range(5):
                    try:
                        orchestrator.remove_volume(name)
                    except ServiceNotFound:
                        break
                    except OrchestratorError:
                        if attempt == 4:
                            raise
                        time.sleep(2)
                    else:
                        break
            for node, executor in remotes:
                for attempt in range(5):
                    if _node_command(executor, REMOVE_VOLUMES, node.id, names).ok:
                        break
                    if attempt == 4:
                        raise DeploymentError(f"Volume cleanup failed on {node.hostname}. Check for containers using the volumes and retry deletion.")
                    time.sleep(2)
            log("Named volumes removed from the current Swarm nodes.")
    # Keep the application and deletion job available for retries until all
    # requested Docker operations have completed.
    app.delete()
