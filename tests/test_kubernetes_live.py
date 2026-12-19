"""Explicitly opt in to a disposable, API-only K3s server. Never use local kubeconfig."""

import json
import os
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import skipUnless
from uuid import uuid4

from django.test import SimpleTestCase, override_settings

from apps.deployments.models import Application, Fleet
from apps.deployments.probes import validate_probes
from orchestrator import kubernetes

IMAGE = "rancher/k3s:v1.32.5-k3s1"


def docker(*args):
    return subprocess.check_output(["docker", *args], timeout=120, stderr=subprocess.PIPE)


@skipUnless(os.environ.get("BUMBLECD_TEST_K3S") == "1", "Opt in to the disposable K3s API test")
class KubernetesLiveTests(SimpleTestCase):
    def test_create_and_update(self):
        name = "wg-api-" + uuid4().hex[:10]
        server = (
            docker(
                "run",
                "-d",
                "--rm",
                "--name",
                name,
                "--label",
                "io.bumblecd.lab=" + name,
                "-p",
                "127.0.0.1::6443",
                "--memory",
                "1200m",
                IMAGE,
                "server",
                "--disable-agent",
                "--disable=traefik,metrics-server,local-storage,coredns,servicelb",
                "--disable-network-policy",
                "--tls-san",
                "127.0.0.1",
            )
            .decode()
            .strip()
        )
        self.addCleanup(docker, "stop", "-t", "10", server)

        def kubectl(*args):
            return docker("exec", server, "kubectl", "-n", "bumblecd", *args)

        for _ in range(45):
            time.sleep(1)
            try:
                if kubectl("get", "--raw=/readyz").strip() == b"ok":
                    break
            except subprocess.CalledProcessError:
                continue
        else:
            self.fail("K3s did not start")
        port = docker("port", server, "6443/tcp").decode().strip().split(":")[-1]
        kubectl("create", "namespace", "bumblecd")
        kubectl("create", "serviceaccount", "bumblecd")
        kubectl(
            "create",
            "role",
            "operator",
            "--verb=get,create,patch",
            "--resource=secrets,services,deployments.apps",
        )
        kubectl(
            "create", "rolebinding", "operator", "--role=operator", "--serviceaccount=bumblecd:bumblecd"
        )
        root = Path(self.enterContext(TemporaryDirectory()))
        token = root / "token"
        ca = root / "ca.pem"
        token.write_bytes(kubectl("create", "token", "bumblecd", "--duration=10m"))
        ca.write_bytes(
            docker("exec", server, "cat", "/var/lib/rancher/k3s/server/tls/server-ca.crt")
        )
        self.enterContext(
            override_settings(
                KUBE_API=f"https://127.0.0.1:{port}",
                KUBE_NAMESPACE="bumblecd",
                KUBE_TOKEN_FILE=token,
                KUBE_CA_FILE=str(ca),
            )
        )
        fleet = Fleet(pk=1)
        app = Application(
            slug="web",
            image="nginx:alpine",
            port=80,
            replicas=2,
            memory_mb=64,
            cpu_millicores=250,
            environment={"MODE": "test", "RETIRED": "old"},
            probes=validate_probes({"readiness": {"type": "http", "port": 80, "path": "/"}}),
        )
        kubernetes.submit(fleet, [app], preview=True)
        self.assertFalse(kubectl("get", "deployment", "-o", "name").strip())
        kubernetes.submit(fleet, [app], preview=False)
        resource = "wg-1-web"
        template = json.loads(kubectl("get", "deployment", resource, "-o", "json"))["spec"][
            "template"
        ]
        self.assertEqual(template["spec"]["containers"][0]["readinessProbe"]["httpGet"]["port"], 80)
        app.environment = {"MODE": "new"}
        app.replicas = 3
        app.probes = {}
        kubernetes.submit(fleet, [app], preview=True)
        kubernetes.submit(fleet, [app], preview=False)
        spec = json.loads(kubectl("get", "deployment", resource, "-o", "json"))["spec"]
        self.assertEqual(spec["replicas"], 3)
        self.assertNotEqual(
            template["metadata"]["annotations"], spec["template"]["metadata"]["annotations"]
        )
        self.assertNotIn("readinessProbe", spec["template"]["spec"]["containers"][0])
        self.assertEqual(
            set(json.loads(kubectl("get", "secret", resource, "-o", "json"))["data"]), {"MODE"}
        )
        self.assertEqual(
            json.loads(kubectl("get", "service", resource, "-o", "json"))["spec"]["ports"][0][
                "port"
            ],
            80,
        )
