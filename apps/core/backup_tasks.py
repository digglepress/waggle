"""Periodic backups of BumbleCD's own control-plane database."""

from datetime import timedelta
from uuid import uuid4

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from huey import crontab

from apps.core.backup_storage import BackupStorageError, upload_file
from apps.core.backups import BackupError, dump_database
from apps.core.models import ControlPlaneBackupSchedule
from config.huey import huey


@huey.periodic_task(crontab(minute="*"))
def schedule_control_plane_backup():
    now = timezone.now()
    if not ControlPlaneBackupSchedule.objects.filter(pk=1, next_run__lte=now).exists():
        return
    with transaction.atomic():
        try:
            # PostgreSQL cannot lock the nullable side of the storage join.
            locked = ControlPlaneBackupSchedule.objects.select_for_update(
                of=("self",),
            ).select_related("storage_connection").get(pk=1)
        except ControlPlaneBackupSchedule.DoesNotExist:
            # The schedule may have been switched back to manual mode after the
            # due check but before this transaction acquired its lock.
            return
        if locked.next_run > now:
            return
        locked.next_run = now + timedelta(hours=locked.interval_hours)
        locked.last_run_at = now
        locked.last_error = ""
        locked.save(update_fields=["next_run", "last_run_at", "last_error"])
        schedule = locked

    destination = settings.DATA_DIR / "control-plane-backups" / f"bumblecd-{now:%Y%m%dT%H%M%SZ}-{uuid4().hex[:10]}.dump"
    try:
        destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        dump_database(destination)
        storage_key = ""
        if schedule.storage_connection_id:
            storage_key = upload_file(
                schedule.storage_connection, destination,
                f"control-plane/{destination.name}",
            )
    except (BackupError, BackupStorageError, OSError) as exc:
        ControlPlaneBackupSchedule.objects.filter(pk=1).update(last_error=str(exc)[:240])
    except Exception:
        # Keep the periodic worker alive and expose a safe status to the
        # control-plane page if a database driver raises an unexpected error.
        ControlPlaneBackupSchedule.objects.filter(pk=1).update(
            last_error="The control-plane database backup failed.",
        )
    else:
        ControlPlaneBackupSchedule.objects.filter(pk=1).update(
            last_success_at=timezone.now(), last_error="", last_storage_key=storage_key,
        )
