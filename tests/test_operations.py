import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock, patch

from django.contrib.auth import get_user_model
from django.db import connection
from django.test import TestCase, TransactionTestCase, override_settings

from apps.core.models import AuditEvent
from apps.deployments import fleets, rollouts, shared, storage
from apps.deployments.models import (
    Application,
    Deployment,
    Environment,
    Fleet,
    Project,
    Rollout,
    ServiceRuntime,
    SourceConnection,
    StorageVolume,
)
from apps.deployments.queueing import DeploymentConflict, create_deployment
from apps.deployments.scheduling import PolicyError
from apps.deployments.services import make_spec, snapshot
from orchestrator import kubernetes
from orchestrator.fake import FakeOrchestrator

MANIFEST = """apiVersion: bumblecd.io/v1
kind: Stack
metadata:
  name: checkout
services:
  web:
    image: nginx:alpine
    port: 80
    replicas: 2
    resources: {cpu: 250m, memory: 64Mi}
    health: {readiness: {path: /ready}}
    autoscaling: {minReplicas: 1, maxReplicas: 4}
    domains: [shop.example.net]
    environment: {TOKEN: 'sensitive-value'}
  queue:
    image: alpine:3.22
    command: [sleep, '600']
"""


class OperationsFixture:
    url = "/api/ui/v1/operations/"

    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(
            override_settings(DATA_DIR=self.folder, LOCK_DIR=self.folder, READINESS_DIR=self.folder)
        )
        self.owner = get_user_model().objects.create_superuser("owner")
        self.client.force_login(self.owner)
        self.env = Environment.objects.create(
            name="Test", slug="test", project=Project.objects.create(name="Test", slug="test")
        )
        self.registry = SourceConnection.objects.create(
            name="Hub", kind="registry", host="docker.io"
        )
        self.app = Application.objects.create(
            scope=self.env, slug="api", image="nginx:alpine", port=80, connection=self.registry
        )
        self.app.domains.create(hostname="api.example.net")
        FakeOrchestrator.reset()
        self.engine = FakeOrchestrator()
        self.addCleanup(FakeOrchestrator.reset)
        self.engine.set_swarm()
        self.node = self.engine.add_node("worker")
        self.enterContext(
            patch("apps.deployments.resources.install.get_orchestrator", return_value=self.engine)
        )
        self.enterContext(
            patch("apps.deployments.storage.get_orchestrator", return_value=self.engine)
        )

    def post(self, section, action, status=200, **kwargs):
        response = self.client.post(
            self.url,
            dict(section=section, action=action, **kwargs),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, status, response.content[:400])
        return response


