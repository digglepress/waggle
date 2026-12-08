from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from apps.deployments.models import Application, Deployment, Environment, Project, SourceConnection
from apps.deployments.services import make_spec, snapshot
from orchestrator.convert import container_spec


def mounts_data(rows, initial=0):
    data = {"mounts-TOTAL_FORMS": len(rows), "mounts-INITIAL_FORMS": initial}
    for index, row in enumerate(rows):
        data.update({f"mounts-{index}-{name}": value for name, value in row.items()})
    return data


class ServiceMountsAndEnvironmentTests(TestCase):
    def setUp(self):
        self.client.force_login(get_user_model().objects.create_user("operator", is_staff=True))
        project = Project.objects.create(name="Project", slug="project")
        self.scope = Environment.objects.create(project=project, name="Staging", slug="staging")
        self.registry = SourceConnection.objects.create(name="Docker Hub", host="docker.io", kind="registry")
        self.new = reverse("deployments:new", args=[self.scope.pk, "registry"])
        self.service = {"slug": "web", "connection": self.registry.pk, "image": "nginx:stable",
                        "port": 8080, "replicas": 1}

    def test_create_service_with_mount_types_environment_and_swarm_secrets(self):
        response = self.client.get(self.new)
        self.assertContains(response, "<legend>Volumes</legend>", html=True)
        self.assertContains(response, "<legend>Environment variables</legend>", html=True)
        self.assertNotContains(response, 'name="volumes"')
        response = self.client.post(self.new, {
            **self.service,
            **mounts_data([
                {"type": "volume", "name": "data", "target": "/data", "driver": "local"},
                {"type": "bind", "source": "/srv/input", "target": "/input", "read_only": "on"},
                {"type": "tmpfs", "size_mb": 64, "target": "/cache"},
            ]),
            "variables-TOTAL_FORMS": 1, "variables-INITIAL_FORMS": 0,
            "variables-0-name": "MODE", "variables-0-value": "literal $VALUE",
            "secrets-names": "db-password\napi-key\n",
        })
        self.assertEqual(response.status_code, 302)
        app = Application.objects.get()
        payload = container_spec(make_spec(Deployment(application=app, spec=snapshot(app)), app.image))
        named, bind, temporary = payload["Mounts"]
        self.assertTrue(named["Source"].endswith("-data"))
        self.assertEqual(named["VolumeOptions"]["DriverConfig"], {"Name": "local"})
        self.assertEqual(bind, {"Type": "bind", "Source": "/srv/input", "Target": "/input", "ReadOnly": True})
        self.assertEqual(temporary["TmpfsOptions"]["SizeBytes"], 64 * 1024 * 1024)
        self.assertNotIn("Source", temporary)
        self.assertEqual(payload["Env"], ["MODE=literal $VALUE"])
        self.assertEqual([secret["SecretName"] for secret in payload["Secrets"]], ["db-password", "api-key"])

    def test_manage_existing_volume_and_remove_it_without_changing_history(self):
        app = Application.objects.create(scope=self.scope, connection=self.registry, slug="web", image="nginx:stable",
                                         volumes=[{"name": "data", "target": "/data", "read_only": False}])
        previous = Deployment.objects.create(application=app, spec=snapshot(app))
        url = reverse("deployments:volumes", args=[app.pk])
        self.assertContains(self.client.get(url), 'value="/data"')
        edit = mounts_data([
            {"type": "volume", "name": "data", "target": "/new-data", "read_only": "on"},
            {"type": "tmpfs", "target": "/cache"},
        ], initial=1)
        version = app.updated_at.isoformat()
        self.assertRedirects(self.client.post(url, {**edit, "version": version}), url)
        app.refresh_from_db()
        self.assertEqual([entry["target"] for entry in app.volumes], ["/new-data", "/cache"])
        deleted = mounts_data([{"DELETE": "on"}, {"type": "tmpfs", "target": "/cache"}], initial=2)
        self.client.post(url, {**deleted, "version": version})
        app.refresh_from_db()
        self.assertEqual(len(app.volumes), 2)
        self.assertRedirects(self.client.post(url, {**deleted, "version": app.updated_at.isoformat()}), url)
        app.refresh_from_db()
        previous.refresh_from_db()
        self.assertEqual([entry["target"] for entry in app.volumes], ["/cache"])
        self.assertEqual(previous.spec["volumes"], [{"name": "data", "target": "/data", "read_only": False}])

    def test_rejects_duplicate_targets_and_invalid_bind_paths_on_create(self):
        response = self.client.post(self.new, {
            **self.service, **mounts_data([
                {"type": "volume", "name": "one", "target": "/data"},
                {"type": "volume", "name": "two", "target": "/data"},
            ]),
        })
        self.assertContains(response, "Each mount needs a unique container path.")
        response = self.client.post(self.new, {
            **self.service, **mounts_data([{"type": "bind", "source": "../host", "target": "/data"}]),
        })
        self.assertContains(response, "Enter an absolute path on the host.")
        self.assertFalse(Application.objects.exists())

    def test_variables_tab_manages_swarm_secret_names_and_keeps_existing_values(self):
        app = Application.objects.create(scope=self.scope, connection=self.registry, slug="web", image="nginx:stable",
                                         environment={"MODE": "current"}, secret_names=["old-secret"])
        url = reverse("deployments:variables", args=[app.pk]) + "?mode=text"
        self.assertContains(self.client.get(url), "old-secret")
        self.assertEqual(self.client.post(url, {
            "variables": "MODE=current", "secrets-names": "new-secret",
        }).status_code, 302)
        app.refresh_from_db()
        self.assertEqual(app.environment, {"MODE": "current"})
        self.assertEqual(app.secret_names, ["new-secret"])
        self.client.post(url, {"variables": "MODE=updated"})
        app.refresh_from_db()
        self.assertEqual(app.secret_names, ["new-secret"])
