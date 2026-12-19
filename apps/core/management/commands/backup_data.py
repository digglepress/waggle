import subprocess
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from apps.core.backups import BackupError, dump_database


class Command(BaseCommand):
    help = "Create an online backup of BumbleCD's database at a new file path."

    def add_arguments(self, parser):
        parser.add_argument("destination", type=Path)

    def handle(self, *args, **options):
        destination = options["destination"]
        try:
            dump_database(destination)
        except subprocess.CalledProcessError:
            raise CommandError(
                "PostgreSQL backup failed. Check access and use pg_dump at least as new as the server."
            ) from None
        except (BackupError, OSError) as exc:
            raise CommandError(f"Backup failed: {exc}") from exc
        self.stdout.write(self.style.SUCCESS(f"Backed up BumbleCD to {destination}"))
