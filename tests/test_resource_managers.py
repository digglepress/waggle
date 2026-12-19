from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from apps.core.models import TeamMemberAccess, TeamRole
from apps.deployments.models import Application, BackupStorageConnection, Environment, Project
from apps.deployments.resources.catalog import TEMPLATES
from apps.deployments.resources.common import Problem, ident
from apps.deployments.resources.mongodb import payload
from apps.deployments.services import make_spec
from orchestrator.types import NodeInfo


class ResourceTests(TestCase):
    def setUp(self):
        self.owner = get_user_model().objects.create_superuser("owner")
        self.client.force_login(self.owner)
        project = Project.objects.create(name="Example", slug="example")
        self.env = Environment.objects.create(project=project, name="Production", slug="production")
        self.base = f"/api/ui/v1/environments/{self.env.pk}/"
        node = NodeInfo("node-id", "worker", "worker", "active", "ready", "10.0.0.2")
        nodes = patch("apps.deployments.resources.install.nodes", return_value=[node])
        nodes.start()
        self.addCleanup(nodes.stop)

    def install(self, key, **kwargs):
        return self.client.post(
            self.base + "install/",
            {"template": key, "slug": key, "node": "node-id", **kwargs},
            content_type="application/json",
        )

    def test_catalog_reservations_and_quota_rejection_before_queueing(self):
        self.env.max_memory_mb = 256
        self.env.max_volumes = 1
        self.env.save()
        invalid = self.install("postgres", memory_mb=64, reserve_memory_mb=128)
        self.assertEqual(invalid.status_code, 400)
        self.assertIn("reserve_memory_mb", invalid.json()["fields"])
        response = self.install("postgres", memory_mb=256, reserve_memory_mb=64, reserve_cpu_millicores=50)
        self.assertEqual(response.status_code, 201, response.content)
        app = self.env.services.get()
        spec = make_spec(app.deployments.get(), app.image)
        self.assertEqual(spec.resources.reserve_memory_mb, 64)
        self.assertEqual(spec.resources.reserve_cpus, 0.05)
        self.assertEqual(spec.placement.constraints, ("node.id == node-id",))
        rejected = self.install("redis", memory_mb=64)
        self.assertEqual(rejected.status_code, 400)
        self.assertIn("quota", rejected.json()["error"])
        self.assertEqual(self.env.services.count(), 1)

    def test_catalog_install_and_manager(self):
        response = self.client.get(self.base + "catalog/")
        self.assertCountEqual([r["key"] for r in response.json()["templates"]], TEMPLATES)
        self.assertEqual(len(TEMPLATES), 16)
        self.assertEqual(sum(bool(t.manager) for t in TEMPLATES.values()), 11)
        for key, template in TEMPLATES.items():
            with self.subTest(key=key), patch("apps.deployments.resources.sql.verify_dependency"):
                kwargs = {}
                if key == "wordpress":
                    kwargs = dict(
                        dependency=Application.objects.get(slug="mysql").pk,
                        username="author",
                        password="existing-secret",
                        database="blog",
                    )
                response = self.install(key, **kwargs)
                self.assertEqual(response.status_code, 201, response.content)
                app = Application.objects.get(pk=response.json()["id"])
                self.assertEqual(app.engine, key)
                job = app.deployments.get()
                spec = make_spec(job, app.image)
                self.assertEqual(spec.mounts[0].target, template.path)
                self.assertEqual(spec.placement.constraints, ("node.id == node-id",))
                url = f"/api/ui/v1/services/{app.pk}/manage/"
                meta = self.client.get(url)
                self.assertEqual(meta.json()["manager"], template.manager)
                self.assertNotContains(meta, "existing-secret")
                self.assertEqual(
                    self.client.get(f"/apps/{app.pk}/manage/").context["bootstrap"]["screen"],
                    "manage",
                )
                page = self.client.get(f"/apps/environments/{self.env.pk}/new/templates/{key}/")
                self.assertEqual(page.context["bootstrap"]["screen"], "install")
        Application.objects.get(slug="wordpress").delete()
        self.assertTrue(Application.objects.filter(slug="mysql").exists())

    def test_incompatible_and_cross_environment_dependencies(self):
        self.assertEqual(self.install("wordpress").status_code, 400)
        for engine, scope in [
            ("postgres", self.env),
            (
                "mysql",
                Environment.objects.create(
                    project=self.env.project, slug="staging", name="Staging"
                ),
            ),
        ]:
            db = Application.objects.create(scope=scope, slug=engine, database_engine=engine)
            self.assertEqual(
                self.install(
                    "wordpress",
                    dependency=db.pk,
                    username="user",
                    database="example",
                    password="example",
                ).status_code,
                400,
            )
        self.assertFalse(Application.objects.filter(slug="wordpress").exists())

    def test_assignments_overrides_and_confirmation(self):
        app = Application.objects.create(scope=self.env, slug="data", database_engine="redis")
        role = TeamRole.objects.create(
            name="Analyst",
            slug="analyst",
            permissions=[
                "services.view",
                "resources.inspect",
                "resources.read",
                "resources.delete",
                "resources.credentials",
                "services.use_terminal",
                "services.browse_files",
            ],
        )
        member = get_user_model().objects.create_user("operator", is_staff=True)
        access = TeamMemberAccess.objects.create(
            user=member, role=role, overrides={"resources.delete": False}
        )
        root = f"/api/ui/v1/services/{app.pk}/"
        self.client.force_login(member)
        for path in (
            "manage/",
            "variables/",
            "terminal/",
            "files/",
            "backups/",
            "health/",
            "containers/",
        ):
            self.assertEqual(self.client.get(root + path).status_code, 403, path)
        self.client.force_login(self.owner)
        self.assertEqual(
            self.client.post(
                root + "manage/", {"members": [member.pk]}, content_type="application/json"
            ).status_code,
            200,
        )
        self.client.force_login(member)
        self.assertTrue(self.client.get(root + "manage/").json()["actions"])
        self.assertEqual(
            self.client.post(
                root + "manage/", {"members": []}, content_type="application/json"
            ).status_code,
            403,
        )
        endpoint = root + "manage/redis/"
        command = {"action": "delete", "key": "one"}
        self.assertEqual(self.client.post(endpoint, command).status_code, 403)
        access.overrides = {}
        access.save()
        self.assertEqual(self.client.post(endpoint, command).status_code, 400)
        self.assertEqual(self.client.post(endpoint, {"action": "raw"}).status_code, 403)
        self.assertEqual(
            self.client.post(root + "manage/sql/", {"action": "overview"}).status_code, 403
        )
        with (
            patch("apps.deployments.resources.api.target"),
            patch("apps.deployments.resources.redis.run", return_value={"message": "ok"}),
        ):
            self.assertEqual(
                self.client.post(endpoint, {**command, "confirm": app.slug}).status_code, 200
            )

    def test_storage_assignments_limit_database_and_control_plane_destinations(self):
        from apps.core.upgrades import ControlPlaneBackupForm

        db = Application.objects.create(scope=self.env, database_engine="mysql", slug="sql")
        store = Application.objects.create(scope=self.env, template_key="garage", slug="archive")
        connection = BackupStorageConnection.objects.create(
            name="Backups",
            bucket="backups",
            storage_service=store,
            access_key_id="fixture",
            secret_access_key="private-secret",
        )
        member = get_user_model().objects.create_user("operator", is_staff=True)
        role = TeamRole.objects.create(
            name="Backups", slug="backups", permissions=["services.view", "backups.manage"]
        )
        TeamMemberAccess.objects.create(user=member, role=role)
        db.assigned_members.add(member)
        self.client.force_login(member)
        url = f"/api/ui/v1/services/{db.pk}/backups/"
        payload = {"action": "schedule", "interval": 24, "storage_connection": connection.pk}
        self.assertFalse(ControlPlaneBackupForm(payload, user=member).is_valid())
        self.assertEqual(self.client.get(url).json()["storage_connections"], [])
        self.assertEqual(self.client.post(url, payload).status_code, 400)
        store.assigned_members.add(member)
        self.assertTrue(ControlPlaneBackupForm(payload, user=member).is_valid())
        self.assertEqual(self.client.post(url, payload).status_code, 200)
        self.assertNotContains(self.client.get(url), "private-secret")

    def test_storage_domains_do_not_publish_admin_ports(self):
        from apps.deployments.domains import DomainForm

        app = Application.objects.create(
            scope=self.env, slug="files", template_key="garage", port=3900
        )
        with self.settings(CADDY_EDGE=True):
            self.assertFalse(
                DomainForm(
                    {"hostname": "private.example.org", "target_port": 3903}, app=app
                ).is_valid()
            )
            self.assertTrue(
                DomainForm({"hostname": "s3.example.org", "target_port": 3900}, app=app).is_valid()
            )
        with self.settings(CADDY_EDGE=False, ROUTE_TLS=False):
            self.assertFalse(DomainForm({"hostname": "s3.example.org"}, app=app).is_valid())

    def test_independent_backup_schedules(self):
        app = Application.objects.create(scope=self.env, slug="data", database_engine="postgres")
        url = f"/api/ui/v1/services/{app.pk}/backups/"
        for name, hours in [("", 1), ("analytics", 24), ("shop", 168)]:
            result = self.client.post(
                url, {"action": "schedule", "database": name, "interval": hours}
            )
            self.assertEqual(result.status_code, 200, result.content)
        self.assertEqual(self.client.get(url + "?database=analytics").json()["interval"], 24)
        self.client.post(url, {"action": "schedule", "database": "shop", "interval": 0})
        self.assertEqual(app.backup_schedules.count(), 2)
        self.assertEqual(app.backup_schedule.interval_hours, 1)
        self.assertEqual(
            self.client.post(url, {"action": "backup", "database": "mysql"}).status_code, 400
        )

    def test_catalog_version_indicator_respects_assignments(self):
        app = Application.objects.create(
            scope=self.env, slug="data", database_engine="postgres", image="postgres:12"
        )

        def changed():
            items = self.client.get(self.base + "catalog/").json()["templates"]
            return [item["key"] for item in items if item["outdated"]]

        self.assertEqual(changed(), ["postgres"])
        member = get_user_model().objects.create_user("member", is_staff=True)
        self.client.force_login(member)
        self.assertEqual(changed(), [])
        app.assigned_members.add(member)
        self.assertEqual(changed(), ["postgres"])

    def test_guided_inputs(self):
        with self.assertRaises(Problem):
            payload('{"title":{"$regularExpression":{"pattern":"match","options":"i"}}}')
        with self.assertRaises(Problem):
            payload('{"nested":{"$gt":2}}')
        with self.assertRaises(Problem):
            ident("bad.name")


