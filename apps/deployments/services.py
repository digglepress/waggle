import json
import os
import re
import subprocess
import tempfile
import time
from pathlib import Path

from django.conf import settings

from apps.core.logs import deployment_log_path
from apps.core.models import DeploymentPolicy
from apps.core.orchestration import get_orchestrator
from apps.deployments.build_logs import run_build
from apps.deployments.database_templates import DATABASE_TEMPLATES
from apps.deployments.docker_settings import relative_path
from apps.deployments.domains import (
    DomainError,
    domain_options,
    domain_path,
    requested_domains,
    service_hostnames,
    validate_routing,
)
from apps.deployments.git_checkout import checkout
from apps.deployments.git_oauth import GitProviderError
from apps.deployments.models import Deployment, SourceConnection
from apps.deployments.registry_credentials import build_environment
from apps.deployments.sources import image_host, registry_host, registry_namespace, repository_host
from orchestrator.errors import OrchestratorError
from orchestrator.spec import (
    FileRef,
    Healthcheck,
    Mount,
    Placement,
    RegistryAuth,
    Resources,
    ServiceSpec,
    UpdateConfig,
)

DEPLOY_FIELDS = ("image", "repository", "revision", "git_branch", "port", "replicas",
                 "memory_mb", "cpu_millicores", "healthcheck", "environment", "secret_names",
                 "connection_id", "build_target", "volumes", "health_interval", "health_timeout",
                 "health_start_period", "health_retries", "build_context", "dockerfile",
                 "container_command", "container_entrypoint", "container_workdir",
                 "container_user", "container_init", "build_registry_id")


class DeploymentError(RuntimeError):
    pass


def snapshot(app):
    domains = list(app.domains.all())
    return {
        **{key: getattr(app, key) for key in DEPLOY_FIELDS},
        "domains": [item.hostname for item in domains],
        "domain_options": domain_options(domains),
        "submodule_connection_ids": list(app.submodule_connections.values_list("pk", flat=True)),
        "build_registry_namespace": (
            app.build_registry.registry_namespace if app.build_registry_id else ""
        ),
    }


def service_name(app):
    if app.legacy_service_name:
        return f"{settings.OBJECT_PREFIX}-app-{app.slug}"
    return f"{settings.OBJECT_PREFIX}-service-{app.pk}-{app.slug}"


