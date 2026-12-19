"""Optional namespaced target for image-based multi-service Stacks."""

import base64
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

import requests
from django.conf import settings


class KubernetesError(ValueError):
    pass


def resources(fleet, app):
    name = f"wg-{fleet.pk}-{app.slug}"
    labels = {"app.kubernetes.io/instance": name, "app.kubernetes.io/managed-by": settings.INSTALLATION_NAMESPACE}
    meta = {"name": name, "labels": labels, "namespace": settings.KUBE_NAMESPACE}
    limits = {}
    if app.memory_mb:
        limits["memory"] = f"{app.memory_mb}Mi"
    if app.cpu_millicores:
        limits["cpu"] = f"{app.cpu_millicores}m"
    container = dict(
        name="main",
        image=app.image,
        ports=[dict(containerPort=app.port)],
        resources={"limits": limits},
        envFrom=[{"secretRef": {"name": name}}],
    )
    if app.container_command:
        container["args"] = app.container_command
    for kind, probe in app.probes.items():
        if kind != "readiness" and probe["successes"] != 1:
            raise KubernetesError("Startup and liveness checks require one success.")
        check = dict(
            timeoutSeconds=probe["timeout"],
            initialDelaySeconds=probe["delay"],
            periodSeconds=probe["interval"],
            failureThreshold=probe["failures"],
            successThreshold=probe["successes"],
        )
        if probe["type"] == "command":
            check["exec"] = {"command": ["/bin/sh", "-c", probe["command"]]}
        elif probe["type"] == "tcp":
            check["tcpSocket"] = {"port": probe["port"]}
        else:
            check["httpGet"] = {
                "port": probe["port"],
                "path": probe["path"],
                "scheme": probe["type"].upper(),
            }
            if probe.get("host"):
                check["httpGet"]["httpHeaders"] = [{"name": "Host", "value": probe["host"]}]
        container[kind + "Probe"] = check
    secret = {k: base64.b64encode(v.encode()).decode() for k, v in app.environment.items()}
    yield (
        "api/v1",
        "secrets",
        dict(apiVersion="v1", kind="Secret", metadata=meta, type="Opaque", data=secret),
    )
    yield (
        "api/v1",
        "services",
        dict(
            apiVersion="v1",
            kind="Service",
            metadata=meta,
            spec=dict(
                selector=labels, ports=[dict(name="http", port=app.port, targetPort=app.port)]
            ),
        ),
    )
    import hashlib

    revision = hashlib.sha256(json.dumps(secret, sort_keys=True).encode()).hexdigest()
    pod = dict(
        metadata=dict(labels=labels, annotations={f"{settings.INSTALLATION_NAMESPACE}.io/revision": revision}),
        spec=dict(automountServiceAccountToken=False, containers=[container]),
    )
    yield (
        "apis/apps/v1",
        "deployments",
        dict(
            apiVersion="apps/v1",
            kind="Deployment",
            metadata=meta,
            spec=dict(replicas=app.replicas, selector={"matchLabels": labels}, template=pod),
        ),
    )


def submit(fleet, apps, *, preview):
    api = urlsplit(settings.KUBE_API)
    namespace = settings.KUBE_NAMESPACE
    if (
        api.scheme != "https"
        or not api.hostname
        or api.username
        or api.query
        or api.fragment
        or not re.fullmatch("[a-z0-9-]{1,63}", namespace)
    ):
        raise KubernetesError("Configure the Kubernetes HTTPS API and namespace first.")
    try:
        with requests.Session() as client:
            client.trust_env = False
            client.verify = settings.KUBE_CA_FILE
            client.headers["Authorization"] = (
                "Bearer " + Path(settings.KUBE_TOKEN_FILE).read_text().strip()
            )
            for app in apps:
                for group, plural, payload in resources(fleet, app):
                    meta = payload["metadata"]
                    path = (
                        f"{settings.KUBE_API.rstrip('/')}/{group}/namespaces/{namespace}/{plural}"
                    )
                    current = client.get(
                        path + "/" + meta["name"], allow_redirects=False, timeout=10
                    )
                    params = {"fieldManager": settings.INSTALLATION_NAMESPACE}
                    if preview:
                        params["dryRun"] = "All"
                    if current.status_code == 404:
                        response = client.post(
                            path, json=payload, params=params, allow_redirects=False, timeout=10
                        )
                    elif current.status_code == 200:
                        live = current.json()
                        existing = live["metadata"]
                        if any(
                            existing.get("labels", {}).get(k) != v
                            for k, v in meta["labels"].items()
                        ):
                            raise KubernetesError("A resource name belongs to another workload.")
                        # Merge-patch with a version precondition preserves server-assigned
                        # fields (e.g. clusterIP). Arrays replace in full, maps need explicit
                        # deletions. Never force ownership over a concurrent API change.
                        meta["resourceVersion"] = existing["resourceVersion"]
                        if plural == "secrets":
                            for key in live.get("data", {}).keys() - payload["data"].keys():
                                payload["data"][key] = None
                        response = client.patch(
                            path + "/" + meta["name"],
                            data=json.dumps(payload),
                            params=params,
                            headers={"Content-Type": "application/merge-patch+json"},
                            allow_redirects=False,
                            timeout=10,
                        )
                    else:
                        raise KubernetesError("Cannot read the target namespace.")
                    if response.status_code not in (200, 201):
                        raise KubernetesError(
                            f"Kubernetes declined {plural} ({response.status_code}). Review access and retry the plan."
                        )
    except (requests.RequestException, OSError, KeyError) as exc:
        raise KubernetesError("Cannot reach the configured Kubernetes API.") from exc
