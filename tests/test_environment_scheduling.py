from unittest.mock import Mock, patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase
from docker.errors import APIError

from apps.deployments.models import (
    Application,
    Deployment,
    Environment,
    Project,
    ServiceRuntime,
    SourceConnection,
)
from apps.deployments.queueing import DeploymentConflict, create_deployment
from apps.deployments.reconciliation import reconnect_networks
from apps.deployments.scheduling import (
    PolicyError,
    check_quota,
    check_revision,
    discovery_alias,
    network_name,
    scheduling_errors,
    usage,
)
from apps.deployments.services import make_spec, snapshot
from apps.servers.models import Server
from orchestrator.convert import task_template
from orchestrator.errors import OrchestratorError
from orchestrator.fake import FakeOrchestrator
from orchestrator.swarm import SwarmOrchestrator


class EnvironmentScheduling(TestCase):
    def setUp(self):
        self.client.force_login(get_user_model().objects.create_superuser("owner"))
        self.project = Project.objects.create(name="Demo", slug="demo")
        self.env = Environment.objects.create(project=self.project, slug="one", name="One")
        self.registry = SourceConnection.objects.create(
            kind="registry", name="Hub", host="docker.io"
        )
        self.app = Application.objects.create(
            scope=self.env,
            slug="api",
            connection=self.registry,
            image="nginx:stable",
            cpu_millicores=500,
            memory_mb=128,
            replicas=2,
            reserve_cpu_millicores=125,
            reserve_memory_mb=32,
            node_role="worker",
            required_labels="storage=ssd, region=lagos",
            spread_by="zone",
            max_per_node=1,
            volumes=[{"name": "data", "target": "/data"}],
        )
        self.url = f"/api/ui/v1/environments/{self.env.pk}/"
        self.engine = FakeOrchestrator()
        self.engine.reset()
        self.addCleanup(FakeOrchestrator.reset)
        info = self.engine.set_swarm()
        self.node = self.engine.add_node(
            "one", labels={"bumblecd.internal": "kept", "region": "lagos"}
        )
        server = Server.objects.create(
            name="one",
            address=self.node.address,
            swarm_node_id=self.node.id,
            cluster_id=info.cluster_id,
        )
        self.labels_url = f"/api/ui/v1/servers/{server.pk}/labels/"
        self.enterContext(
            patch("apps.deployments.management_api.get_orchestrator", return_value=self.engine)
        )

    def post(self, url, data, status=200):
        reply = self.client.post(url, data, content_type="application/json")
        self.assertEqual(reply.status_code, status, reply.content[:500])
        return reply.json()

    def test_workload_network_and_placement(self):
        job = Deployment.objects.create(application=self.app, spec=snapshot(self.app))
        spec = make_spec(job, self.app.image)
        template = task_template(spec)
        network = network_name(self.env)
        self.assertNotEqual(network, settings.PROXY_NETWORK)
        self.assertEqual(spec.networks, (network,))
        self.assertEqual(template["Networks"], [{"Target": network, "Aliases": ["api"]}])
        self.assertEqual(
            template["Resources"]["Reservations"],
            {"NanoCPUs": 125000000, "MemoryBytes": 32 * 1024**2},
        )
        self.assertEqual(
            template["Placement"]["Constraints"],
            [
                "node.role == worker",
                "node.labels.storage == ssd",
                "node.labels.region == lagos",
            ],
        )
        self.assertEqual(template["Placement"]["MaxReplicas"], 1)
        self.assertEqual(
            template["Placement"]["Preferences"],
            [{"Spread": {"SpreadDescriptor": "node.labels.zone"}}],
        )
        self.assertEqual(spec.update_config.order, "stop-first")
        second = Environment.objects.create(project=self.project, slug="two", name="Two")
        self.assertNotEqual(network_name(second), network)
        self.assertNotEqual(discovery_alias("web"), "web")
        self.env.private_network = False
        self.env.save()
        with self.assertRaisesRegex(PolicyError, "network changed"):
            check_revision(self.app, job.spec)
        job.spec.pop("network")
        legacy = task_template(make_spec(job, self.app.image))
        self.assertEqual(legacy["Networks"], [{"Target": settings.PROXY_NETWORK}])

    def test_validation_and_service_form_enforcement(self):
        errors = scheduling_errors(
            dict(
                memory_mb=50,
                reserve_memory_mb=51,
                cpu_millicores=100,
                reserve_cpu_millicores=200,
                spread_by="node == x",
                required_labels="region=us,region=eu",
            )
        )
        self.assertEqual(
            set(errors),
            {"reserve_cpu_millicores", "reserve_memory_mb", "spread_by", "required_labels"},
        )
        self.assertIn("node_role", scheduling_errors({"node_role": "worker"}, managed=True))
        url = f"/api/ui/v1/panels/environments/{self.env.pk}/new/registry/"
        data = dict(
            slug="second", image="nginx", port="80", connection=str(self.registry.pk), replicas="1"
        )
        self.assertIn(
            "reservation",
            str(self.post(url, dict(data, memory_mb="64", reserve_memory_mb="128"), 400)),
        )
        self.env.max_services = 1
        self.env.save()
        self.assertIn("quota", str(self.post(url, data, 400)))
        self.assertEqual(self.env.services.count(), 1)

    def test_live_and_inflight_settings_cannot_be_freed_by_smaller_draft(self):
        spec = snapshot(self.app)
        job = Deployment.objects.create(application=self.app, spec=spec, state="submitted")
        runtime = ServiceRuntime.objects.create(application=self.app, applied=job, stopped=False)
        self.app.replicas = 1
        self.app.volumes = []
        self.app.save()
        self.assertEqual(
            usage(self.env), {"services": 1, "cpu_millicores": 1000, "memory_mb": 256, "volumes": 1}
        )
        self.env.max_memory_mb = 200
        with self.assertRaisesRegex(PolicyError, "quota"):
            check_quota(self.env)
        runtime.stopped = True
        runtime.save()
        check_quota(self.env)
        job = Deployment.objects.create(application=self.app, spec=spec)
        with self.assertRaisesRegex(PolicyError, "quota"):
            check_quota(self.env)
        job.state = "failed"
        job.save()
        self.app.memory_mb = None
        with self.assertRaisesRegex(PolicyError, "per-replica"):
            check_quota(self.env, [self.app])

    def test_policy_updates_conflicts_and_migration_guard(self):
        policy = self.client.get(self.url).json()["policy"]
        url = self.url + "policy/"
        policy["limits"]["volumes"] = 0
        self.assertIn("quota", self.post(url, policy, 400)["error"])
        policy["limits"]["volumes"] = 1
        saved = self.post(url, policy)
        self.post(url, policy, 409)
        saved["private"] = False
        self.post(url, saved, 400)
        saved["confirm_network"] = True
        job = Deployment.objects.create(
            application=self.app, state="submitted", spec=snapshot(self.app)
        )
        runtime = ServiceRuntime.objects.create(application=self.app, applied=job, stopped=False)
        self.post(url, saved, 409)
        runtime.stopped = True
        runtime.save()
        self.assertFalse(self.post(url, saved)["private"])

    def test_permissions(self):
        self.client.force_login(get_user_model().objects.create_user("staff", is_staff=True))
        self.post(self.url + "policy/", {}, 403)
        self.assertEqual(self.client.get(self.labels_url).status_code, 403)
        self.post(self.labels_url, {}, 403)

    def test_label_updates_preserve_system_labels_and_reject_stale_changes(self):
        previous = self.client.get(self.labels_url).json()["labels"]
        self.assertEqual(previous, {"region": "lagos"})
        self.post(self.labels_url, dict(previous=previous, labels="bumblecd.internal=bad"), 400)
        change = dict(previous=previous, labels="storage=ssd")
        self.assertEqual(self.post(self.labels_url, change)["labels"], {"storage": "ssd"})
        self.assertEqual(
            self.engine.nodes[self.node.id].labels, {"bumblecd.internal": "kept", "storage": "ssd"}
        )
        self.post(self.labels_url, change, 409)

    def test_historical_rollback_cannot_exceed_current_quota(self):
        old = Deployment.objects.create(
            application=self.app,
            state="submitted",
            image=self.app.image,
            spec={**snapshot(self.app), "replicas": 3},
        )
        self.env.max_memory_mb = 256
        self.env.save()
        with self.assertRaisesRegex(DeploymentConflict, "quota"):
            create_deployment(self.app, Deployment.Operation.ROLLBACK, target=old)
        self.assertEqual(self.app.deployments.count(), 1)

    def test_reconnects_management_after_upgrade_without_redeploying_services(self):
        engine = Mock()
        job = Deployment.objects.create(
            application=self.app, state="submitted", spec=snapshot(self.app)
        )
        runtime = ServiceRuntime.objects.create(application=self.app, applied=job)
        reconnect_networks(engine)
        engine.ensure_environment_network.assert_called_once_with(
            network_name(self.env), routed=False
        )
        engine.reset_mock()
        self.app.domains.create(hostname="app.example.org")
        reconnect_networks(engine)
        engine.ensure_environment_network.assert_called_once_with(
            network_name(self.env), routed=True
        )
        engine.reset_mock()
        runtime.stopped = True
        runtime.save()
        reconnect_networks(engine)
        self.assertEqual(engine.mock_calls, [])
        self.assertEqual(self.app.deployments.count(), 1)

    def test_waits_for_swarm_to_allocate_the_overlay_driver(self):
        engine = SwarmOrchestrator()
        engine._client = Mock()
        name = network_name(self.env)
        network = Mock(attrs={
            "Driver": "", "Attachable": True, "Scope": "swarm",
            "Labels": {"bumblecd.environment": name, "bumblecd.managed": "true"},
        })
        network.name = name
        engine.client.networks.list.return_value = []
        engine.client.networks.create.return_value = network
        engine.client.containers.list.return_value = [
            Mock(
                labels={"bumblecd.environment-access": role},
                attrs={"NetworkSettings": {"Networks": {}}},
            ) for role in ("web", "worker")
        ]
        network.reload.side_effect = lambda: network.attrs.update(Driver="overlay")
        self.assertEqual(engine.ensure_environment_network(name, routed=False), network.id)
        network.reload.assert_called_once_with()
        self.assertEqual(network.connect.call_count, 2)

    def test_network_ownership_and_targeted_management_access(self):
        engine = SwarmOrchestrator()
        engine._client = Mock()
        network = Mock(attrs={"Driver": "overlay", "Attachable": True, "Scope": "swarm"})
        network.name = network_name(self.env)
        engine.client.networks.list.return_value = [network]
        with self.assertRaises(OrchestratorError):
            engine.ensure_environment_network(network.name, routed=True)
        network.attrs["Labels"] = {"bumblecd.environment": network.name}
        with self.assertRaises(OrchestratorError):
            engine.ensure_environment_network(network.name, routed=False)
        network.attrs["Labels"]["bumblecd.managed"] = "true"
        engine.client.networks.list.side_effect = [[], [network]]
        engine.client.networks.create.side_effect = APIError(
            "name conflicts with an existing object", response=Mock(status_code=500)
        )
        containers = [
            Mock(
                id=role,
                labels={"bumblecd.environment-access": role},
                attrs={"NetworkSettings": {"Networks": {}}},
            )
            for role in ("edge", "web", "worker", "other")
        ]
        containers.append(
            Mock(labels={"bumblecd.environment-access": "web", "com.docker.swarm.task.id": "foreign"})
        )
        engine.client.containers.list.return_value = containers
        engine.ensure_environment_network(network.name, routed=False)
        self.assertEqual(
            [call.args[0] for call in network.connect.call_args_list], ["web", "worker"]
        )
