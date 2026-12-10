import sqlite3
import subprocess
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError
from django.db import connections

from apps.core.backups import BackupError, copy_database, dump_postgres


class Command(BaseCommand):
    help = "Create an online backup of Waggle's database at a new file path."

    def add_arguments(self, parser):
        parser.add_argument("destination", type=Path)

    def handle(self, *args, **options):
        db = connections["default"]
        destination = options["destination"]
        try:
            if db.vendor == "postgresql":
                dump_postgres(db.settings_dict, destination)
            elif db.vendor == "sqlite":
                copy_database(Path(db.settings_dict["NAME"]), destination)
            else:
                raise CommandError("Unsupported database backend.")
        except subprocess.CalledProcessError:
            raise CommandError(
                "PostgreSQL backup failed. Check access and use pg_dump at least as new as the server."
            ) from None
        except (BackupError, OSError, sqlite3.Error) as exc:
            raise CommandError(f"Backup failed: {exc}") from exc
        self.stdout.write(self.style.SUCCESS(f"Backed up Waggle to {destination}"))
