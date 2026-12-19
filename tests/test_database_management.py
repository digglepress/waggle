from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from apps.deployments.database_backups import BackupError, archive_path, execute
from apps.deployments.models import Application, DatabaseBackupRun, Deployment, Environment, Project
from apps.deployments.services import DeploymentError, make_spec, snapshot
from orchestrator.types import ServiceInfo


class DatabaseBackupTests(TestCase):
    def setUp(self):
        project = Project.objects.create(name="Example", slug="example")
        scope = Environment.objects.create(project=project, name="Staging", slug="staging")
        self.app = Application.objects.create(
            scope=scope, slug="postgres", image="postgres:17", database_engine="postgres",
            environment={"POSTGRES_DB": "live", "POSTGRES_USER": "bumblecd", "POSTGRES_PASSWORD": "secret"},
            volumes=[{"name": "data", "target": "/var/lib/postgresql/data"}],
        )
        self.user = get_user_model().objects.create_superuser("operator")
        self.client.force_login(self.user)
        self.url = reverse("deployments:database_backups", args=[self.app.pk])

    def test_page_and_queue(self):
        self.assertEqual(self.client.get(self.url).context["bootstrap"]["screen"], "backups")
        self.assertTrue(self.client.get(f"/api/ui/v1/services/{self.app.pk}/backups/").json()["supported"])
        with patch("apps.deployments.database_views.enqueue") as enqueue, self.captureOnCommitCallbacks(execute=True):
            self.assertRedirects(self.client.post(self.url, {"action": "backup"}), self.url)
        enqueue.assert_called_once()
        self.assertEqual(self.app.backup_runs.get().state, "queued")
        self.client.post(self.url, {"action": "backup"})
        self.assertEqual(self.app.backup_runs.count(), 1)
        self.client.post(self.url, {"action": "schedule", "interval": 24})
        self.assertEqual(self.app.backup_schedule.interval_hours, 24)

    def test_restore_uses_a_new_database_and_verifies_checksum(self):
        Deployment.objects.create(application=self.app, spec=snapshot(self.app), state="submitted")
        backup = DatabaseBackupRun.objects.create(application=self.app, state="ready")
        restore = DatabaseBackupRun(application=self.app, source=backup, target="recovered")
        network = snapshot(self.app)["network"]
        service = ServiceInfo("id", "postgres", self.app.image, "replicated", 1, 1,
                              labels={"bumblecd.environment-network": network})
        with TemporaryDirectory() as directory, self.settings(DATA_DIR=Path(directory)), (
            patch("apps.deployments.database_backups.owned_service", return_value=service)
        ), patch("apps.deployments.database_backups.client") as client:
            def dump(*args, stdout, **kwargs):
                stdout.write(b"database dump")

            client.side_effect = dump
            execute(backup)
            self.assertEqual(client.call_args.kwargs["network"], network)
            service.labels["bumblecd.environment-network"] = "other"
            with self.assertRaisesRegex(BackupError, "network"):
                execute(backup)
            service.labels["bumblecd.environment-network"] = network
            client.side_effect = None
            client.reset_mock()
            execute(restore)
            self.assertEqual([call.args[1] for call in client.call_args_list], ["createdb", "pg_restore"])
            self.assertIn("recovered", client.call_args.args[2])
            self.assertIn("--username", client.call_args.args[2])
            client.reset_mock()
            restore.target = "live"
            with self.assertRaisesMessage(BackupError, "fresh database"):
                execute(restore)
            restore.target = "recovered"
            archive_path(backup).write_bytes(b"corrupt")
            with self.assertRaisesMessage(BackupError, "checksum"):
                execute(restore)
            client.assert_not_called()

    def test_original_storage_is_required(self):
        self.app.volumes = []
        with self.assertRaisesMessage(DeploymentError, "original writable data volume"):
            make_spec(Deployment(application=self.app, spec=snapshot(self.app)), self.app.image)

    def test_webhook_token_is_scoped_and_revocable(self):
        manage = f"/api/ui/v1/panels/services/{self.app.pk}/webhooks/"
        trigger = reverse("deployments:trigger_database_webhook", args=[self.app.pk])
        self.assertEqual(self.client.post(trigger).status_code, 401)
        with patch("apps.deployments.database_views.secrets.token_urlsafe", return_value="only-for-this-service"):
            self.assertContains(self.client.post(manage, {"action": "rotate"}), "only-for-this-service")
        self.assertNotContains(self.client.get(manage), "only-for-this-service")
        with patch("apps.deployments.queueing.deploy_application") as deploy:
            result = self.client.post(trigger, headers={"Authorization": "Bearer only-for-this-service"})
        self.assertEqual(result.status_code, 202)
        deploy.assert_called_once()
        self.client.post(manage, {"action": "revoke"})
        self.assertEqual(self.client.post(trigger, headers={"Authorization": "Bearer only-for-this-service"}).status_code, 401)

    def test_due_schedule_queues_once(self):
        from datetime import timedelta

        from django.utils import timezone

        from apps.deployments.database_backups import schedule_backups
        from apps.deployments.models import DatabaseBackupSchedule

        now = timezone.now()
        schedule = DatabaseBackupSchedule.objects.create(
            application=self.app, next_run=now - timedelta(minutes=1),
        )
        with patch("apps.deployments.database_backups.enqueue") as enqueue, self.captureOnCommitCallbacks(execute=True):
            schedule_backups.call_local()
            schedule_backups.call_local()
        enqueue.assert_called_once()
        schedule.refresh_from_db()
        self.assertGreater(schedule.next_run, now + timedelta(hours=23))
        self.assertEqual(self.app.backup_runs.count(), 1)
