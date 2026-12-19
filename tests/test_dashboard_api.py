from django.contrib.auth import get_user_model
from django.db import connection
from django.middleware.csrf import _get_new_csrf_string, _mask_cipher_secret
from django.test import Client, TestCase, override_settings

from apps.core.models import TeamMemberAccess, TeamRole
from apps.deployments.models import Application, Environment, Project


class DashboardApiTests(TestCase):
    def setUp(self):
        self.client = Client(enforce_csrf_checks=True)
        self.staff = get_user_model().objects.create_user("operator", is_staff=True)
        self.reader = get_user_model().objects.create_user("reader")
        project = Project.objects.create(name="Example", slug="example")
        scope = Environment.objects.create(project=project, name="Production", slug="production")
        self.app = Application.objects.create(
            scope=scope, slug="web", image="nginx:alpine", environment={"SECRET": "private-value"},
        )

    def assign_operator(self):
        self.app.assigned_members.add(self.staff)
        role = TeamRole.objects.create(name="Operator", slug="operator", permissions=[
            "services.view", "services.use_terminal", "services.browse_files", "backups.manage", "resources.credentials",
            "projects.manage", "databases.manage",
        ])
        TeamMemberAccess.objects.create(user=self.staff, role=role)

    def test_read_endpoints_require_session_and_omit_secrets(self):
        url = f"/api/ui/v1/environments/{self.app.scope_id}/"
        self.assertEqual(self.client.get(url).status_code, 403)
        self.client.force_login(self.reader)
        response = self.client.get(url)
        self.assertContains(response, self.app.slug)
        self.assertNotContains(response, "private-value")
        self.assertEqual(response["Cache-Control"], "no-store")

    def test_overview_lists_recent_projects_services_and_databases(self):
        from unittest.mock import patch

        from apps.core.orchestration import ClusterStatus

        database = Application.objects.create(
            scope=self.app.scope, slug="primary-db", image="postgres:17", database_engine="postgres",
        )
        database.assigned_members.add(self.reader)
        self.client.force_login(self.reader)
        with patch("apps.deployments.ui_api.cluster_status", return_value=ClusterStatus(ok=False)):
            response = self.client.get("/api/ui/v1/overview/")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["recent_projects"][0]["name"], "Example")
        services = {item["id"]: item for item in payload["recent_services"]}
        self.assertEqual(services[self.app.pk]["database"], False)
        self.assertEqual(services[database.pk]["database"], True)
        self.assertEqual([item["id"] for item in payload["recent_databases"]], [database.pk])

    def test_creation_requires_staff_and_valid_masked_csrf_token(self):
        url = "/api/ui/v1/projects/"
        self.client.force_login(self.staff)
        self.assertEqual(self.client.post(url, {"name": "Another project"}).status_code, 403)
        secret = _get_new_csrf_string()
        self.client.cookies["csrftoken"] = secret
        headers = {"X-CSRFToken": _mask_cipher_secret(secret)}
        self.client.force_login(self.reader)
        self.assertEqual(self.client.post(url, {"name": "Another project"}, headers=headers).status_code, 403)
        self.client.force_login(self.staff)
        self.assertEqual(self.client.post(url, {"name": "Another project"}, headers=headers).status_code, 201)
        project = Project.objects.get(slug="another-project")
        self.assertSetEqual(
            set(project.environments.values_list("slug", flat=True)),
            {"production", "staging", "testing"},
        )

    @override_settings(REACT_DASHBOARD=False)
    def test_react_dashboard_remains_the_only_management_ui(self):
        self.client.force_login(self.staff)
        self.assertContains(self.client.get("/apps/"), "bumblecd-bootstrap")

    def test_management_read_endpoints_require_staff(self):
        self.client.force_login(self.reader)
        for url in ("integrations/", "registries/", "servers/add/", f"services/{self.app.pk}/files/"):
            with self.subTest(url=url):
                self.assertEqual(self.client.get("/api/ui/v1/" + url).status_code, 403)

    def test_integrations_preserves_links_and_service_context(self):
        self.client.force_login(self.staff)
        for path, fragment in (("git-integrations", "git"), ("connections", "registries"), ("backup-storage", "s3")):
            with self.subTest(path=path):
                self.assertRedirects(
                    self.client.get(f"/apps/{path}/?environment={self.app.scope_id}"),
                    f"/apps/integrations/?environment={self.app.scope_id}#{fragment}",
                )

    def test_integrations_respects_backup_only_access(self):
        from apps.core.models import TeamMemberAccess, TeamRole

        role = TeamRole.objects.create(name="Backup reader", slug="backup-reader", permissions=["backups.view"])
        access = TeamMemberAccess.objects.create(user=self.staff, role=role)
        self.client.force_login(self.staff)
        page = self.client.get("/apps/integrations/")
        self.assertEqual(page.context["bootstrap"]["integrationPermissions"], ["backups.view"])
        self.assertEqual(self.client.get("/api/ui/v1/backup-storage/").status_code, 200)
        self.assertEqual(self.client.get("/api/ui/v1/integrations/").status_code, 403)
        self.assertEqual(self.client.get("/api/ui/v1/registries/").status_code, 403)
        access.overrides = {"backups.view": False}
        access.save()
        self.assertEqual(self.client.get("/apps/integrations/").status_code, 403)

    def test_management_actions_enforce_csrf_and_scope(self):
        from unittest.mock import patch

        from apps.deployments.models import DatabaseBackupRun

        self.client.force_login(self.staff)
        self.assign_operator()
        self.app.database_engine = "postgres"
        self.app.save(update_fields=["database_engine"])
        base = f"/api/ui/v1/services/{self.app.pk}/"
        secret = _get_new_csrf_string()
        self.client.cookies["csrftoken"] = secret
        headers = {"X-CSRFToken": _mask_cipher_secret(secret)}
        self.assertEqual(self.client.post(base + "backups/", {"action": "backup"}).status_code, 403)
        self.assertEqual(self.client.post(base + "backups/", {"action": "restore", "source": 123, "target": "test"},
                                          headers=headers).status_code, 404)
        with patch("apps.deployments.management_api.enqueue") as enqueue, self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(base + "backups/", {"action": "backup"}, headers=headers)
        self.assertEqual(response.status_code, 202)
        enqueue.assert_called_once()
        self.assertTrue(DatabaseBackupRun.objects.filter(application=self.app, state="queued").exists())
        with patch("apps.deployments.terminal_views.run_terminal", return_value={
            "output": "test output", "exit_code": 0, "truncated": False,
        }) as terminal:
            self.assertEqual(self.client.post(base + "terminal/", {"task": "replica", "command": "pwd"},
                                              headers=headers).json()["output"], "test output")
        terminal.assert_called_once()

    def test_registry_reads_never_return_stored_credentials(self):
        from apps.deployments.models import SourceConnection

        registry = SourceConnection.objects.create(
            name="Internal registry", kind=SourceConnection.Kind.REGISTRY, host="registry.example.org",
            username="operator", credential="secret-registry-token",
        )
        self.client.force_login(self.staff)
        for path in ("registries/", f"registries/{registry.pk}/"):
            response = self.client.get("/api/ui/v1/" + path)
            self.assertContains(response, "Internal registry")
            self.assertNotContains(response, "secret-registry-token")

    def test_runtime_settings_keep_encrypted_values_and_guard_the_database_mount(self):
        self.client.force_login(self.staff)
        self.assign_operator()
        self.app.database_engine = "postgres"
        self.app.volumes = [{"name": "data", "target": "/var/lib/postgresql/data"}]
        self.app.save(update_fields=["database_engine", "volumes", "updated_at"])
        secret = _get_new_csrf_string()
        self.client.cookies["csrftoken"] = secret
        headers = {"X-CSRFToken": _mask_cipher_secret(secret)}
        base = f"/api/ui/v1/services/{self.app.pk}/"
        variable_view = self.client.get(base + "variables/")
        self.assertEqual(variable_view["Cache-Control"], "no-store")
        self.assertEqual(variable_view.json()["items"][0]["name"], "SECRET")
        version = variable_view.json()["version"]
        saved = self.client.post(base + "variables/", {
            "variables": "TOKEN=example-token", "version": version,
        }, headers=headers, content_type="application/json")
        self.assertEqual(saved.status_code, 200)
        self.app.refresh_from_db()
        self.assertEqual(self.app.environment, {"TOKEN": "example-token"})
        structured_version = saved.json()["version"]
        structured = self.client.post(base + "variables/", {
            "items": [{
                "name": "TOKEN", "value": "rotated-token",
                "value_type": "single", "interpolation": "literal", "buildtime": False, "runtime": True,
            }, {
                "name": "APP_MODE", "value": "production",
            }],
            "version": structured_version,
        }, headers=headers, content_type="application/json")
        self.assertEqual(structured.status_code, 200)
        self.app.refresh_from_db()
        self.assertEqual(self.app.environment, {"TOKEN": "rotated-token", "APP_MODE": "production"})
        self.assertEqual(self.app.environment_meta["TOKEN"]["interpolation"], "literal")
        with connection.cursor() as cursor:
            cursor.execute("SELECT environment FROM deployments_application WHERE id = %s", [self.app.pk])
            raw_environment = cursor.fetchone()[0]
        self.assertTrue(str(raw_environment).startswith("enc:v1:"))
        self.assertEqual(self.client.post(base + "volumes/", {
            "mounts": [], "version": version,
        }, headers=headers, content_type="application/json").status_code, 409)
        self.assertEqual(self.client.post(base + "volumes/", {
            "mounts": [], "version": structured.json()["version"],
        }, headers=headers, content_type="application/json").status_code, 400)

    def test_oauth_handoff_returns_to_react_service_creation_without_leaking_tokens(self):
        from unittest.mock import patch
        from urllib.parse import parse_qs, urlsplit

        from apps.deployments import git_oauth

        self.client.force_login(self.staff)
        secret = _get_new_csrf_string()
        self.client.cookies["csrftoken"] = secret
        headers = {"X-CSRFToken": _mask_cipher_secret(secret)}
        with self.settings(GIT_OAUTH_CLIENTS={"github": ("test-client", "private-client-secret")}):
            start = self.client.post("/apps/connections/git/github/connect/", {
                "environment": self.app.scope_id,
            }, headers=headers)
            state = parse_qs(urlsplit(start["Location"]).query)["state"][0]
            with patch.object(git_oauth, "exchange", return_value={"credential": "private-access-token"}), patch.object(
                git_oauth, "account", return_value=("77", "preview-account"),
            ):
                callback = self.client.get("/apps/connections/git/github/callback/", {"state": state, "code": "fixture"})
        self.assertEqual(callback.status_code, 302)
        path, query = callback["Location"].split("?", 1)
        prefix = f"/apps/environments/{self.app.scope_id}/new/git/"
        self.assertEqual(path, prefix)
        panel = self.client.get("/api/ui/v1/panels" + prefix.removeprefix("/apps") + "?" + query)
        self.assertContains(panel, "preview-account")
        self.assertNotContains(panel, "private-access-token")
        self.assertNotContains(panel, "private-client-secret")
        self.assertEqual(len(panel.json()["git_accounts"]), 1)

    def test_onboarding_api_queues_shared_worker_without_exposing_private_key(self):
        from unittest.mock import patch

        from apps.servers.models import Server, SSHKey

        key = SSHKey.objects.create(name="Fixture SSH key", private_key="private-fixture")
        self.client.force_login(self.staff)
        secret = _get_new_csrf_string()
        self.client.cookies["csrftoken"] = secret
        headers = {"X-CSRFToken": _mask_cipher_secret(secret)}
        url = "/api/ui/v1/servers/add/"
        self.assertNotContains(self.client.get(url), "private-fixture")
        with patch("apps.servers.views.bootstrap_server") as enqueue:
            response = self.client.post(url, {
                "name": "worker-fixture", "address": "192.0.2.1", "ssh_port": 22, "ssh_user": "root",
                "ssh_key": key.pk, "role": "worker", "labels": '{"zone":"test"}',
            }, headers=headers, content_type="application/json")
        self.assertEqual(response.status_code, 201)
        server = Server.objects.get(name="worker-fixture")
        self.assertEqual(server.status, Server.Status.PROVISIONING)
        self.assertEqual(server.labels, {"zone": "test"})
        enqueue.assert_called_once_with(server.pk)

    def test_restore_request_queues_only_a_ready_backup_from_the_same_service(self):
        from unittest.mock import patch

        from apps.deployments.models import DatabaseBackupRun

        self.assign_operator()
        self.app.database_engine = "postgres"
        self.app.save(update_fields=["database_engine"])
        source = DatabaseBackupRun.objects.create(application=self.app, state="ready")
        self.client.force_login(self.staff)
        secret = _get_new_csrf_string()
        self.client.cookies["csrftoken"] = secret
        endpoint = f"/api/ui/v1/services/{self.app.pk}/backups/"
        with patch("apps.deployments.management_api.enqueue") as enqueue, self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(endpoint, {
                "action": "restore", "source": source.pk, "target": "recovered",
            }, headers={"X-CSRFToken": _mask_cipher_secret(secret)}, content_type="application/json")
        self.assertEqual(response.status_code, 202)
        run = DatabaseBackupRun.objects.get(source=source)
        self.assertEqual(run.target, "recovered")
        self.assertEqual(run.application_id, self.app.pk)
        enqueue.assert_called_once_with(run)

    def test_domain_panel_updates_and_deletes_through_the_deployment_queue(self):
        from unittest.mock import patch

        from apps.deployments.models import Deployment

        self.client.force_login(self.staff)
        domain = self.app.domains.create(hostname="before.example.org")
        url = f"/api/ui/v1/panels/services/{self.app.pk}/domains/{domain.pk}/"
        secret = _get_new_csrf_string()
        self.client.cookies["csrftoken"] = secret
        headers = {"X-CSRFToken": _mask_cipher_secret(secret)}
        self.assertEqual(self.client.post(url, {"action": "delete"}).status_code, 403)
        with patch("apps.deployments.queueing.deploy_application") as queued:
            response = self.client.post(url, {"hostname": "after.example.org", "target_port": "8081"},
                                        headers=headers, content_type="application/json")
            self.assertEqual(response.status_code, 200)
            job = self.app.deployments.get()
            self.assertEqual(job.spec["domains"], ["after.example.org"])
            self.assertEqual(job.spec["domain_options"]["after.example.org"]["port"], 8081)
            job.state = Deployment.State.SUBMITTED
            job.save(update_fields=["state"])
            response = self.client.post(url, {"action": "delete"}, headers=headers, content_type="application/json")
            self.assertEqual(response.status_code, 200)
        self.assertFalse(self.app.domains.exists())
        self.assertEqual(queued.call_count, 2)

    def test_team_and_control_plane_panels_require_superuser(self):
        self.client.force_login(self.staff)
        for name in ("team", "upgrade"):
            self.assertEqual(self.client.get(f"/api/ui/v1/panels/{name}/").status_code, 403)

    def test_environment_detail_includes_runtime_metadata_and_siblings_without_secrets(self):
        from unittest.mock import patch

        from apps.core.orchestration import ClusterStatus
        from apps.deployments.services import service_name
        from orchestrator.types import ServiceInfo

        staging = Environment.objects.create(project=self.app.scope.project, name="Staging", slug="staging")
        db = Application.objects.create(
            scope=self.app.scope, slug="cache", image="redis:8", port=6379, database_engine="redis",
        )
        db.assigned_members.add(self.reader)
        cluster = ClusterStatus(
            ok=True,
            services=[
                ServiceInfo(
                    id="svc-1", name=service_name(self.app), image="nginx:alpine", mode="replicated",
                    replicas_running=2, replicas_desired=2,
                    labels={"bumblecd.app-id": str(self.app.pk)},
                ),
            ],
        )
        self.client.force_login(self.reader)
        with patch("apps.deployments.ui_api.cluster_status", return_value=cluster):
            response = self.client.get(f"/api/ui/v1/environments/{self.app.scope_id}/")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["slug"], "production")
        self.assertTrue(payload["cluster_ready"])
        self.assertEqual([item["id"] for item in payload["siblings"]], [self.app.scope_id, staging.pk])
        by_slug = {item["slug"]: item for item in payload["services"]}
        self.assertEqual(by_slug["web"]["live"], {"running": 2, "desired": 2})
        self.assertEqual(by_slug["web"]["database_host"], "")
        self.assertEqual(by_slug["cache"]["database_engine"], "redis")
        self.assertEqual(by_slug["cache"]["database_label"], "Redis")
        self.assertEqual(by_slug["cache"]["database_host"], service_name(db))
        self.assertIsNone(by_slug["cache"]["live"])
        self.assertNotContains(response, "private-value")
