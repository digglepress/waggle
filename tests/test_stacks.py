from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from apps.core.models import TeamMemberAccess, TeamRole
from apps.deployments.models import (
    Application,
    Deployment,
    Environment,
    Project,
    SourceConnection,
    Stack,
    StackInstance,
    StackRun,
    StackVersion,
)
from apps.deployments.probes import validate_probes
from apps.deployments.resources.catalog import TEMPLATES
from apps.deployments.services import service_name

BASE = "/api/ui/v1/"


class Stacks(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("admin")
        self.client.force_login(self.user)
        self.env = Environment.objects.create(
            name="Dev", slug="dev", project=Project.objects.create(name="P", slug="p")
        )
        self.registry = SourceConnection.objects.create(
            kind="registry", name="Hub", host="docker.io", credential="private-registry-token"
        )
        self.source = Application.objects.create(
            scope=self.env,
            slug="api",
            image="nginx:alpine",
            connection=self.registry,
            environment={"KEY": "never-copy", "MODE": "staging"},
            environment_meta={"KEY": {"buildtime": False}},
            port=80,
            volumes=[{"name": "data", "target": "/data"}],
            container_command=["npm", "start"],
            container_init=True,
        )
        self.source.tags.create(name="demo")
        self.source.domains.create(hostname="original.example.org")
        self.url = f"services/{self.source.pk}/stacks/"
        self.row = {
            "environment": self.env.pk,
            "slug": "one",
            "values": {"env.KEY": "new-secret", "replicas": 3},
        }
        self.orch = self.enterContext(patch("apps.deployments.stacks.planning.get_orchestrator"))
        self.orch.return_value.list_services.return_value = []
        self.queue = self.enterContext(patch("apps.deployments.queueing.deploy_application"))

    def post(self, path, body, status=200):
        response = self.client.post(BASE + path, body, content_type="application/json")
        self.assertEqual(response.status_code, status, response.content[:400])
        return response.json()

    def save(self):
        reply = self.post(
            self.url,
            {
                "name": "API",
                "fields": [
                    {"key": "env.MODE", "type": "text", "retain": True},
                    {"key": "port", "configurable": False},
                ],
            },
            201,
        )
        self.stack = Stack.objects.get(pk=reply["id"])
        self.path = f"stacks/{self.stack.pk}/"
        self.plan = {"version": 1, "instances": [self.row]}

    def test_capture_plan_apply_encryption_and_independence(self):
        draft = self.client.get(BASE + self.url)
        self.assertNotContains(draft, "never-copy")
        self.assertNotContains(draft, "private-registry-token")
        self.save()
        self.assertNotIn("never-copy", str(self.stack.versions.get().definition))
        env = Environment.objects.create(
            name="Prod", slug="prod", project=Project.objects.create(name="Second", slug="second")
        )
        self.plan["instances"].append(
            dict(
                self.row,
                environment=env.pk,
                domains=[{"hostname": "test.example.org", "path_prefix": "/api"}],
            )
        )
        reply = self.post(self.path + "plan/", self.plan)
        self.assertNotIn("new-secret", str(reply))
        self.assertEqual(Application.objects.count(), 1)
        self.queue.assert_not_called()
        body = {"run": reply["run"]}
        self.post(self.path + "apply/", dict(body, deploy=False), 400)
        with connection.cursor() as c:
            for table, column in [("stackrun", "plan"), ("stackversion", "definition")]:
                c.execute(f"SELECT {column} FROM deployments_{table}")
                self.assertTrue(c.fetchone()[0].startswith("enc:v1:"))
        with self.captureOnCommitCallbacks(execute=True):
            first = self.post(self.path + "apply/", body)
            self.assertEqual(self.post(self.path + "apply/", body), first)
        self.assertEqual(self.queue.call_count, 2)
        self.assertEqual(len(first["instances"]), 2)
        self.assertIsNone(StackRun.objects.get().plan)
        self.assertEqual(Deployment.objects.count(), 2)
        copy = env.services.get()
        self.assertEqual(copy.environment, {"KEY": "new-secret", "MODE": "staging"})
        self.assertFalse(copy.environment_meta["KEY"]["buildtime"])
        self.assertTrue(copy.container_init)
        self.assertEqual(copy.container_command, ["npm", "start"])
        self.assertEqual(copy.domains.get().hostname, "test.example.org")
        self.assertEqual(copy.replicas, 3)
        self.assertEqual(copy.tags.get().name, "demo")
        self.assertNotEqual(service_name(copy), service_name(self.source))
        self.assertEqual(copy.volumes[0]["name"], "data")
        self.source.delete()
        self.assertEqual(self.client.get(BASE + self.path + "instances/").status_code, 200)
        self.assertEqual(self.client.delete(BASE + self.path).status_code, 200)
        self.assertEqual(Application.objects.count(), 2)
        self.assertEqual(Deployment.objects.count(), 2)

    def test_advanced_probes_are_inherited_without_disclosing_commands(self):
        command = "test -f /private/ready"
        self.source.probes = validate_probes({"readiness": {"type": "command", "command": command}})
        self.source.save()
        self.assertNotContains(self.client.get(BASE + self.url), command)
        self.save()
        self.assertNotContains(self.client.get(BASE + self.path), command)
        plan = self.post(self.path + "plan/", self.plan)
        self.assertNotIn(command, str(plan))
        self.post(self.path + "apply/", {"run": plan["run"]})
        instance = Application.objects.get(slug="one")
        self.assertEqual(instance.probes, self.source.probes)
        self.assertEqual(instance.deployments.get().spec["probes"], self.source.probes)

    def test_stale_versions_and_restore(self):
        self.save()
        run = self.post(self.path + "plan/", self.plan)["run"]
        self.post(
            self.path + "versions/",
            {"revision": 1, "fields": [{"key": "replicas", "default": "6"}]},
            201,
        )
        self.post(self.path + "apply/", {"run": run}, 409)
        self.post(self.path + "versions/", {"revision": 2, "restore": 1}, 201)
        versions = list(StackVersion.objects.all())
        self.assertEqual(versions[0].number, 3)
        self.assertEqual(versions[0].definition, versions[2].definition)
        with self.assertRaises(ValueError):
            versions[1].save()
        self.post("stacks/", {"duplicate": self.stack.pk, "name": "Copy"}, 201)
        self.assertEqual(Stack.objects.count(), 2)

    def test_combined_environment_quota_for_plan_and_apply(self):
        self.save()
        self.plan["instances"].append(dict(self.row, slug="two"))
        plan = self.post(self.path + "plan/", self.plan)
        self.env.max_services = 2
        self.env.save()
        self.assertIn("quota", str(self.post(self.path + "plan/", self.plan, 400)))
        self.assertEqual(self.env.services.count(), 1)
        self.assertIn("quota", str(self.post(self.path + "apply/", {"run": plan["run"]}, 400)))
        self.queue.assert_not_called()

    def test_expired_and_conflicting_apply_create_nothing(self):
        self.save()
        self.plan["instances"].append(dict(self.row, slug="two"))
        run = self.post(self.path + "plan/", self.plan)["run"]
        StackRun.objects.update(expires_at=timezone.now())
        self.post(self.path + "apply/", {"run": run}, 409)
        run = self.post(self.path + "plan/", self.plan)["run"]
        self.env.services.create(slug="two", image="nginx")
        self.post(self.path + "apply/", {"run": run}, 400)
        self.assertFalse(Application.objects.filter(slug="one").exists())

    def test_duplicate_routes_and_typed_inputs(self):
        self.save()
        for changes in [
            {"values": {}},
            {"values": {"env.KEY": "x", "replicas": "NaN"}},
            {"values": {"env.KEY": "x", "port": "8888"}},
            {"domains": [{"hostname": "original.example.org"}]},
            {"domains": [{"hostname": "dupe.example.com"}, {"hostname": "DUPE.EXAMPLE.COM"}]},
            {"values": {"env.KEY": "x", "injected": "bad"}},
        ]:
            self.post(
                self.path + "plan/", dict(self.plan, instances=[dict(self.row, **changes)]), 400
            )
        self.post(self.path + "plan/", dict(self.plan, instances=[self.row, self.row]), 400)
        self.assertFalse(StackRun.objects.exists())

    def test_binding_requires_consent(self):
        self.source.volumes = [
            {"schema": 1, "type": "bind", "source": "/var/safe", "target": "/data"}
        ]
        self.source.save()
        self.save()
        self.post(self.path + "plan/", self.plan, 400)
        self.row["confirm_binds"] = True
        self.assertTrue(self.post(self.path + "plan/", self.plan)["preview"][0]["warnings"])

    def test_field_types_duplicate_labels_and_excluded_sections(self):
        self.source.environment = {"PORT": "1234", "MODE": "old", "FLAG": "false"}
        self.source.save()
        base = {
            "source": self.source.pk,
            "name": "typed",
            "sections": ["Service configuration", "Environment variables"],
        }
        for invalid in (
            {"key": "env.PORT", "default": "secret"},
            {"key": "env.PORT", "retain": True},
            {"key": "env.MODE", "type": "selection", "options": ["dev", "dev"]},
            {"key": "env.MODE", "name": "port"},
        ):
            self.post("stacks/", dict(base, fields=[invalid]), 400)
        fields = [
            {"key": "env.PORT", "type": "number", "default": "8080"},
            {"key": "env.MODE", "type": "selection", "options": ["dev", "prod"]},
            {"key": "env.FLAG", "type": "boolean", "default": "false"},
        ]
        stack = self.post("stacks/", dict(base, fields=fields), 201)
        path = f"stacks/{stack['id']}/"
        row = dict(self.row, values={"env.MODE": "prod", "env.FLAG": True})
        for extra in ({"env.MODE": "other"}, {"env.FLAG": "on"}, {"env.PORT": "foo"}):
            self.post(
                path + "plan/",
                {"version": 1, "instances": [dict(row, values=row["values"] | extra)]},
                400,
            )
        plan = self.post(path + "plan/", {"version": 1, "deploy": False, "instances": [row]})
        self.post(path + "apply/", {"run": plan["run"]})
        child = self.env.services.get(slug="one")
        self.assertEqual(child.environment, {"PORT": "8080", "MODE": "prod", "FLAG": "true"})
        self.assertFalse(child.volumes or child.container_command or child.domains.exists())

    @patch(
        "apps.deployments.stacks.planning.nodes",
        return_value=[SimpleNamespace(id="n", hostname="worker")],
    )
    @patch("apps.deployments.resources.sql.verify_dependency")
    def test_wordpress_requires_accessible_database_in_target_environment(self, verify, _):
        database = self.env.services.create(slug="database", database_engine="mysql", port=3306)
        website = self.env.services.create(
            slug="blog",
            template_key="wordpress",
            image=TEMPLATES["wordpress"].image,
            database_dependency=database,
            environment={"WORDPRESS_DB_PASSWORD": "original-password"},
        )
        other = Environment.objects.create(
            name="Elsewhere", project=self.env.project, slug="elsewhere"
        )
        stack = self.post("stacks/", {"source": website.pk, "name": "Blog"}, 201)
        path = f"stacks/{stack['id']}/"
        member = get_user_model().objects.create_user("team", is_staff=True)
        role = TeamRole.objects.create(name="Editor", slug="editor", permissions=["*"])
        TeamMemberAccess.objects.create(user=member, role=role)
        Stack.objects.get(pk=stack["id"]).members.add(member)
        self.client.force_login(member)
        self.assertNotContains(self.client.get(BASE + path), "original-password")
        row = dict(
            slug="blog-copy",
            environment=self.env.pk,
            dependency=database.pk,
            username="blog",
            database="content",
            password="new-password",
            node="n",
        )
        body = dict(version=1, deploy=False, instances=[row])
        self.post(path + "plan/", body, 400)
        database.assigned_members.add(member)
        self.post(path + "plan/", dict(body, instances=[dict(row, environment=other.pk)]), 400)
        verify.assert_not_called()
        plan = self.post(path + "plan/", body)
        self.assertNotIn("new-password", str(plan))
        database.assigned_members.remove(member)
        self.post(path + "apply/", {"run": plan["run"]}, 400)
        database.assigned_members.add(member)
        self.post(path + "apply/", {"run": plan["run"]})
        self.assertEqual(verify.call_count, 2)
        copied = self.env.services.get(slug="blog-copy")
        self.assertEqual(copied.database_dependency, database)
        self.assertEqual(copied.environment["WORDPRESS_DB_PASSWORD"], "new-password")

    def test_mid_apply_conflict_rolls_back_every_record_and_callback(self):
        from django.db import IntegrityError

        self.save()
        self.plan["instances"].append(dict(self.row, slug="two"))
        run = self.post(self.path + "plan/", self.plan)["run"]
        create = StackInstance.objects.create

        def save_one(**kwargs):
            if kwargs["service"].slug == "two":
                raise IntegrityError
            return create(**kwargs)

        with (
            self.captureOnCommitCallbacks(execute=True),
            patch.object(StackInstance.objects, "create", side_effect=save_one),
        ):
            self.post(self.path + "apply/", {"run": run}, 409)
        self.assertEqual(Application.objects.count(), 1)
        self.assertFalse(StackInstance.objects.exists() or Deployment.objects.exists())
        self.assertIsNone(StackRun.objects.get().applied_at)
        self.queue.assert_not_called()

    def test_access_and_override_revocation(self):
        self.source.probes = validate_probes({"liveness": {"type": "tcp", "port": 80}})
        self.source.save()
        self.save()
        member = get_user_model().objects.create_user("operator", is_staff=True)
        role = TeamRole.objects.create(name="Test", slug="test", permissions=["*"])
        access = TeamMemberAccess.objects.create(user=member, role=role)
        self.client.force_login(member)
        self.assertFalse(self.client.get(BASE + "stacks/").json()["stacks"])
        self.post(self.path + "plan/", self.plan, 404)
        self.stack.members.add(member)
        run = self.post(self.path + "plan/", self.plan)["run"]
        for code in (
            "services.add_volume",
            "services.change_healthcheck",
            "services.add_environment_variable",
            "services.add_deployment",
            "stacks.use",
        ):
            access.overrides = {code: False}
            access.save()
            self.post(self.path + "apply/", {"run": run}, 403)
        self.assertEqual(Application.objects.count(), 1)

    def test_only_the_actor_and_owners_can_reopen_a_run(self):
        self.save()
        role = TeamRole.objects.create(name="Operator", slug="operator", permissions=["*"])
        actor, peer = [
            get_user_model().objects.create_user(name, is_staff=True) for name in ("actor", "peer")
        ]
        for member in (actor, peer):
            TeamMemberAccess.objects.create(user=member, role=role)
            self.stack.members.add(member)
        self.client.force_login(actor)
        plan = self.post(self.path + "plan/", self.plan)
        self.post(self.path + "apply/", {"run": plan["run"]})
        for member in (actor, self.user, peer):
            self.client.force_login(member)
            rows = self.client.get(BASE + self.path + "instances/").json()["instances"]
            self.assertEqual(rows[0]["run"], None if member == peer else plan["run"])
            response = self.client.get(BASE + f"stack-runs/{plan['run']}/")
            self.assertEqual(response.status_code, 403 if member == peer else 200)

    def test_moving_git_head_requires_fresh_plan(self):
        git = SourceConnection.objects.create(
            name="GitHub",
            kind="git",
            oauth_provider="github",
            credential="token",
            host="github.com",
        )
        self.source.connection = git
        self.source.image = ""
        self.source.git_branch = "main"
        self.source.repository = "https://github.com/example/api.git"
        self.source.save()
        self.save()
        with patch("apps.deployments.git_oauth.resolve_branch", side_effect=["a" * 40, "b" * 40]):
            run = self.post(self.path + "plan/", self.plan)["run"]
            self.post(self.path + "apply/", {"run": run}, 409)

    def test_partial_queue_failure_and_retry(self):
        self.save()
        self.plan["instances"].append(dict(self.row, slug="two"))
        run = self.post(self.path + "plan/", self.plan)["run"]
        self.queue.side_effect = [RuntimeError("Unavailable"), None, None]
        with (
            self.assertLogs("bumblecd.deployments", level="ERROR"),
            self.captureOnCommitCallbacks(execute=True),
        ):
            self.post(self.path + "apply/", {"run": run})
        failed = StackInstance.objects.get(deployment__state="failed")
        with self.captureOnCommitCallbacks(execute=True):
            self.post(f"stack-runs/{run}/", {"retry": failed.pk})
        self.assertEqual(Deployment.objects.count(), 3)
        self.assertEqual(StackInstance.objects.count(), 2)

    @patch(
        "apps.deployments.stacks.planning.nodes",
        return_value=[SimpleNamespace(id="node", hostname="worker")],
    )
    def test_catalog_credentials_and_create_only(self, _):
        for kind, t in TEMPLATES.items():
            if kind == "wordpress":
                continue
            with self.subTest(kind=kind):
                from apps.deployments.database_templates import DATABASE_TEMPLATES

                app = self.env.services.create(
                    slug=kind,
                    image=t.image,
                    database_engine=kind if kind in DATABASE_TEMPLATES else "",
                    template_key=kind if kind not in DATABASE_TEMPLATES else "",
                    environment={"BUMBLECD_DB_PASSWORD": "old"},
                )
                stack = self.post("stacks/", {"source": app.pk, "name": kind}, 201)
                path = f"stacks/{stack['id']}/"
                plan = self.post(
                    path + "plan/",
                    {
                        "version": 1,
                        "deploy": False,
                        "instances": [
                            {"slug": kind + "-copy", "environment": self.env.pk, "node": "node"}
                        ],
                    },
                )
                self.post(path + "apply/", {"run": plan["run"]})
                copied = self.env.services.get(slug=kind + "-copy")
                self.assertEqual(copied.engine, kind)
                self.assertNotIn("old", copied.environment.values())
                self.assertEqual(copied.volumes[0]["target"], t.path)
        self.assertFalse(Deployment.objects.exists())


class StackMigration(TransactionTestCase):
    def test_preserves_existing_deployments(self):
        executor = MigrationExecutor(connection)
        latest = executor.loader.graph.leaf_nodes()
        before = [("deployments", "0021_application_assigned_members_and_more")]
        try:
            executor.migrate(before)
            apps = executor.loader.project_state(before).apps
            project = apps.get_model("deployments", "Project").objects.create(
                name="Project", slug="p"
            )
            env = apps.get_model("deployments", "Environment").objects.create(
                name="Env", slug="e", project=project
            )
            app = apps.get_model("deployments", "Application").objects.create(
                scope=env, slug="old", image="nginx", environment={"KEY": "original"}
            )
            job = apps.get_model("deployments", "Deployment").objects.create(
                application=app, spec={"port": 7777}
            )
        finally:
            MigrationExecutor(connection).migrate(latest)
        self.assertEqual(Application.objects.get(pk=app.pk).environment, {"KEY": "original"})
        self.assertEqual(Deployment.objects.get(pk=job.pk).spec, {"port": 7777})
        self.assertFalse(Stack.objects.exists())
