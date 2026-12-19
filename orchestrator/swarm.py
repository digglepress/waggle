"""Docker Swarm implementation of the orchestrator interface.

Everything that knows about ``docker-py`` lives here. The only SDK quirks that
leak out are the ones we deliberately normalise (see ``rollback_service``).

A note on why the low-level API is used for services: ``docker-py``'s
high-level ``services.create`` silently drops fields it does not know about,
and we need full control over the task template. The low-level calls are thin
wrappers over ``POST /services/create`` and ``POST /services/{id}/update``.
"""

from __future__ import annotations

import functools
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager

import docker
import requests
from docker.errors import APIError, DockerException, NotFound

from .base import Orchestrator
from .convert import create_kwargs, update_kwargs
from .errors import OrchestratorError, OrchestratorUnavailable, ServiceNotFound
from .spec import ServiceSpec
from .types import (
    NetworkInfo,
    NodeInfo,
    ServiceInfo,
    SwarmInfo,
    TaskInfo,
)

_MANAGED_LABEL = {"bumblecd.managed": "true"}
# The worker pool and controller can attach the same management containers
# concurrently. Keep a bounded set of locks shared by all SDK clients.
_OVERLAY_LOCKS = tuple(threading.Lock() for _ in range(64))


def _service_labels(spec: dict) -> dict[str, str]:
    """Expose one set of labels to access checks, rollbacks and reconciliation."""
    labels = dict(spec.get("Labels") or {})
    for key in list(labels):
        if key.startswith("waggle."):
            labels.setdefault("bumblecd." + key.removeprefix("waggle."), labels.pop(key))
    return labels


def _explain(exc: Exception) -> str:
    explanation = getattr(exc, "explanation", None)
    if isinstance(explanation, bytes):
        explanation = explanation.decode("utf-8", "replace")
    return (explanation or str(exc)).strip()


def _wrap(action: str):
    """Translate docker-py exceptions into orchestrator exceptions."""

    def decorator(fn):
        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            try:
                return fn(*args, **kwargs)
            except (OrchestratorError, ServiceNotFound):
                raise
            except NotFound as exc:
                raise ServiceNotFound(f"{action}: {_explain(exc)}") from exc
            except APIError as exc:
                raise OrchestratorError(f"{action}: {_explain(exc)}") from exc
            except (DockerException, requests.exceptions.RequestException) as exc:
                raise OrchestratorUnavailable(f"{action}: {_explain(exc)}") from exc

        return wrapper

    return decorator


