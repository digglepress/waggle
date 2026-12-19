import base64
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.deployments.models import Application, Deployment, Environment, Project, SourceConnection
from apps.deployments.services import _built_image_auth, build_image, snapshot


@override_settings(REGISTRY_HOST="", OBJECT_PREFIX="bumblecd")
class RegistryConnectionsTests(TestCase):
    def setUp(self):
        self.client.force_login(get_user_model().objects.create_user("operator", is_staff=True))
        project = Project.objects.create(name="Project", slug="project")
        self.scope = Environment.objects.create(project=project, name="Staging", slug="staging")
        self.source = SourceConnection.objects.create(kind="git", name="GitHub", host="github.com")

    def test_create_edit_and_remove_registry_from_build_workflow(self):
        url = reverse("deployments:new_connection", args=["registry"])
        response = self.client.post(f"{url}?environment={self.scope.pk}&for=build", {
            "name": "Docker Hub", "host": "docker.io", "username": "robot", "credential": "secret",
            "registry_namespace": "team",
        })
        registry = SourceConnection.objects.get(kind="registry")
        self.assertRedirects(response, reverse("deployments:new", args=[self.scope.pk, "git"],
                                               query={"build_registry": registry.pk}))
        panel = self.client.get("/api/ui/v1/panels" + response.url.removeprefix("/apps"))
        self.assertNotContains(panel, "BUMBLECD_REGISTRY_HOST")
        fields = {field["name"]: field for field in panel.json()["sections"][0]["fields"]}
        self.assertEqual(fields["build_registry"]["label"], "Build registry")
        self.assertEqual(fields["build_registry"]["value"], str(registry.pk))
        self.assertIn({"label": "Integrations", "href": f"/apps/integrations/?environment={self.scope.pk}#git"},
                      panel.json()["links"])
        edit = reverse("deployments:edit_connection", args=[registry.pk])
        self.assertNotContains(self.client.get(edit), 'value="secret"')
        updated = self.client.post(edit, {"name": "Updated", "username": "robot", "registry_namespace": "team/dev"})
        self.assertRedirects(updated, "/apps/integrations/#registries")
        registry.refresh_from_db()
        self.assertEqual((registry.registry_namespace, registry.credential), ("team/dev", "secret"))
        remove = reverse("deployments:remove_registry", args=[registry.pk])
        app = Application.objects.create(scope=self.scope, slug="web", connection=self.source, build_registry=registry)
        self.assertEqual(self.client.get(remove).status_code, 405)
        self.assertRedirects(self.client.post(remove), "/apps/integrations/#registries")
        self.assertTrue(SourceConnection.objects.filter(pk=registry.pk).exists())
        app.build_registry = None
        app.save(update_fields=["build_registry"])
        self.assertRedirects(self.client.post(remove), "/apps/integrations/#registries")
        self.assertFalse(SourceConnection.objects.filter(pk=registry.pk).exists())

    def test_build_uses_saved_namespace_and_temporary_credentials(self):
        registry = SourceConnection.objects.create(
            kind="registry", name="Builds", host="docker.io", username="robot",
            credential="push-token", registry_namespace="team",
        )
        app = Application.objects.create(
            scope=self.scope, slug="web", connection=self.source, build_registry=registry,
            repository="https://github.com/team/web.git", revision="a" * 40,
        )
        job = Deployment.objects.create(application=app, spec=snapshot(app))
        registry.registry_namespace = "new-team"
        registry.save(update_fields=["registry_namespace"])
        configuration = None

        def fake_build(command, *, env, log_path, timeout):
            nonlocal configuration
            self.assertIn(f"docker.io/team/bumblecd-service-{app.pk}-web:deploy-{job.pk}", command)
            self.assertNotIn("push-token", str(command))
            configuration = Path(env["DOCKER_CONFIG"])
            config = json.loads((configuration / "config.json").read_text())
            key = "https://index.docker.io/v1/"
            self.assertEqual(base64.b64decode(config["auths"][key]["auth"]), b"robot:push-token")
            self.assertEqual(config["credHelpers"][key], "")
            self.assertEqual(config["credsStore"], "existing")
            Path(command[command.index("--metadata-file") + 1]).write_text(json.dumps({
                "containerimage.digest": "sha256:" + "a" * 64,
            }))

        with TemporaryDirectory() as folder:
            settings_file = Path(folder) / "config.json"
            settings_file.write_text('{"credsStore": "existing"}')
            with patch.dict("os.environ", {"DOCKER_CONFIG": folder}), \
                    patch("apps.deployments.services.run_build", side_effect=fake_build):
                image = build_image(job, self.source)
            self.assertEqual(settings_file.read_text(), '{"credsStore": "existing"}')
        self.assertFalse(configuration.exists())
        self.assertEqual(_built_image_auth(job.spec, image).password, "push-token")