class ExistingResourceMigrationTests(TransactionTestCase):
    def test_migrating_preserves_credentials_volumes_and_backup_history_without_deploy(self):
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        self.addCleanup(lambda: MigrationExecutor(connection).migrate(latest))
        old = executor.migrate([("deployments", "0020_backupstorageconnection_and_more")]).apps
        project = old.get_model("deployments", "Project").objects.create(name="P", slug="p")
        env = old.get_model("deployments", "Environment").objects.create(
            project=project,
            name="Prod",
            slug="prod",
        )
        app = old.get_model("deployments", "Application").objects.create(
            scope=env,
            slug="cache",
            database_engine="redis",
            image="redis:7",
            database_node_id="node-1",
            environment={"BUMBLECD_DB_PASSWORD": "legacy-key"},
            volumes=[{"name": "data", "target": "/data", "read_only": False}],
        )
        old.get_model("deployments", "DatabaseBackupSchedule").objects.create(
            application=app,
            interval_hours=168,
            next_run=timezone.now(),
        )
        run = old.get_model("deployments", "DatabaseBackupRun").objects.create(
            application=app,
            state="ready",
            checksum="abc",
            storage_key="remote/dump",
        )

        def encrypted_environment():
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT environment FROM deployments_application WHERE id=%s", [app.pk]
                )
                return cursor.fetchone()[0]

        ciphertext = encrypted_environment()
        self.assertNotIn("legacy-key", ciphertext)
        MigrationExecutor(connection).migrate(latest)
        saved = Application.objects.get(pk=app.pk)
        self.assertEqual(encrypted_environment(), ciphertext)
        self.assertEqual(saved.environment, app.environment)
        self.assertEqual(saved.volumes, app.volumes)
        self.assertEqual(saved.database_node_id, "node-1")
        self.assertEqual(saved.image, "redis:7")
        self.assertFalse(saved.persistent_acl)
        self.assertFalse(saved.deployments.exists())
        self.assertEqual(saved.backup_schedule.interval_hours, 168)
        history = saved.backup_runs.get(pk=run.pk)
        self.assertEqual(
            (history.state, history.checksum, history.storage_key, history.database_name),
            ("ready", "abc", "remote/dump", ""),
        )
