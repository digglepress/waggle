from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from apps.deployments.database_templates import DATABASE_TEMPLATES
from apps.deployments.models import Application, Deployment, Environment, Project
from apps.deployments.services import DeploymentError, deploy, make_spec, snapshot
from orchestrator.types import NodeInfo


class DatabaseTemplateTests(TestCase):
    def test_each_template_creates_a_private_service_with_pinned_storage(self):
        user = get_user_model().objects.create_user("operator", is_staff=True)
        self.client.force_login(user)
        project = Project.objects.create(name="Example", slug="example")
        scope = Environment.objects.create(project=project, name="Staging", slug="staging")
        node = NodeInfo("node-id", "worker", "worker", "active", "ready", "10.0.0.2")
        resource_url = reverse("deployments:choose_source", args=[scope.pk])
        self.assertRedirects(self.client.get(reverse("deployments:database_catalog", args=[scope.pk])), resource_url)
        self.assertEqual(self.client.get(resource_url).context["bootstrap"]["screen"], "catalog")
        page = self.client.get(f"/api/ui/v1/environments/{scope.pk}/catalog/")
        self.assertCountEqual([engine["key"] for engine in page.json()["engines"]], DATABASE_TEMPLATES)
        with patch("apps.deployments.database_views.get_orchestrator") as orchestrator:
            orchestrator.return_value.list_nodes.return_value = [node]
            for key, engine in DATABASE_TEMPLATES.items():
                with self.subTest(engine=key):
                    url = reverse("deployments:configure_database", args=[scope.pk, key])
                    self.assertContains(page, engine.name)
                    self.assertIn(key, {value["key"] for value in page.json()["engines"]})
                    panel = self.client.get(url).context["bootstrap"]["panelPath"]
                    self.assertContains(self.client.get("/api/ui/v1/" + panel), engine.image)
                    reply = self.client.post(url, {
                        "slug": key, "node": node.id, "username": "bumblecd", "database": "bumblecd",
                    })
                    self.assertEqual(reply.status_code, 302)
                    app = Application.objects.get(scope=scope, slug=key)
                    job = Deployment(application=app, spec=snapshot(app))
                    spec = make_spec(job, app.image)
                    with patch("apps.deployments.services.get_orchestrator") as client:
                        client.return_value.get_service.return_value = None
                        self.assertEqual(deploy(job), engine.image)
                        client.return_value.create_service.assert_called_once()
                        job.spec["image"] = "private.example.org/custom:latest"
                        with self.assertRaisesMessage(DeploymentError, "Connect a source"):
                            deploy(job)
                    self.assertEqual(app.port, engine.port)
                    self.assertEqual(spec.placement.constraints, ("node.id == node-id",))
                    self.assertEqual(spec.update_config.order, "stop-first")
                    self.assertEqual(spec.replicas, 1)
                    self.assertEqual(spec.mounts[0].target, engine.data_path)
                    self.assertFalse(spec.ports)
                    self.assertNotIn("traefik.enable", spec.labels)
                    self.assertTrue(app.environment[engine.password_key])
                    self.assertNotContains(self.client.get(reply["Location"]), app.environment[engine.password_key])
