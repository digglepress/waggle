"""Logical backups using the database image's own client tools."""

import hashlib
import os
import re
import subprocess
from datetime import timedelta
from uuid import uuid4

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone
from huey import crontab

from apps.core.backup_storage import BackupStorageError, download_file, upload_file
from apps.core.orchestration import get_orchestrator
from apps.deployments.database_templates import DATABASE_TEMPLATES
from apps.deployments.models import DatabaseBackupRun, DatabaseBackupSchedule
from apps.deployments.services import owned_service
from config.huey import huey
from orchestrator.errors import OrchestratorError

SUPPORTED = {"postgres", "mysql", "mariadb"}
TARGET = re.compile(r"\A[a-z][a-z0-9_]{0,31}\Z", re.ASCII)
TIMEOUT = 900


class BackupError(Exception):
    pass


def archive_path(run):
    return settings.DATA_DIR / "database-backups" / f"{run.application_id}-{run.pk}.dump"


def client(service, program, args, credentials, *, network, stdin=None, stdout=subprocess.DEVNULL):
    name = f"bumblecd-backup-{uuid4().hex}"
    flags = [flag for key in credentials for flag in ("--env", key)]
    try:
        result = subprocess.run(
            ["docker", "run", "--rm", "--name", name, "--network", network,
             "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
             "--entrypoint", program, *flags, *(["-i"] if stdin else []), service.image, *args],
            env={**os.environ, **credentials}, stdin=stdin or subprocess.DEVNULL,
            stdout=stdout, stderr=subprocess.DEVNULL, timeout=TIMEOUT, check=False,
        )
    except subprocess.TimeoutExpired:
        subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=15, check=False)
        raise BackupError("The database client timed out.") from None
    if result.returncode:
        raise BackupError(f"{program} failed. Check the running database, credentials, and client image.")


def execute(run):
    app = run.application
    if app.database_engine not in SUPPORTED:
        raise BackupError("Logical backups are unavailable for this engine.")
    service = owned_service(get_orchestrator(), app)
    if not service or service.replicas_running != 1:
        raise BackupError("Deploy the database and wait for its replica to start.")
    engine = DATABASE_TEMPLATES[app.database_engine]
    # Use the credentials from the deployed specification rather than an edited draft.
    deployment = app.deployments.filter(state="submitted").exclude(operation__in=["stop", "restart"]).order_by("-updated_at", "-pk").first()
    if not deployment:
        raise BackupError("No successful deployment was found.")
    network = deployment.spec.get("network", settings.PROXY_NETWORK)
    if service.labels.get("bumblecd.environment-network", settings.PROXY_NETWORK) != network:
        raise BackupError("The database network differs from its deployment. Check its network before retrying.")
    env = deployment.spec["environment"]
    database = run.database_name or env.get(engine.database_key, "")
    postgres = app.database_engine == "postgres"
    password = env.get(engine.password_key if postgres else engine.root_key)
    username = env.get(engine.username_key) if postgres else "root"
    if not all((database, password, username)):
        raise BackupError("The deployed database has incomplete credentials.")
    auth = {"PGPASSWORD" if postgres else "MYSQL_PWD": password}
    args = ["--host", service.name, "--username" if postgres else "--user", username, "--port", str(engine.port)]
    sql = "mariadb" if app.database_engine == "mariadb" else "mysql"
    path = archive_path(run)

    if run.source_id:
        if run.source.database_name != run.database_name or run.source.application_id != app.pk or run.source.state != run.State.READY or run.source.source_id:
            raise BackupError("This backup is unavailable.")
        if not TARGET.fullmatch(run.target) or run.target.casefold() == database.casefold():
            raise BackupError("Choose a fresh database name.")
        source_path = archive_path(run.source)
        if not source_path.exists() and run.source.storage_connection_id and run.source.storage_key:
            download_file(run.source.storage_connection, run.source.storage_key, source_path)
        with source_path.open("rb") as dump:
            if hashlib.file_digest(dump, "sha256").hexdigest() != run.source.checksum:
                raise BackupError("The backup checksum did not match.")
            dump.seek(0)
            if postgres:
                client(service, "createdb", [*args, "--", run.target], auth, network=network)
                client(service, "pg_restore",
                       [*args, "--dbname", run.target, "--single-transaction", "--no-owner", "--no-acl"],
                       auth, network=network, stdin=dump)
            else:
                client(service, sql, [*args, "--execute", f"CREATE DATABASE `{run.target}`"], auth, network=network)
                client(service, sql, [*args, "--database", run.target, "--binary-mode"], auth, network=network, stdin=dump)
        return

    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = path.with_suffix(".partial")
    try:
        with os.fdopen(os.open(temporary, os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600), "wb") as dump:
            if postgres:
                client(service, "pg_dump", [*args, "--format=custom", "--dbname", database], auth, network=network, stdout=dump)
            else:
                program = "mariadb-dump" if sql == "mariadb" else "mysqldump"
                flags = ["--set-gtid-purged=OFF"] if sql == "mysql" else []
                client(service, program, [*args, *flags, "--single-transaction", "--quick", "--no-tablespaces",
                                          "--skip-add-drop-table", "--", database], auth, network=network, stdout=dump)
            dump.flush()
            os.fsync(dump.fileno())
        run.size = temporary.stat().st_size
        if not run.size:
            raise BackupError("The database client returned an empty backup.")
        with temporary.open("rb") as dump:
            run.checksum = hashlib.file_digest(dump, "sha256").hexdigest()
        temporary.replace(path)
        if run.storage_connection_id:
            run.storage_key = upload_file(
                run.storage_connection, path,
                f"databases/{app.slug}/{path.name}",
            )
    finally:
        temporary.unlink(missing_ok=True)


