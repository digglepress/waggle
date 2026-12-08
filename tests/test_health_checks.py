from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from apps.deployments.models import Application, Deployment, Environment, Project, SourceConnection
from apps.deployments.services import make_spec, snapshot


class HealthCheckTests(TestCase):
    def setUp(self):
        self.client.force_login(get_user_model().objects.create_user("operator", is_staff=True))
        project = Project.objects.create(name="Project", slug="project")
        self.scope = Environment.objects.create(project=project, name="Staging", slug="staging")
        self.registry = SourceConnection.objects.create(kind="registry", name="Docker Hub", host="docker.io")

    def test_create_then_manage_health_checks_in_separate_tab(self):
        new = reverse("deployments:new", args=[self.scope.pk, "registry"])
        self.assertContains(self.client.get(new), "<legend>Health checks</legend>", html=True)
        base = {"slug": "web", "connection": self.registry.pk, "image": "nginx:stable", "port": 8080, "replicas": 1}
        self.assertEqual(self.client.post(new, {**base, "healthcheck": "test -f /ready"}).status_code, 302)
        app = Application.objects.get()
        self.assertEqual(app.healthcheck, "test -f /ready")
        settings = reverse("deployments:edit", args=[app.pk])
        self.assertNotContains(self.client.get(settings), 'name="healthcheck"')
        self.client.post(settings, {**base, "healthcheck": "ignored"})
        app.refresh_from_db()
        self.assertEqual(app.healthcheck, "test -f /ready")
        health = reverse("deployments:health_checks", args=[app.pk])
        self.assertContains(self.client.get(health), "test -f /ready")
        self.assertRedirects(self.client.post(health, {"healthcheck": "true", "health_interval": 20}), health)
        app.refresh_from_db()
        job = Deployment(application=app, spec=snapshot(app))
        spec = make_spec(job, app.image)
        self.assertEqual((spec.healthcheck.command, spec.healthcheck.interval_s), ("true", 20))
        self.assertEqual((app.port, app.health_timeout), (8080, 5))
        self.assertRedirects(self.client.post(health, {"healthcheck": ""}), health)
        app.refresh_from_db()
        self.assertEqual(app.healthcheck, "")