class SwarmOrchestrator(Orchestrator):
    def __init__(self, base_url: str | None = None, timeout: int = 30) -> None:
        self._base_url = base_url
        self._timeout = timeout
        self._client: docker.DockerClient | None = None

    # ------------------------------------------------------------------ #
    # Connection
    # ------------------------------------------------------------------ #

    @property
    def client(self) -> docker.DockerClient:
        if self._client is None:
            try:
                if self._base_url:
                    self._client = docker.DockerClient(
                        base_url=self._base_url, timeout=self._timeout
                    )
                else:
                    self._client = docker.from_env(timeout=self._timeout)
            except (DockerException, requests.exceptions.RequestException) as exc:
                raise OrchestratorUnavailable(
                    f"cannot connect to the Docker daemon: {_explain(exc)}"
                ) from exc
        return self._client

    @property
    def api(self):
        return self.client.api

    def close(self) -> None:
        if self._client is not None:
            try:
                self._client.close()
            finally:
                self._client = None

    # ------------------------------------------------------------------ #
    # Cluster
    # ------------------------------------------------------------------ #

    @_wrap("ping docker")
    def ping(self) -> bool:
        return bool(self.client.ping())

    @_wrap("read swarm info")
    def swarm_info(self) -> SwarmInfo | None:
        info = self.client.info()
        swarm = info.get("Swarm") or {}
        state = swarm.get("LocalNodeState") or "inactive"
        if state in {"inactive", ""}:
            return None
        cluster = swarm.get("Cluster") or {}
        return SwarmInfo(
            node_id=swarm.get("NodeID", ""),
            node_addr=swarm.get("NodeAddr", ""),
            cluster_id=cluster.get("ID", ""),
            control_available=bool(swarm.get("ControlAvailable")),
            local_state=state,
            hostname=info.get("Name", ""),
        )

    # ------------------------------------------------------------------ #
    # Networks
    # ------------------------------------------------------------------ #

    @_wrap("ensure network")
    def ensure_network(
        self, name: str, *, attachable: bool = True, encrypted: bool = False
    ) -> str:
        existing = [n for n in self.client.networks.list(names=[name]) if n.name == name]
        if existing:
            return existing[0].id
        options = {"encrypted": ""} if encrypted else None
        network = self.client.networks.create(
            name,
            driver="overlay",
            attachable=attachable,
            options=options,
            labels=dict(_MANAGED_LABEL),
        )
        return network.id

    @_wrap("attach environment network")
    def ensure_environment_network(self, name: str, *, routed: bool) -> str:
        with _OVERLAY_LOCKS[hash(name) % len(_OVERLAY_LOCKS)]:
            return self._attach_environment_network(name, routed=routed)

    def _attach_environment_network(self, name: str, *, routed: bool) -> str:
        def find_overlay():
            matches = [n for n in self.client.networks.list(names=[name]) if n.name == name]
            if len(matches) > 1:
                raise OrchestratorError("Duplicate environment network names. Check Swarm networks.")
            return matches[0] if matches else None

        network = find_overlay()
        if network is None:
            try:
                network = self.client.networks.create(
                    name, driver="overlay", attachable=True, check_duplicate=True,
                    labels={**_MANAGED_LABEL, "bumblecd.environment": name},
                )
            except APIError as exc:
                # Another worker process may have just created the same overlay.
                # SwarmKit also reports simultaneous creates as an RPC error (HTTP 500).
                if exc.status_code not in (409, 500):
                    raise
                network = find_overlay()
                if network is None:
                    raise

        # Swarm can return an empty driver while allocating the new overlay.
        # Re-inspect the same ID and fail closed if it never becomes ready.
        for delay in (0.05, 0.1, 0.2, 0.4):
            if network.attrs.get("Driver"):
                break
            time.sleep(delay)
            network.reload()

        attrs = network.attrs
        labels = _service_labels(attrs)
        if (
            network.name != name
            or attrs.get("Driver") != "overlay"
            or attrs.get("Scope") != "swarm"
            or not attrs.get("Attachable")
            or labels.get("bumblecd.environment") != name
            or labels.get("bumblecd.managed") != "true"
        ):
            raise OrchestratorError("Environment network is not a BumbleCD-owned attachable overlay.")
        # Only standalone management containers explicitly marked by our Compose
        # bundles may bridge environments. Never attach another workload.
        required = {"web", "worker"}
        if routed:
            required.add("edge")
        found = set()
        for c in self.client.containers.list(filters={"label": "bumblecd.environment-access"}):
            labels = c.labels
            role = labels.get("bumblecd.environment-access")
            if role not in required or "com.docker.swarm.task.id" in labels:
                continue
            attached = c.attrs["NetworkSettings"]["Networks"]
            if name not in attached:
                try:
                    network.connect(c.id)
                except APIError:
                    c.reload()
                    if name not in c.attrs["NetworkSettings"]["Networks"]:
                        raise
            found.add(role)
        if found != required:
            raise OrchestratorError("Refresh the BumbleCD Compose services and edge for private networking.")
        return network.id

    @_wrap("remove network")
    def remove_network(self, name: str) -> None:
        for network in self.client.networks.list(names=[name]):
            if network.name == name:
                network.remove()

    @_wrap("list networks")
    def list_networks(self) -> list[NetworkInfo]:
        networks = []
        for network in self.client.networks.list():
            attrs = network.attrs
            networks.append(
                NetworkInfo(
                    id=attrs.get("Id", ""),
                    name=attrs.get("Name", ""),
                    driver=attrs.get("Driver", ""),
                    scope=attrs.get("Scope", ""),
                    attachable=bool(attrs.get("Attachable", False)),
                )
            )
        return sorted(networks, key=lambda net: net.name)

    # ------------------------------------------------------------------ #
    # Services
    # ------------------------------------------------------------------ #

    @_wrap("create service")
    def create_service(self, spec: ServiceSpec) -> str:
        payload = create_kwargs(spec)
        payload["task_template"] = self._with_network_ids(payload["task_template"])
        self._resolve_file_refs(payload["task_template"])
        with self._service_api(spec) as api:
            response = api.create_service(**payload)
        return response["ID"]

    @_wrap("update service")
    def update_service(
        self, name_or_id: str, spec: ServiceSpec, *, force: bool = False
    ) -> None:
        service = self.client.services.get(name_or_id)
        payload = update_kwargs(spec)
        # The SDK sends a null Name unless it is supplied or fetched. Swarm
        # treats that as a rename; keep the existing name explicitly.
        payload["name"] = service.attrs["Spec"]["Name"]
        payload["task_template"] = self._with_network_ids(payload["task_template"])
        self._resolve_file_refs(payload["task_template"])
        if force:
            payload["task_template"]["ForceUpdate"] = (
                int(service.attrs.get("Version", {}).get("Index", 0)) + 1
            )
        with self._service_api(spec) as api:
            api.update_service(service.id, version=service.attrs["Version"]["Index"], **payload)

    @contextmanager
    def _service_api(self, spec: ServiceSpec):
        auth = spec.registry_auth
        if not auth:
            yield self.api
            return
        host, _ = docker.auth.resolve_repository_name(spec.image)
        canonical = "docker.io" if host == "registry-1.docker.io" else host
        if auth.host != canonical:
            raise OrchestratorError("Selected credentials do not match the image registry.")
        # Use a dedicated client so concurrent jobs never share credential state.
        with SwarmOrchestrator(self._base_url, self._timeout) as isolated:
            api = isolated.api
            api._auth_configs = docker.auth.AuthConfig({"auths": {host: {
                "username": auth.username,
                "password": auth.password,
                "serveraddress": docker.auth.INDEX_URL if host == "docker.io" else host,
            }}})
            yield api

    @_wrap("change service state")
    def change_service_state(self, service_id: str, *, stop: bool, version: int) -> None:
        service = self.client.services.get(service_id)
        if service.attrs["Version"]["Index"] != version:
            raise OrchestratorError("The service changed before the action could be applied. Try again.")
        spec = service.attrs["Spec"]
        replicas = spec["Mode"].get("Replicated")
        if replicas is None and (stop or "Global" not in spec["Mode"]):
            raise OrchestratorError("This action requires a replicated service.")
        if stop:
            replicas["Replicas"] = 0
        else:
            task = spec["TaskTemplate"]
            task["ForceUpdate"] = int(task.get("ForceUpdate", 0)) + 1
        response = self.api._post_json(
            self.api._url(f"/services/{service_id}/update"),
            data=spec,
            params={"version": version, "registryAuthFrom": "spec"},
        )
        self.api._raise_for_status(response)

    @_wrap("inspect routing provider")
    def readiness_available(self) -> bool:
        return any(
            any(mount.get("Name") == "bumblecd-routes" and mount.get("Destination") == "/etc/traefik/dynamic"
                for mount in info.get("Mounts", []))
            and "--providers.file.directory=/etc/traefik/dynamic" in (info.get("Config", {}).get("Cmd") or [])
            for info in (c.attrs for c in self.client.containers.list(filters={"volume": "bumblecd-routes"}))
        )

    @_wrap("repair service")
    def repair_service(self, service, *, replicas, labels, limits, reservations=None):
        # A version conflict aborts the repair. Never overwrite a concurrent rollout.
        current = self.client.services.get(service.id)
        if current.attrs["Version"]["Index"] != service.version:
            raise OrchestratorError("Service changed during reconciliation.")
        spec = current.attrs["Spec"]
        spec["Labels"] = labels
        if "Replicated" in spec["Mode"]:
            spec["Mode"]["Replicated"]["Replicas"] = replicas
        resources = spec["TaskTemplate"].setdefault("Resources", {})
        resources["Limits"] = limits
        if reservations:
            resources.setdefault("Reservations", {}).update(reservations)
        response = self.api._post_json(
            self.api._url(f"/services/{service.id}/update"), data=spec,
            params={"version": service.version, "registryAuthFrom": "spec"},
        )
        self.api._raise_for_status(response)

    @_wrap("remove service")
    def remove_service(self, name_or_id: str) -> None:
        self.client.services.get(name_or_id).remove()

    @_wrap("get service")
    def get_service(self, name_or_id: str) -> ServiceInfo | None:
        try:
            service = self.client.services.get(name_or_id)
        except NotFound:
            return None
        matches = self.client.services.list(filters={"id": service.id}, status=True)
        return self._service_info(matches[0].attrs) if matches else None

    @_wrap("list services")
    def list_services(self, *, prefix: str | None = None) -> list[ServiceInfo]:
        # Docker combines multiple label filters with AND. Filter the two namespaces locally.
        services = self.client.services.list(status=True)
        infos = [self._service_info(service.attrs) for service in services]
        if prefix is None:
            infos = [info for info in infos if info.labels.get("bumblecd.managed") == "true"]
        elif prefix:
            infos = [info for info in infos if info.name.startswith(prefix)]
        return sorted(infos, key=lambda info: info.name)

    @_wrap("list tasks")
    def service_tasks(self, service_id: str) -> list[TaskInfo]:
        return self._parse_tasks(self.api.tasks(filters={"service": service_id}))

    @_wrap("list active tasks")
    def active_tasks(self):
        return self._parse_tasks(self.api.tasks(filters={"desired-state": "running"}))

    @_wrap("read private edge metrics")
    def edge_metrics(self):
        containers = self.client.containers.list(filters={"label": "bumblecd.environment-access=edge"})
        for edge in containers:
            if "com.docker.swarm.task.id" in edge.labels:
                continue
            if "--metrics.prometheus.entrypoint=bumblecdmetrics" not in (edge.attrs["Config"]["Cmd"] or []):
                continue
            status, output = edge.exec_run(["wget", "-T", "3", "-qO-", "http://127.0.0.1:9100/metrics"])
            if status == 0:
                return output.decode("utf-8", "replace")
        return None

    @staticmethod
    def _parse_tasks(raw_tasks):
        tasks = []
        for task in raw_tasks:
            status = task.get("Status") or {}
            tasks.append(
                TaskInfo(
                    id=task.get("ID", ""),
                    service_id=task.get("ServiceID", ""),
                    node_id=task.get("NodeID", ""),
                    slot=int(task.get("Slot", 0)),
                    state=status.get("State", "unknown"),
                    desired_state=task.get("DesiredState", ""),
                    error=status.get("Err", "") or "",
                    message=status.get("Message", "") or "",
                    reservations=((task.get("Spec") or {}).get("Resources") or {}).get("Reservations") or {},
                    addresses={
                        network["Network"]["Spec"]["Name"]: address.split("/")[0]
                        for network in task.get("NetworksAttachments") or []
                        if (network.get("Network") or {}).get("Spec", {}).get("Name")
                        for address in network.get("Addresses") or [] if ":" not in address
                    },
                    exit_code=(status.get("ContainerStatus") or {}).get("ExitCode"),
                    container_id=(status.get("ContainerStatus") or {}).get("ContainerID", ""),
                    force_update=int((task.get("Spec") or {}).get("ForceUpdate", 0)),
                )
            )
        return tasks

    @_wrap("read service logs")
    def service_logs(
        self,
        name_or_id: str,
        *,
        tail: int = 200,
        since: int | None = None,
        follow: bool = False,
        timestamps: bool = False,
    ) -> Iterator[str]:
        service = self.client.services.get(name_or_id)
        stream = service.logs(
            stdout=True,
            stderr=True,
            timestamps=timestamps,
            tail=tail,
            since=since,
            follow=follow,
        )
        return self._decode_service_logs(stream)

    @staticmethod
    def _decode_service_logs(stream) -> Iterator[str]:
        if isinstance(stream, bytes):
            yield from stream.decode("utf-8", "replace").splitlines()
            return
        try:
            for chunk in stream:
                text = chunk.decode("utf-8", "replace") if isinstance(chunk, bytes) else str(chunk)
                yield from text.splitlines()
        except (DockerException, requests.exceptions.RequestException) as exc:
            raise OrchestratorError(f"read service logs: {_explain(exc)}") from exc
        finally:
            close = getattr(stream, "close", None)
            if close:
                close()

    @_wrap("roll back service")
    def rollback_service(self, name_or_id: str) -> None:
        service = self.client.services.get(name_or_id)
        version = service.attrs["Version"]["Index"]
        # The Docker API takes ``rollback=previous`` as a query parameter, which
        # docker-py does not expose on update_service. Fall back to the private
        # helper rather than reimplementing the whole payload.
        response = self.api._post_json(
            self.api._url(f"/services/{service.id}/update"),
            data=service.attrs["Spec"],
            params={"version": version, "rollback": "previous"},
        )
        self.api._raise_for_status(response)

    @_wrap("read previous service labels")
    def previous_service_labels(self, name_or_id: str) -> dict[str, str]:
        service = self.client.services.get(name_or_id)
        return _service_labels(service.attrs.get("PreviousSpec") or {})

    # ------------------------------------------------------------------ #
    # Secrets, configs, volumes
    # ------------------------------------------------------------------ #

    @_wrap("inspect secret")
    def has_secret(self,name):
        return any(s.name==name for s in self.client.secrets.list(filters={"name":name}))

    @_wrap("create secret")
    def create_secret(
        self, name: str, data: bytes, *, labels: dict[str, str] | None = None
    ) -> str:
        secret = self.client.secrets.create(
            name=name, data=data, labels={**_MANAGED_LABEL, **(labels or {})}
        )
        return secret.id

    @_wrap("remove secret")
    def remove_secret(self, name: str) -> None:
        try:
            self.client.secrets.get(name).remove()
        except NotFound:
            return

    @_wrap("create config")
    def create_config(
        self, name: str, data: bytes, *, labels: dict[str, str] | None = None
    ) -> str:
        config = self.client.configs.create(
            name=name, data=data, labels={**_MANAGED_LABEL, **(labels or {})}
        )
        return config.id

    @_wrap("remove config")
    def remove_config(self, name: str) -> None:
        try:
            self.client.configs.get(name).remove()
        except NotFound:
            return

    @_wrap("create volume")
    def create_volume(self, name: str, *, labels: dict[str, str] | None = None) -> None:
        try:
            self.client.volumes.get(name)
        except NotFound:
            self.client.volumes.create(
                name=name, driver="local", labels={**_MANAGED_LABEL, **(labels or {})}
            )

    @_wrap("remove volume")
    def remove_volume(self, name: str) -> None:
        try:
            self.client.volumes.get(name).remove()
        except NotFound:
            return

    # ------------------------------------------------------------------ #
    # Nodes
    # ------------------------------------------------------------------ #

    @_wrap("list nodes")
    def list_nodes(self) -> list[NodeInfo]:
        return sorted(
            (self._node_info(node.attrs) for node in self.client.nodes.list()),
            key=lambda node: node.hostname,
        )

    @_wrap("update node")
    def update_node(
        self,
        node_id: str,
        *,
        availability: str | None = None,
        labels: dict[str, str] | None = None,
        expected_labels: dict[str, str] | None = None,
        role: str | None = None,
    ) -> None:
        node = self.client.nodes.get(node_id)
        node_spec = dict(node.attrs["Spec"])
        if expected_labels is not None and (node_spec.get("Labels") or {}) != expected_labels:
            raise OrchestratorError("Node labels changed. Reload and try again.")
        if availability is not None:
            node_spec["Availability"] = availability
        if labels is not None:
            node_spec["Labels"] = labels
        if role is not None:
            node_spec["Role"] = role
        node.update(node_spec)

    @_wrap("remove node")
    def remove_node(self, node_id: str, *, force: bool = False) -> None:
        self.client.nodes.get(node_id).remove(force=force)

    @_wrap("read join tokens")
    def join_tokens(self) -> dict[str, str]:
        swarm = self.api.inspect_swarm()
        tokens = swarm.get("JoinTokens") or {}
        return {
            "Worker": tokens.get("Worker", ""),
            "Manager": tokens.get("Manager", ""),
        }

    # ------------------------------------------------------------------ #
    # Internals
    # ------------------------------------------------------------------ #

    def _with_network_ids(self, task_template: dict) -> dict:
        """Swarm accepts network names, but ids are unambiguous and cheaper."""
        networks = task_template.get("Networks")
        if not networks:
            return task_template
        resolved = []
        for entry in networks:
            target = entry["Target"]
            if target.startswith("net_"):
                resolved.append(entry)
                continue
            matches = [n for n in self.client.networks.list(names=[target]) if n.name == target]
            if len(matches) > 1:
                raise OrchestratorError("Ambiguous network name.")
            resolved.append({**entry, "Target": matches[0].id if matches else target})
        task_template = dict(task_template)
        task_template["Networks"] = resolved
        return task_template

    def _resolve_file_refs(self, template: dict) -> None:
        container = template["ContainerSpec"]
        for field, kind, collection_name in (
            ("Secrets", "Secret", "secrets"), ("Configs", "Config", "configs")
        ):
            for ref in container.get(field, []):
                name = ref[f"{kind}Name"]
                try:
                    ref[f"{kind}ID"] = getattr(self.client, collection_name).get(name).id
                except NotFound:
                    raise OrchestratorError(f"Swarm {kind.lower()} {name!r} does not exist") from None

    @staticmethod
    def _service_info(attrs: dict) -> ServiceInfo:
        spec = attrs.get("Spec") or {}
        task_template = spec.get("TaskTemplate") or {}
        container = task_template.get("ContainerSpec") or {}
        status = attrs.get("ServiceStatus") or {}
        mode = spec.get("Mode") or {}
        endpoint = attrs.get("Endpoint") or {}
        ports = []
        for port in endpoint.get("Ports") or []:
            published = port.get("PublishedPort")
            target = port.get("TargetPort")
            protocol = port.get("Protocol", "tcp")
            ports.append(
                f"{published}->{target}/{protocol}" if published else f"{target}/{protocol}"
            )
        return ServiceInfo(
            id=attrs.get("ID", ""),
            name=spec.get("Name", ""),
            image=container.get("Image", ""),
            mode="global" if "Global" in mode else "replicated",
            replicas_desired=int(
                (mode.get("Replicated") or {}).get("Replicas", status.get("DesiredTasks", 0))
            ),
            replicas_running=int(status.get("RunningTasks", 0)),
            version=int((attrs.get("Version") or {}).get("Index", 0)),
            update_state=(attrs.get("UpdateStatus") or {}).get("State", ""),
            labels=_service_labels(spec),
            ports=tuple(ports),
            limits=(task_template.get("Resources") or {}).get("Limits") or {},
            reservations=(task_template.get("Resources") or {}).get("Reservations") or {},
            placement=task_template.get("Placement") or {},
            force_update=int((spec.get("TaskTemplate") or {}).get("ForceUpdate", 0)),
        )

    @staticmethod
    def _node_info(attrs: dict) -> NodeInfo:
        spec = attrs.get("Spec") or {}
        status = attrs.get("Status") or {}
        description = attrs.get("Description") or {}
        platform = description.get("Platform") or {}
        resources = description.get("Resources") or {}
        engine = description.get("Engine") or {}
        manager = attrs.get("ManagerStatus") or {}
        return NodeInfo(
            id=attrs.get("ID", ""),
            hostname=description.get("Hostname") or spec.get("Name", ""),
            role=spec.get("Role", "worker"),
            availability=spec.get("Availability", "active"),
            state=status.get("State", "unknown"),
            address=status.get("Addr", ""),
            architecture=platform.get("Architecture", ""),
            os=platform.get("OS", ""),
            cpu_cores=int(resources.get("NanoCPUs", 0)) // 1_000_000_000,
            memory_mb=int(resources.get("MemoryBytes", 0)) // (1024 * 1024),
            docker_version=engine.get("EngineVersion", ""),
            labels=dict(spec.get("Labels") or {}),
            is_leader=bool(manager.get("Leader", False)),
        )