def build_image(deployment, connection=None):
    source = deployment.spec
    registry = _selected_build_registry(source)
    destination = _build_destination(source, registry)
    name = f"{destination}/{service_name(deployment.application)}"
    context = f"{source['repository']}#{source['revision']}"
    log_path = deployment_log_path(deployment.pk)
    with tempfile.TemporaryDirectory(prefix="waggle-build-") as temp:
        metadata = Path(temp) / "metadata.json"
        command = [
            "docker", "buildx", "build", "--progress=plain", "--push",
            "--metadata-file", str(metadata), "--tag", f"{name}:deploy-{deployment.pk}",
        ]
        if deployment.operation == Deployment.Operation.NO_CACHE:
            command.append("--no-cache")
        if source.get("build_target"):
            command.extend(["--target", source["build_target"]])
        submodules = SourceConnection.objects.filter(pk__in=source.get("submodule_connection_ids", []),
                                                      kind=SourceConnection.Kind.GIT)
        git_sources = ([connection] if connection else []) + list(submodules)
        build_env = None
        custom_build = source.get("build_context") or source.get("dockerfile")
        if custom_build or any(git_source.oauth_provider for git_source in git_sources):
            try:
                directory = Path(temp) / "source"
                checkout(directory, source["repository"], source["revision"], git_sources,
                         timeout=settings.BUILD_TIMEOUT)
            except GitProviderError as exc:
                raise DeploymentError(str(exc)) from None
            if custom_build:
                build_directory, dockerfile = local_build_paths(directory, source)
                context = str(build_directory)
                command.extend(["--file", str(dockerfile)])
            else:
                context = str(directory)
        else:
            for index, git_source in enumerate(git_sources):
                if git_source.credential:
                    key = "WAGGLE_GIT_AUTH_TOKEN" if index == 0 else f"WAGGLE_GIT_AUTH_TOKEN_{index}"
                    if build_env is None:
                        build_env = dict(os.environ)
                    build_env[key] = git_source.credential
                    command.extend(["--secret", f"id=GIT_AUTH_TOKEN.{git_source.host},env={key}"])
        command.extend(["--", context])
        try:
            if registry:
                build_env = build_environment(Path(temp) / "docker-config", registry, build_env)
            run_build(command, env=build_env, log_path=log_path, timeout=settings.BUILD_TIMEOUT)
        except subprocess.TimeoutExpired:
            raise DeploymentError("Build timed out. See the build log.") from None
        except subprocess.CalledProcessError:
            raise DeploymentError("Build or push failed. See the build log.") from None
        except OSError:
            raise DeploymentError("Could not start Docker buildx or open the build log.") from None
        except (ValueError, TypeError, AttributeError):
            raise DeploymentError("Could not read the worker’s Docker configuration.") from None
        try:
            digest = json.loads(metadata.read_text(encoding="utf-8"))["containerimage.digest"]
        except (OSError, ValueError, KeyError, TypeError):
            raise DeploymentError("Buildx did not return an image digest.") from None
        if not isinstance(digest, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise DeploymentError("Buildx did not return a valid image digest.")
        return f"{name}@{digest}"


def local_build_paths(checkout_root, source):
    try:
        root = checkout_root.resolve()
        directory = (root / relative_path(source.get("build_context") or ".")).resolve()
        dockerfile = (directory / relative_path(source.get("dockerfile") or "Dockerfile")).resolve()
    except (ValueError, OSError, RuntimeError) as exc:
        raise DeploymentError("The Docker build paths could not be resolved.") from exc
    if not directory.is_relative_to(root) or not directory.is_dir():
        raise DeploymentError("The Docker build directory does not exist inside the repository.")
    if not dockerfile.is_relative_to(directory) or not dockerfile.is_file():
        raise DeploymentError("The Dockerfile does not exist inside the build directory.")
    return directory, dockerfile


def make_spec(deployment, image, registry_auth=None):
    app = deployment.application
    values = deployment.spec
    name = service_name(app)
    database = DATABASE_TEMPLATES.get(app.database_engine)
    arguments = values.get("container_command") or None
    mounts = tuple(_service_mount(name, volume) for volume in values.get("volumes", []))
    if database:
        if not database_storage_valid(name, database.data_path, mounts):
            raise DeploymentError("The database requires its original writable data volume.")
        password = values["environment"].get(database.password_key)
        if not password:
            raise DeploymentError("Set the database authentication password before deploying.")
        if database.arguments:
            arguments = (*database.arguments, "--requirepass", password)
    labels = {"waggle.managed": "true", "waggle.app-id": str(app.pk)}
    domains = [] if database else requested_domains(values)
    if domains:
        options = values.get("domain_options", {})
        routes = {}
        for host in domains:
            option = options.get(host, {})
            port = option.get("port") or values["port"]
            if type(port) is not int or not 1 <= port <= 65535:
                raise DomainError("A domain’s container port must be between 1 and 65535.")
            path = domain_path(option.get("path", ""))
            routes.setdefault((port, path), []).append(host)
        labels.update({
            "traefik.enable": "true",
            "traefik.swarm.network": settings.PROXY_NETWORK,
            "waggle.domains": ",".join(domains),
        })
        if options:
            labels["waggle.domain-options"] = json.dumps(options, sort_keys=True)
        for index, ((port, path), hosts) in enumerate(routes.items()):
            route_name = f"{name}-{index}" if index else name
            router = f"traefik.http.routers.{route_name}"
            rule = " || ".join(f"Host(`{hostname}`)" for hostname in hosts)
            if path:
                rule = f"({rule}) && (Path(`{path}`) || PathPrefix(`{path}/`))"
            labels.update({
                f"{router}.rule": rule,
                f"{router}.entrypoints": "websecure" if settings.ROUTE_TLS else "web",
                f"{router}.service": route_name,
                f"traefik.http.services.{route_name}.loadbalancer.server.port": str(port),
            })
            if settings.ROUTE_TLS:
                labels[f"{router}.tls"] = "true"
                if settings.TRAEFIK_CERT_RESOLVER:
                    labels[f"{router}.tls.certresolver"] = settings.TRAEFIK_CERT_RESOLVER
                    for host_index, hostname in enumerate(hosts):
                        labels[f"{router}.tls.domains[{host_index}].main"] = hostname
    cpu = values.get("cpu_millicores")
    health = values.get("healthcheck")
    return ServiceSpec(
        name=name, image=image, replicas=1 if database else values["replicas"], env=values["environment"],
        command=values.get("container_entrypoint") or None,
        args=arguments,
        working_dir=values.get("container_workdir") or None,
        user=values.get("container_user") or None,
        init=values.get("container_init", False),
        labels=labels, networks=(settings.PROXY_NETWORK,),
        container_labels={"waggle.managed": "true"},
        secrets=tuple(FileRef(name=secret) for secret in values["secret_names"]),
        resources=Resources(cpus=cpu / 1000 if cpu else None, memory_mb=values.get("memory_mb")),
        healthcheck=Healthcheck(
            command=health, interval_s=values.get("health_interval", 15),
            timeout_s=values.get("health_timeout", 5), start_period_s=values.get("health_start_period", 10),
            retries=values.get("health_retries", 3),
        ) if health else None,
        mounts=mounts,
        registry_auth=registry_auth,
        placement=Placement(constraints=(f"node.id == {app.database_node_id}",)) if database else Placement(),
        update_config=UpdateConfig(order="stop-first") if database else UpdateConfig(),
        stop_grace_period_s=60 if database else 10,
    )


def database_storage_valid(name, target, mounts):
    data_mounts = [item for item in mounts if item.target == target or item.target.startswith(target + "/")]
    return data_mounts == [Mount(source=f"{name}-data", target=target, type="volume")]


def database_mounts_valid(app, volumes):
    database = DATABASE_TEMPLATES.get(app.database_engine)
    if not database:
        return True
    name = service_name(app)
    return database_storage_valid(name, database.data_path, [_service_mount(name, volume) for volume in volumes])


def _service_mount(name, volume):
    typed = volume.get("schema") == 1
    mount_type = volume["type"] if typed else "volume"
    source = f"{name}-{volume['name']}" if mount_type == "volume" else volume.get("source", "")
    return Mount(
        source=source, target=volume["target"], type=mount_type,
        read_only=volume.get("read_only", False), volume_driver=volume.get("driver", "") if typed else "",
        tmpfs_size_mb=volume.get("size_mb") if typed else None,
    )


def deploy(deployment, *, resolved_image=None, on_converge=None, on_progress=None):
    values = deployment.spec
    orchestrator = get_orchestrator()
    try:
        domains = requested_domains(values)
        validate_routing(orchestrator, deployment.application, domains)
    except DomainError as exc:
        raise DeploymentError(str(exc)) from exc
    connection = _deployment_connection(deployment)
    if values["image"]:
        image = resolved_image or values["image"]
        auth = RegistryAuth(connection.host, connection.username, connection.credential) if (
            connection and connection.credential
        ) else None
    else:
        image = resolved_image or build_image(deployment, connection)
        auth = _built_image_auth(values, image)
    spec = make_spec(deployment, image, auth)
    # Recheck after a build; a domain may have been edited while it ran.
    if not values["image"] and domains:
        try:
            validate_routing(orchestrator, deployment.application, domains)
        except DomainError as exc:
            raise DeploymentError(str(exc)) from exc
    existing = owned_service(orchestrator, deployment.application)
    orchestrator.ensure_network(settings.PROXY_NETWORK)
    if existing:
        service_id = existing.id
        orchestrator.update_service(service_id, spec, force=True)
    else:
        service_id = orchestrator.create_service(spec)
    if on_converge:
        on_converge()
    _await_convergence(
        orchestrator, service_id, spec.replicas, updating=bool(existing),
        on_progress=on_progress,
    )
    return image


def change_service_state(app, operation, *, on_converge=None, on_progress=None):
    orchestrator = get_orchestrator()
    service = owned_service(orchestrator, app)
    if not service or service.mode != "replicated":
        raise DeploymentError("This action requires a deployed replicated service.")
    stopping = operation == Deployment.Operation.STOP
    if not stopping and not service.replicas_desired:
        raise DeploymentError("This service is stopped. Redeploy it to start it again.")
    if stopping and not service.replicas_desired and not service.replicas_running:
        return
    orchestrator.change_service_state(service.id, stop=stopping, version=service.version)
    if on_converge:
        on_converge()
    if stopping:
        deadline = time.monotonic() + DeploymentPolicy.current().convergence_timeout
        while time.monotonic() < deadline:
            current = orchestrator.get_service(service.id)
            if current and current.replicas_desired == 0 and current.replicas_running == 0:
                return
            time.sleep(1)
        raise DeploymentError("Swarm did not confirm the service stopped before the timeout.")
    _await_convergence(orchestrator, service.id, service.replicas_desired,
                       updating=True, on_progress=on_progress)


def _await_convergence(orchestrator, service_id, replicas, *, updating, on_progress=None):
    """Wait for the rollout to become healthy, rolling back a bad update."""
    policy = DeploymentPolicy.current()
    result = orchestrator.wait_for_convergence(
        service_id, replicas=replicas, timeout=policy.convergence_timeout,
        pull_timeout=policy.pull_timeout,
        progress_interval=policy.progress_interval,
        on_progress=on_progress,
    )
    if result.converged:
        return
    reason = result.message or f"{result.running}/{result.desired} tasks running"
    if result.rollback_started:
        raise DeploymentError(f"Deployment did not converge ({reason}). Swarm started a rollback.")
    if updating and policy.auto_rollback:
        try:
            orchestrator.rollback_service(service_id)
        except OrchestratorError as exc:
            raise DeploymentError(
                f"Deployment did not converge ({reason}) and the automatic rollback failed: {exc}"
            ) from exc
        raise DeploymentError(
            f"Deployment did not converge ({reason}). Rolled back to the previous version."
        )
    raise DeploymentError(f"Deployment did not converge ({reason}).")


def _selected_build_registry(source):
    if not source.get("build_registry_id"):
        return None
    connection = SourceConnection.objects.filter(
        pk=source["build_registry_id"], kind=SourceConnection.Kind.REGISTRY,
    ).first()
    if connection is None:
        raise DeploymentError("The selected build registry was removed. Choose a saved registry.")
    return connection


def _build_destination(source, registry):
    host = registry.host if registry else settings.REGISTRY_HOST
    if not host:
        raise DeploymentError("Choose a build registry in this service’s configuration before deploying.")
    try:
        host = registry_host(host)
        if image_host(f"{host}/waggle") != host:
            raise ValueError("Use a fully qualified registry hostname or include a port.")
        namespace = ""
        if registry:
            namespace = source.get("build_registry_namespace", registry.registry_namespace)
            if host == "docker.io":
                namespace = namespace or registry.username.lower()
                if not namespace:
                    raise ValueError("Set an image namespace or account username for Docker Hub.")
            registry_namespace(namespace)
    except ValueError as exc:
        raise DeploymentError(str(exc)) from None
    return f"{host}/{namespace}" if namespace else host


def _built_image_auth(source, image):
    host = image_host(image)
    connection = _selected_build_registry(source)
    if connection and host != connection.host:
        raise DeploymentError("The built image does not match the selected registry.")
    if connection is None and host == settings.REGISTRY_HOST:
        connection = SourceConnection.objects.filter(
            kind=SourceConnection.Kind.REGISTRY, host=host,
        ).exclude(credential="").first()
    return RegistryAuth(connection.host, connection.username, connection.credential) if (
        connection and connection.credential
    ) else None


def _deployment_connection(deployment):
    values = deployment.spec
    connection_id = values.get("connection_id")
    if not connection_id:
        if deployment.application.legacy_service_name:
            return None
        raise DeploymentError("Connect a source before deploying this service.")
    connection = SourceConnection.objects.filter(pk=connection_id).first()
    is_image = bool(values["image"])
    kind = SourceConnection.Kind.REGISTRY if is_image else SourceConnection.Kind.GIT
    try:
        host = image_host(values["image"]) if is_image else repository_host(values["repository"])
    except ValueError as exc:
        raise DeploymentError(str(exc)) from exc
    if not connection or connection.kind != kind or connection.host != host:
        raise DeploymentError("The source does not match the selected connection.")
    return connection


def owned_service(orchestrator, app):
    service = orchestrator.get_service(service_name(app))
    if service and service.labels.get("waggle.app-id") != str(app.pk):
        raise OrchestratorError("A service with this name exists and is not owned by this app.")
    return service


def rollback(app, *, on_progress=None):
    orchestrator = get_orchestrator()
    service = owned_service(orchestrator, app)
    if not service:
        raise DeploymentError("No Swarm service to roll back.")
    previous_domains = service_hostnames(orchestrator.previous_service_labels(service.id))
    try:
        validate_routing(orchestrator, app, sorted(previous_domains))
    except DomainError as exc:
        raise DeploymentError(str(exc)) from exc
    orchestrator.rollback_service(service.id)
    policy = DeploymentPolicy.current()
    result = orchestrator.wait_for_convergence(
        service.id, replicas=service.replicas_desired,
        expect_rollback=True,
        timeout=policy.convergence_timeout,
        pull_timeout=policy.pull_timeout,
        progress_interval=policy.progress_interval,
        on_progress=on_progress,
    )
    if not result.converged:
        raise DeploymentError(
            f"Rollback did not converge: {result.message or 'tasks are not running'}."
        )