class OperationTests(OperationsFixture, TestCase):
    def test_member_cannot_manage_or_list(self):
        self.client.force_login(get_user_model().objects.create_user("member", is_staff=True))
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.post("settings", "create", 403)
        self.assertEqual(self.client.get("/operations/").status_code, 403)

    def test_shared_settings_encrypted_scoped_rotated_and_snapshot_pinned(self):
        self.post(
            "settings",
            "create",
            scope=f"environment:{self.env.pk}",
            secret=True,
            name="KEY",
            value="unique-secret-123",
        )
        item = shared.listing()[0]
        pk, version = item["id"], item["versions"][0]["id"]
        with connection.cursor() as cursor:
            cursor.execute("select value from deployments_settingversion")
            self.assertNotIn("unique-secret", cursor.fetchone()[0])
        other = Environment.objects.create(project=self.env.project, slug="prod", name="Prod")
        service = Application.objects.create(scope=other, slug="outside")
        self.post(
            "settings", "bind", 400, id=pk, version=version, service=service.pk, target="TOKEN"
        )
        self.post("settings", "bind", id=pk, version=version, service=self.app.pk, target="TOKEN")
        self.post(
            "settings",
            "bind",
            id=pk,
            version=version,
            service=self.app.pk,
            target="/run/secrets/key",
        )
        self.post(
            "settings",
            "bind",
            400,
            id=pk,
            version=version,
            service=self.app.pk,
            target="/run/secrets/../etc",
        )
        job = self.app.deployments.create(state="submitted", spec=snapshot(self.app))
        self.post("settings", "rotate", id=pk, version=version, value="rotated-secret", deploy=True)
        self.post("settings", "rotate", 400, id=pk, version=version, value="stale")
        spec = make_spec(job, self.app.image)
        self.assertEqual(spec.env["TOKEN"], "unique-secret-123")
        self.assertEqual(spec.secrets[0].target, "/run/secrets/key")
        shared.ensure_files(self.engine, job.spec)
        self.assertTrue(self.engine.has_secret(spec.secrets[0].name))
        self.assertEqual(self.app.deployments.first().spec["shared"][0]["value"], "rotated-secret")
        self.assertNotIn("unique-secret", str(AuditEvent.objects.values_list("detail", flat=True)))
        self.assertNotIn(b"rotated-secret", self.client.get(self.url).content)
        self.assertEqual(shared.redact("unique-secret-123", job.spec), "••••")

    def test_stack_idempotency_ownership_and_replanning(self):
        self.post("stacks", "plan", scope=self.env.pk, yaml=MANIFEST)
        fleet = Fleet.objects.get()
        row = fleet.plans.get()
        self.assertNotIn(b"sensitive-value", self.client.get(self.url).content)
        self.assertFalse(fleet.members.exists())
        self.post("stacks", "apply", id=row.pk)
        self.post("stacks", "apply", id=row.pk)
        self.assertEqual(Deployment.objects.count(), 2)
        app = fleet.members.get(slug="web")
        self.assertEqual(app.cpu_millicores, 250)
        self.assertEqual(app.runtime.scaling["maximum"], 4)
        self.assertEqual(app.probes["readiness"]["path"], "/ready")
        self.assertEqual(app.environment["TOKEN"], "sensitive-value")
        self.post("stacks", "plan", 400, scope=self.env.pk, yaml=MANIFEST.replace("web:", "api:"))
        self.post("stacks", "plan", scope=self.env.pk, yaml=MANIFEST)
        app.port = 8081
        app.save()
        self.post("stacks", "apply", 400, id=fleet.plans.latest("id").pk)
        app.refresh_from_db()
        self.assertEqual(app.port, 8081)

    def test_manifest_alias_duplicates_conflicts_and_quota(self):
        for raw in (
            MANIFEST.replace("web:", "web: &foo"),
            MANIFEST.replace("port: 80", "port: 99\n    port: 80"),
            MANIFEST.replace("shop.example.net", "api.example.net"),
            MANIFEST.replace("250m", "one"),
        ):
            self.post("stacks", "plan", 400, scope=self.env.pk, yaml=raw)
        self.env.max_services = 2
        self.env.save()
        self.post("stacks", "plan", 400, scope=self.env.pk, yaml=MANIFEST)
        self.assertFalse(Fleet.objects.exists())

    def test_database_stack_generates_credentials(self):
        raw = (
            MANIFEST.split("  web:")[0] + f"  db:\n    template: postgres\n    node: {self.node.id}"
        )
        self.post("stacks", "plan", scope=self.env.pk, yaml=raw)
        self.post("stacks", "apply", id=Fleet.objects.get().plans.get().pk)
        self.assertTrue(Application.objects.get(slug="db").environment.get("POSTGRES_PASSWORD"))

    def test_git_poll_approval_and_pin(self):
        git = SourceConnection.objects.create(name="Git", kind="git", host="github.com")
        self.post(
            "stacks",
            "connect",
            scope=self.env.pk,
            name="checkout",
            repository="https://github.com/test/app.git",
            branch="main",
            connection=git.pk,
        )
        fleet = Fleet.objects.get()

        def checkout(root, *args, **kwargs):
            root.mkdir()
            (root / "bumblecd.yaml").write_text(MANIFEST)

        with (
            patch.object(fleets, "resolve_branch", return_value="a" * 40) as resolve,
            patch.object(fleets, "checkout", side_effect=checkout),
        ):
            fleets.sync(fleet.pk)
            fleets.sync(fleet.pk)
            row = fleet.plans.get()
            self.assertFalse(Deployment.objects.exists())
            resolve.return_value = "b" * 40
            self.post("stacks", "apply", 400, id=row.pk)
            fleet.refresh_from_db()
            fleet.automatic = True
            fleet.save()
            with (
                patch.object(fleets, "apply_plan", side_effect=DeploymentConflict),
                self.assertRaises(DeploymentConflict),
            ):
                fleets.sync(fleet.pk)
            self.assertEqual(fleet.plans.count(), 2)
            fleets.sync(fleet.pk)
            fleets.sync(fleet.pk)
            self.assertEqual(fleet.plans.count(), 2)
            self.assertEqual(Deployment.objects.count(), 2)

    def test_volume_pinning_offline_checks_and_snapshot_integrity(self):
        v = StorageVolume.objects.create(name="data", source="owned", node=self.node.id)
        self.post("volumes", "attach", id=v.pk, generation=1, service=self.app.pk, target="/data")
        job = create_deployment(self.app, "deploy")
        spec = make_spec(job, self.app.image)
        self.assertIn("node.id == " + self.node.id, spec.placement.constraints)
        self.assertEqual(spec.mounts[0].source, "owned")
        self.post("volumes", "detach", 400, id=v.pk, generation=2)
        job.state = "submitted"
        job.save()
        rt = ServiceRuntime.objects.create(application=self.app, applied=job)
        self.post("volumes", "snapshot", 400, id=v.pk, generation=2)
        rt.stopped = True
        rt.save()
        with patch.object(
            storage, "helper", side_effect=lambda *args, destination: destination.write(b"archive")
        ):
            row = storage.archive(v)
        storage.archive_path(row).write_bytes(b"corrupt")
        with self.assertRaises(PolicyError):
            storage.clone(row, "other", "local")
        self.post("volumes", "detach", id=v.pk, generation=2)
        with self.assertRaises(PolicyError):
            make_spec(job, self.app.image)
        self.app.delete()
        self.assertTrue(StorageVolume.objects.filter(pk=v.pk).exists())

    @override_settings(
        VOLUME_DRIVERS=("local", "team-nfs"),
        VOLUME_PROFILES={
            "team-nfs": {"driver": "local", "options": {"type": "nfs", "device": ":/team/{volume}"}}
        },
    )
    def test_storage_profile_substitutes_unique_export(self):
        with patch.object(storage, "verify"), patch.object(storage, "docker") as docker:
            name = storage.provision(self.node.id, "team-nfs")
            self.assertIn("device=:/team/" + name, docker.call_args.args)
            with self.assertRaises(PolicyError):
                storage.provision(self.node.id, "unlisted")

    def test_logs_redact_rotated_and_unbound_secrets(self):
        from apps.deployments.live_logs import runtime_tail

        for value in ("before-rotation", "after-rotation"):
            self.app.deployments.create(state="submitted", spec={"shared": [{"value": value}]})
        with patch.object(
            self.engine,
            "service_logs",
            return_value=["test before-rotation", "test after-rotation"],
        ):
            self.assertEqual(
                runtime_tail(self.engine, "service-id", self.app), "test ••••\ntest ••••"
            )

    def test_global_recreate(self):
        self.app.global_mode = True
        self.app.recreate = True
        job = Deployment(application=self.app, spec=snapshot(self.app))
        spec = make_spec(job, self.app.image)
        self.assertTrue(spec.global_mode)
        self.assertEqual(spec.update_config.order, "stop-first")

    @override_settings(KUBE_API="https://cluster.invalid")
    def test_kubernetes_dry_run_and_conflict(self):
        fleet = Fleet.objects.create(name="shop", scope=self.env, author=self.owner)
        token = self.folder / "token"
        token.write_text("fake")
        client = MagicMock()
        client.get.return_value.status_code = 404
        client.post.return_value.status_code = 201
        with (
            override_settings(KUBE_TOKEN_FILE=str(token)),
            patch.object(kubernetes.requests, "Session") as session,
        ):
            session.return_value.__enter__.return_value = client
            kubernetes.submit(fleet, [self.app], preview=True)
            self.assertEqual(client.post.call_count, 3)
            for call in client.post.call_args_list:
                self.assertEqual(call.kwargs["params"]["dryRun"], "All")
            client.get.return_value.status_code = 200
            client.get.return_value.json.return_value = {"metadata": {"labels": {}}}
            with self.assertRaises(kubernetes.KubernetesError):
                kubernetes.submit(fleet, [self.app], preview=False)
            client.patch.assert_not_called()

    @override_settings(KUBE_API="https://cluster.invalid")
    def test_kube_stack_plans_validate_and_apply_without_swarm_side_effects(self):
        yaml = """apiVersion: bumblecd.io/v1
kind: Stack
metadata: {name: test}
services:
  web: {image: nginx:alpine, port: 80}
"""
        with patch.object(kubernetes, "submit") as submit:
            self.post("stacks", "plan", target="kubernetes", scope=self.env.pk, yaml=yaml)
            plan = Fleet.objects.get().plans.get()
            self.post("stacks", "apply", id=plan.pk)
            self.post("stacks", "apply", id=plan.pk)
            self.assertEqual(
                [call.kwargs["preview"] for call in submit.call_args_list], [True, True, False]
            )
        self.assertFalse(self.env.services.filter(slug="web").exists())
        self.assertFalse(Deployment.objects.exists())
        self.post("stacks", "plan", 400, target="swarm", scope=self.env.pk, yaml=yaml)

    def test_migrate_retains_the_original_and_failed_copy_preserves_binding(self):
        self.enterContext(
            patch.object(storage, "transfer", side_effect=storage.transfer.call_local)
        )
        dest = self.engine.add_node("worker-2")
        v = StorageVolume.objects.create(
            name="disk", node=self.node.id, source="old", service=self.app, target="/data"
        )
        with (
            patch.object(storage, "archive", return_value=object()),
            patch.object(storage, "clone", side_effect=OSError),
        ):
            with self.captureOnCommitCallbacks(execute=True):
                self.post(
                    "volumes", "migrate", id=v.pk, name="retained", generation=1, node=dest.id
                )
        v.refresh_from_db()
        self.assertEqual((v.source, v.service_id, v.state), ("old", self.app.pk, "failed"))
        with (
            patch.object(storage, "archive", return_value=object()),
            patch.object(storage, "clone", return_value="new"),
        ):
            with self.captureOnCommitCallbacks(execute=True):
                self.post(
                    "volumes", "migrate", id=v.pk, name="retained", generation=1, node=dest.id
                )
        v.refresh_from_db()
        self.assertEqual((v.source, v.service_id, v.node), ("new", self.app.pk, dest.id))
        self.assertEqual(StorageVolume.objects.get(name="retained").source, "old")

    def test_preview_keeps_baseline_readiness_active(self):
        from apps.deployments.reconciliation import inspect_service

        self.app.probes = {"readiness": {"type": "tcp", "port": 80}}
        self.app.save()
        baseline = self.app.deployments.create(
            spec=snapshot(self.app), image=self.app.image, state="submitted"
        )
        ServiceRuntime.objects.create(application=self.app, applied=baseline)
        stable = make_spec(baseline, self.app.image)
        self.engine.create_service(stable)
        self.post("rollouts", "start", service=self.app.pk)
        with patch("apps.deployments.reconciliation.check_tasks") as check:
            inspect_service(self.app.pk, self.engine, set())
        check.assert_called_once()
        self.assertEqual(check.call_args.args[2].name, stable.name)
        self.app.runtime.refresh_from_db()
        self.assertEqual(self.app.runtime.state, "waiting")

    def test_ha_route_mirror_withdraws_only_owned_routes(self):
        from apps.deployments.readiness import mirror_routes

        local = self.folder / "local"
        local.mkdir()
        (local / "operator.yml").write_text("custom")
        (self.folder / "operator.yml").write_text("other")
        (local / "preview-93.yml").write_text("old")
        with override_settings(LOCAL_ROUTES_DIR=str(local)):
            for name in ("service-21.yml", "preview-17.yml"):
                (self.folder / name).write_text("new")
            mirror_routes()
            self.assertEqual((local / "operator.yml").read_text(), "custom")
            self.assertFalse((local / "preview-93.yml").exists())
            self.assertEqual((local / "preview-17.yml").read_text(), "new")
            (self.folder / "service-21.yml").write_text("update")
            mirror_routes()
            self.assertEqual((local / "service-21.yml").read_text(), "update")
            with (
                override_settings(READINESS_DIR=str(self.folder / "missing")),
                self.assertRaises(OSError),
            ):
                mirror_routes()
            self.assertEqual((local / "service-21.yml").read_text(), "update")

    def test_ha_election_releases_connection_when_busy(self):
        from apps.core.locks import LockBusy, operation_lock

        with (
            override_settings(HA=True),
            patch.object(connection._connections["default"], "copy") as copy,
        ):
            session = copy.return_value
            cur = session.cursor.return_value.__enter__.return_value
            cur.fetchone.return_value = (False,)
            with self.assertRaises(LockBusy), operation_lock("service-controller"):
                self.fail("must not enter")
            session.close.assert_called_once()