@huey.task()
def run_backup(pk):
    if not DatabaseBackupRun.objects.filter(pk=pk, state="queued").update(state="running", updated_at=timezone.now()):
        return
    run = DatabaseBackupRun.objects.select_related(
        "application", "source", "source__storage_connection", "storage_connection",
    ).get(pk=pk)
    try:
        execute(run)
    except BackupError as exc:
        run.state, run.error = run.State.FAILED, str(exc)
    except (OSError, OrchestratorError, subprocess.SubprocessError, BackupStorageError):
        run.state, run.error = run.State.FAILED, "Could not access the database client or backup storage."
    except Exception:
        run.state, run.error = run.State.FAILED, "The backup worker encountered an unexpected error."
        raise
    else:
        run.state = run.State.READY
    finally:
        run.save(update_fields=["state", "error", "size", "checksum", "storage_key", "updated_at"])


def enqueue(run):
    try:
        run_backup(run.pk)
    except Exception:
        DatabaseBackupRun.objects.filter(pk=run.pk, state="queued").update(
            state="failed", error="Could not queue this operation.", updated_at=timezone.now(),
        )


@huey.periodic_task(crontab(minute="*"))
def schedule_backups():
    now = timezone.now()
    stale = now - timedelta(hours=1)
    DatabaseBackupRun.objects.filter(state="running", updated_at__lt=stale).update(
        state="failed", error="The worker did not finish the operation.", updated_at=now,
    )
    schedules = DatabaseBackupSchedule.objects.select_related("application").filter(
        enabled=True, next_run__lte=now, application__database_engine__in=SUPPORTED,
    )
    for schedule in schedules:
        try:
            with transaction.atomic():
                if not schedules.filter(pk=schedule.pk, next_run=schedule.next_run).update(
                    next_run=now + timedelta(hours=schedule.interval_hours),
                ):
                    continue
                run = DatabaseBackupRun.objects.create(
                    application_id=schedule.application_id,
                    database_name=schedule.database_name,
                    storage_connection_id=schedule.storage_connection_id if schedule.database_name else schedule.application.backup_storage_id,
                )
                transaction.on_commit(lambda pk=run.pk: enqueue(DatabaseBackupRun(pk=pk)))
        except IntegrityError:
            continue
