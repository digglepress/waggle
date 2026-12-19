"""Direct page loads, client-side navigation and session-bound UI endpoints."""

import re
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from django.contrib.auth import get_user_model
from django.test import Client, TestCase, override_settings
from django.urls import get_resolver

from apps.core.access import create_role, owner_role
from apps.core.models import TeamMemberAccess
from apps.deployments.git_views import OAUTH_SESSION
from apps.deployments.models import (
    Application,
    BackupStorageConnection,
    DatabaseBackupRun,
    Deployment,
    Environment,
    Project,
    SourceConnection,
)
from apps.servers.models import Server

PAGE = "application/vnd.bumblecd.page+json"


class NavigationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_superuser("owner")
        project = Project.objects.create(name="Demo", slug="demo")
        cls.scope = Environment.objects.create(name="Stage", slug="stage", project=project)
        cls.registry = SourceConnection.objects.create(name="Docker Hub", kind="registry", host="docker.io")
        cls.app = Application.objects.create(scope=cls.scope, slug="web", image="nginx:alpine", connection=cls.registry)
        cls.db = Application.objects.create(scope=cls.scope, slug="pg", image="postgres:17", database_engine="postgres")
        cls.job = Deployment.objects.create(application=cls.app, spec={})
        cls.server = Server.objects.create(name="worker", address="192.0.2.1")

    def setUp(self):
        self.client.force_login(self.owner)

    def test_direct_links_and_navigation_use_the_same_access_checked_metadata(self):
        project = f"/apps/projects/{self.scope.project_id}/"
        env = f"/apps/environments/{self.scope.pk}/"
        app = f"/apps/{self.app.pk}/"
        pages = [
            "/", "/password/change/", "/cluster/", "/servers/", "/servers/add/", f"/servers/{self.server.pk}/",
            "/keys/", "/keys/add/", "/audit/", "/upgrade/", "/team/", "/apps/notifications/",
            "/apps/integrations/", "/apps/git-integrations/github/setup/", "/apps/connections/new/registry/",
            f"/apps/connections/{self.registry.pk}/edit/", "/apps/backup-storage/new/",
            "/apps/", "/apps/projects/new/", project, project + "environments/new/", env, env + "new/",
            env + "new/git/", env + "new/registry/", env + "new/databases/postgres/", app,
            app + f"deployments/{self.job.pk}/", f"/apps/{self.db.pk}/backups/", f"/apps/{self.db.pk}/webhooks/",
            *(app + path + "/" for path in ("edit", "delete", "domains", "variables", "volumes", "health-checks",
                                            "history", "logs", "containers", "terminal", "files")),
        ]
        for path in pages:
            with self.subTest(path=path):
                html = self.client.get(path)
                self.assertContains(html, 'id="bumblecd-bootstrap"')
                data = self.client.get(path, HTTP_ACCEPT=PAGE)
                self.assertEqual(data.status_code, 200)
                for response in (html, data):
                    self.assertIn("Accept", response["Vary"])
                    self.assertIn("no-store", response["Cache-Control"])
                actual = data.json()
                self.assertTrue(actual.pop("csrf"))
                expected = dict(html.context["bootstrap"])
                expected.pop("csrf")
                self.assertEqual(actual, expected)
                self.assertTrue(actual["owner"])
                if actual["screen"] == "panel":
                    self.assertTrue(actual["panelPath"].startswith("panels/"))

    def test_job_must_belong_to_the_service(self):
        page = f"/apps/{self.db.pk}/deployments/{self.job.pk}/"
        for accept in ("text/html", PAGE):
            self.assertEqual(self.client.get(page, HTTP_ACCEPT=accept).status_code, 404)
        self.assertEqual(self.client.get("/api/ui/v1" + page.replace("apps", "services")).status_code, 404)

    def test_navigation_redirects_an_expired_session(self):
        self.client.logout()
        response = self.client.get("/apps/", HTTP_ACCEPT=PAGE)
        self.assertRedirects(response, "/login/?next=/apps/", fetch_redirect_response=False)

    def test_signed_in_viewer_cannot_load_audit_metadata(self):
        self.client.force_login(get_user_model().objects.create_user("viewer"))
        self.assertEqual(self.client.get("/audit/", HTTP_ACCEPT=PAGE).status_code, 403)

    def test_permissions_are_checked_again_on_every_navigation(self):
        member = get_user_model().objects.create_user("member", is_staff=True)
        access = TeamMemberAccess.objects.create(
            user=member, role=create_role("Operator", permissions=["services.view", "services.use_terminal"]),
        )
        self.client.force_login(member)
        terminal = f"/apps/{self.app.pk}/terminal/"
        self.assertEqual(self.client.get(terminal, HTTP_ACCEPT=PAGE).status_code, 200)
        access.overrides = {"services.use_terminal": False}
        access.save()
        for path in (terminal, "/team/", "/upgrade/", "/apps/integrations/", "/apps/git-integrations/github/setup/"):
            for accept in (PAGE, "text/html"):
                with self.subTest(path=path, accept=accept):
                    self.assertEqual(self.client.get(path, HTTP_ACCEPT=accept).status_code, 403)
        self.assertEqual(self.client.get(f"/apps/{self.app.pk}/logs/", HTTP_ACCEPT=PAGE).status_code, 200)
        self.assertEqual(self.client.get(f"/api/ui/v1/services/{self.app.pk}/terminal/").status_code, 403)

    @override_settings(GIT_OAUTH_CLIENTS={"github": ("test-id", "not-in-response")})
    def test_spa_oauth_uses_page_csrf_and_session_state(self):
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.owner)
        token = client.get("/apps/integrations/", HTTP_ACCEPT=PAGE).json()["csrf"]
        url = "/apps/connections/git/github/connect/"
        self.assertEqual(client.post(url, HTTP_ACCEPT="application/json").status_code, 403)
        result = client.post(url, HTTP_ACCEPT="application/json", HTTP_X_CSRFTOKEN=token)
        self.assertNotContains(result, "not-in-response")
        self.assertIn("no-store", result["Cache-Control"])
        provider = urlsplit(result.json()["url"])
        self.assertEqual((provider.scheme, provider.hostname), ("https", "github.com"))
        state = client.session[OAUTH_SESSION]
        self.assertEqual(parse_qs(provider.query)["state"], [state["state"]])
        self.assertEqual(state["user"], self.owner.pk)
        self.assertNotContains(result, state["verifier"])

    def test_all_ui_api_handlers_require_a_session_and_csrf_for_writes(self):
        guest = Client(enforce_csrf_checks=True)
        owner = Client(enforce_csrf_checks=True)
        owner.force_login(self.owner)
        checked = set()
        for group in get_resolver().url_patterns:
            prefix = str(group.pattern)
            if not prefix.startswith("api/ui/v1/"):
                continue
            for endpoint in getattr(group, "url_patterns", [group]):
                route = prefix if endpoint is group else prefix + str(endpoint.pattern)
                path = "/" + re.sub(r"<[^>]+>", "1", route)
                view = endpoint.callback.cls
                for method in ("get", "post", "patch", "put", "delete"):
                    if not hasattr(view, method):
                        continue
                    with self.subTest(method=method, path=path):
                        self.assertIn(getattr(guest, method)(path).status_code, (401, 403))
                        if method != "get":
                            self.assertEqual(getattr(owner, method)(path).status_code, 403)
                        checked.add((route, method))
        self.assertGreater(len(checked), 40)

    def test_role_lifecycle_rejects_invalid_permissions_and_protects_assignments(self):
        root = "/api/ui/v1/team/roles/"
        content = "application/json"
        system = f"{root}{owner_role().pk}/"
        self.assertEqual(self.client.delete(system).status_code, 400)
        self.assertEqual(self.client.patch(system, {"name": "Changed"}, content_type=content).status_code, 400)
        for payload in [{"name": "!"}, {"name": "QA", "permissions": ["unknown"]}]:
            self.assertEqual(self.client.post(root, payload, content_type=content).status_code, 400)
        new = self.client.post(root, {"name": "QA"}, content_type=content)
        self.assertEqual(new.status_code, 201)
        role_id = new.json()["id"]
        detail = f"{root}{role_id}/"
        changed = self.client.patch(detail, {
            "name": "Reviewers", "permissions": ["services.view", "services.view"],
        }, content_type=content)
        self.assertEqual(changed.json()["permissions"], ["services.view"])
        roles = self.client.get(root).json()["roles"]
        self.assertIn("Reviewers", [role["name"] for role in roles])
        member = get_user_model().objects.create_user("reviewer")
        path = f"/api/ui/v1/team/members/{member.pk}/access/"
        for invalid in [{"unknown": True}, {"services.view": "no"}]:
            self.assertEqual(self.client.patch(path, {"overrides": invalid}, content_type=content).status_code, 400)
        assigned = self.client.patch(path, {"role": role_id}, content_type=content)
        self.assertEqual(assigned.status_code, 200)
        self.assertEqual(self.client.delete(detail).status_code, 409)
        self.assertEqual(self.client.patch(path, {"role": None}, content_type=content).status_code, 200)
        self.assertEqual(self.client.delete(detail).status_code, 204)
        self.assertEqual(self.client.delete(detail).status_code, 404)

    def test_invalid_password_change_preserves_session_and_credentials(self):
        path = "/api/ui/v1/account/password/"
        result = self.client.post(path, {"old_password": "wrong", "new_password1": "unsafe",
                                         "new_password2": "other"}, content_type="application/json")
        self.assertEqual(result.status_code, 400)
        self.assertIn("old_password", result.json()["errors"])
        self.assertNotContains(result, "unsafe", status_code=400)
        self.assertEqual(self.client.get("/team/", HTTP_ACCEPT=PAGE).status_code, 200)

    @patch("apps.deployments.ui_api.api._enqueue")
    def test_service_actions_only_accept_valid_operations(self, enqueue):
        from rest_framework.response import Response

        endpoint = f"/api/ui/v1/services/{self.app.pk}/actions/"
        enqueue.return_value = Response({"deployment": {"id": 12}}, status=202)
        for payload in [[], {}, {"operation": []}, {"operation": "no_cache"}, {"operation": "bogus"}]:
            with self.subTest(payload=payload):
                self.assertEqual(self.client.post(endpoint, payload, content_type="application/json").status_code, 400)
        enqueue.assert_not_called()
        for operation in ["deploy", "restart", "stop"]:
            with self.subTest(operation=operation):
                result = self.client.post(endpoint, {"operation": operation}, content_type="application/json")
                self.assertEqual(result.status_code, 202)
                self.assertEqual(enqueue.call_args.args[1:], (self.app, operation))

    def test_schedule_round_trip_and_disable(self):
        path = f"/api/ui/v1/services/{self.db.pk}/backups/"
        storage = BackupStorageConnection.objects.create(name="Archive", bucket="daily", secret_access_key="secret")
        for interval, storage_id in [(24, storage.pk), (168, storage.pk), (0, 0)]:
            with self.subTest(interval=interval):
                response = self.client.post(path, {
                    "action": "schedule", "interval": interval, "storage_id": storage_id,
                }, content_type="application/json")
                self.assertEqual(response.status_code, 200)
                result = self.client.get(path)
                self.assertNotContains(result, "secret")
                data = result.json()
                self.assertEqual(data["interval"], interval)
                self.assertEqual(data["storage_id"], storage_id or None)
                self.assertEqual(bool(data["next_run"]), bool(interval))
        self.assertFalse(self.db.backup_runs.exists())

    @patch("apps.deployments.management_api.enqueue")
    def test_restore_checks_source_database_and_rejects_concurrent_jobs(self, enqueue):
        endpoint = f"/api/ui/v1/services/{self.db.pk}/backups/"
        other = Application.objects.create(scope=self.scope, slug="other", image="postgres:17", database_engine="postgres")
        foreign = DatabaseBackupRun.objects.create(application=other, state="ready")
        ready = DatabaseBackupRun.objects.create(application=self.db, state="ready")
        for payload in [[], {"action": []}, {"action": "unknown"}, {"action": "schedule", "interval": 4},
                        {"action": "restore", "source": ready.pk, "target": "wrong-name"}]:
            with self.subTest(payload=payload):
                self.assertEqual(self.client.post(endpoint, payload, content_type="application/json").status_code, 400)
        payload = {"action": "restore", "source": foreign.pk, "target": "recovered"}
        self.assertEqual(self.client.post(endpoint, payload, content_type="application/json").status_code, 404)
        payload["source"] = ready.pk
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.client.post(endpoint, payload, content_type="application/json").status_code, 202)
        run = self.db.backup_runs.get(source=ready)
        enqueue.assert_called_once_with(run)
        self.assertEqual(run.target, "recovered")
        self.assertEqual(self.client.post(endpoint, {"action": "backup"}, content_type="application/json").status_code, 409)