class RolloutWorkerTests(OperationsFixture, TransactionTestCase):
    """Worker ticks close their DB connections between sweeps."""

    def test_preview_blocks_other_deployments_and_only_routes_when_requested(self):
        baseline = self.app.deployments.create(
            spec=snapshot(self.app), image=self.app.image, state="submitted"
        )
        ServiceRuntime.objects.create(application=self.app, applied=baseline)
        self.post("rollouts", "start", service=self.app.pk)
        row = Rollout.objects.get()
        with self.assertRaises(DeploymentConflict):
            create_deployment(self.app, "deploy")
        rollouts.route(row, ["10.0.0.3"], 25)
        path = self.folder / f"preview-{self.app.pk}.yml"
        services = json.loads(path.read_text())["http"]["services"]
        self.assertEqual(
            [v["weight"] for v in services[f"canary-{row.pk}-split"]["weighted"]["services"]],
            [25, 75],
        )
        self.post("rollouts", "abort", id=row.pk)
        with patch.object(rollouts, "get_orchestrator", return_value=self.engine):
            rollouts.tick(row.pk)
        self.assertFalse(path.exists())
        self.assertTrue(Rollout.objects.get().finished)
        self.assertEqual(self.app.runtime.applied_id, baseline.pk)

    def test_over_threshold_withdraws_without_touching_stable(self):
        baseline = self.app.deployments.create(
            spec=snapshot(self.app), image=self.app.image, state="submitted"
        )
        ServiceRuntime.objects.create(application=self.app, applied=baseline)
        stable = make_spec(baseline, self.app.image)
        self.engine.create_service(stable)
        self.post("rollouts", "start", service=self.app.pk)
        row = Rollout.objects.get()
        name = "canary-" + str(row.pk) + "@file"
        self.enterContext(patch.object(rollouts, "get_orchestrator", return_value=self.engine))
        self.enterContext(patch.object(self.engine, "readiness_available", return_value=True))
        self.enterContext(patch.object(rollouts.probes, "probe", return_value=True))
        self.enterContext(patch.object(rollouts.probes, "task_address", return_value="10.0.1.2"))
        self.enterContext(patch.object(rollouts.time, "sleep"))
        metrics = self.enterContext(patch.object(self.engine, "edge_metrics", return_value=""))
        rollouts.tick(row.pk)
        rollouts.tick(row.pk)
        self.post("rollouts", "traffic", id=row.pk, weight=10)
        rollouts.tick(row.pk)
        row.refresh_from_db()
        self.assertEqual(row.weight, 10)
        for count in (6, 12):
            metrics.return_value = (
                'traefik_service_requests_total{service="' + name + '",code="500"} ' + str(count)
            )
            rollouts.tick(row.pk)
        row.refresh_from_db()
        self.assertTrue(row.finished)
        self.assertIn("error threshold", row.message)
        self.assertEqual(
            self.engine.get_service(stable.name).labels["bumblecd.deployment-id"], str(baseline.pk)
        )
        self.assertEqual(self.app.runtime.applied_id, baseline.pk)
