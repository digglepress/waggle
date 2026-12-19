from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone

from apps.core import backup_tasks
from apps.core.backup_storage import upload_file
from apps.core.models import ControlPlaneBackupSchedule
from apps.deployments.database_backups import execute
from apps.deployments.models import (
    Application,
    BackupStorageConnection,
    DatabaseBackupRun,
    Deployment,
    Environment,
    Project,
)
from orchestrator.types import ServiceInfo


class BackupStorageApiTests(TestCase):
    def setUp(self):
        self.owner = get_user_model().objects.create_superuser("owner", password="password")
        self.client.force_login(self.owner)
        self.url = "/api/ui/v1/backup-storage/"

    def test_connection_crud_never_returns_secret(self):
        response = self.client.post(self.url, {
            "name": "Wasabi", "endpoint": "https://s3.wasabisys.com/", "bucket": "bumblecd",
            "region": "eu-central-1", "prefix": "database", "access_key_id": "access",
            "secret_access_key": "secret", "path_style": False,
        }, content_type="application/json")
        self.assertEqual(response.status_code, 201)
        self.assertNotIn("secret", response.json())
        storage = BackupStorageConnection.objects.get(name="Wasabi")
        self.assertEqual(storage.endpoint, "https://s3.wasabisys.com")
        self.assertEqual(storage.secret_access_key, "secret")

        response = self.client.post(f"{self.url}{storage.pk}/", {
            "name": "Wasabi updated", "endpoint": "", "bucket": "bumblecd-2", "region": "us-east-1",
            "prefix": "", "access_key_id": "access", "secret_access_key": "", "path_style": True,
        }, content_type="application/json")
        self.assertEqual(response.status_code, 200)
        storage.refresh_from_db()
        self.assertEqual(storage.secret_access_key, "secret")

        self.assertEqual(self.client.post(f"{self.url}{storage.pk}/", {"action": "delete"}, content_type="application/json").status_code, 200)
        self.assertFalse(BackupStorageConnection.objects.filter(pk=storage.pk).exists())

    def test_control_plane_schedule_uses_storage_connection(self):
        storage = BackupStorageConnection.objects.create(
            name="S3", bucket="bumblecd", access_key_id="access", secret_access_key="secret",
        )
        response = self.client.get("/api/ui/v1/panels/upgrade/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["sections"]), 3)
        response = self.client.post("/api/ui/v1/panels/upgrade/", {
            "action": "database_backup", "interval": "24", "storage_connection": str(storage.pk),
        }, content_type="application/json")
        self.assertEqual(response.status_code, 200)
        schedule = ControlPlaneBackupSchedule.objects.get(pk=1)
        self.assertEqual(schedule.storage_connection_id, storage.pk)
        self.assertEqual(schedule.interval_hours, 24)

    def test_s3_prefix_is_applied_once(self):
        storage = BackupStorageConnection.objects.create(
            name="Prefixed S3", bucket="bumblecd", prefix="archives",
            access_key_id="access", secret_access_key="secret",
        )
        with TemporaryDirectory() as directory, patch("apps.core.backup_storage._client") as client:
            source = Path(directory) / "backup.dump"
            source.write_bytes(b"backup")
            self.assertEqual(upload_file(storage, source, "databases/demo.dump"), "databases/demo.dump")
            client.return_value.upload_file.assert_called_once_with(
                str(source), "bumblecd", "archives/databases/demo.dump",
                ExtraArgs={"ContentType": "application/octet-stream"},
            )

    def test_control_plane_backup_task_uploads_archive(self):
        storage = BackupStorageConnection.objects.create(
            name="S3", bucket="bumblecd", access_key_id="access", secret_access_key="secret",
        )
        ControlPlaneBackupSchedule.objects.create(
            pk=1, storage_connection=storage, interval_hours=24,
            next_run=timezone.now() - timedelta(minutes=1),
        )
        with TemporaryDirectory() as directory, self.settings(DATA_DIR=Path(directory)), \
            patch("apps.core.backup_tasks.dump_database", side_effect=lambda path: path.write_bytes(b"bumblecd")), \
            patch("apps.core.backup_tasks.upload_file", return_value="control-plane/bumblecd.dump") as upload:
            backup_tasks.schedule_control_plane_backup.call_local()
        schedule = ControlPlaneBackupSchedule.objects.get(pk=1)
        self.assertIsNotNone(schedule.last_success_at)
        self.assertEqual(schedule.last_storage_key, "control-plane/bumblecd.dump")
        upload.assert_called_once()


class BackupStorageExecutionTests(TestCase):
    def test_database_backup_uploads_to_selected_storage(self):
        project = Project.objects.create(name="Example", slug="example")
        scope = Environment.objects.create(project=project, name="Staging", slug="staging")
        storage = BackupStorageConnection.objects.create(
            name="S3", bucket="bumblecd", access_key_id="access", secret_access_key="secret",
        )
        app = Application.objects.create(
            scope=scope, slug="postgres", image="postgres:17", database_engine="postgres",
            backup_storage=storage,
            environment={"POSTGRES_DB": "live", "POSTGRES_USER": "bumblecd", "POSTGRES_PASSWORD": "secret"},
            volumes=[{"name": "data", "target": "/var/lib/postgresql/data"}],
        )
        Deployment.objects.create(application=app, spec={"environment": app.environment}, state="submitted")
        run = DatabaseBackupRun.objects.create(application=app, storage_connection=storage)
        service = ServiceInfo("id", "postgres", app.image, "replicated", 1, 1)
        with TemporaryDirectory() as directory, self.settings(DATA_DIR=Path(directory)), \
            patch("apps.deployments.database_backups.owned_service", return_value=service), \
            patch("apps.deployments.database_backups.client") as client, \
            patch("apps.deployments.database_backups.upload_file", return_value="database/postgres/archive.dump") as upload:
            client.side_effect = lambda *args, stdout, **kwargs: stdout.write(b"database dump")
            execute(run)
        self.assertEqual(run.storage_key, "database/postgres/archive.dump")
        upload.assert_called_once()
