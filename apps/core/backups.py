"""Take consistent database backups without including the local job queue."""

import os
import sqlite3
import subprocess
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from django.db import connections


class BackupError(RuntimeError):
    pass


def dump_database(destination: Path) -> None:
    """Create an online backup using the configured BumbleCD database backend."""
    db = connections["default"]
    if db.vendor == "postgresql":
        dump_postgres(db.settings_dict, destination)
    elif db.vendor == "sqlite":
        copy_database(Path(db.settings_dict["NAME"]), destination)
    else:
        raise BackupError("Unsupported database backend.")


def dump_postgres(config, destination: Path) -> None:
    keys = {"NAME": "dbname", "HOST": "host", "PORT": "port", "USER": "user"}
    params = {**config["OPTIONS"], **{key: config[field] for field, key in keys.items() if config[field]}}
    with TemporaryDirectory(prefix="bumblecd-postgres-") as directory:
        service = Path(directory) / "pg_service.conf"
        service.write_text("[bumblecd_backup]\n" + "".join(f"{key}={value}\n" for key, value in params.items()),
                           encoding="utf-8")
        env = {**os.environ, "PGSERVICEFILE": str(service), "PGPASSWORD": config["PASSWORD"]}
        fd = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        try:
            with os.fdopen(fd, "wb") as output:
                subprocess.run(
                    ["pg_dump", "--format=custom", "--no-password", "--dbname=service=bumblecd_backup"],
                    env=env, stdout=output, stderr=subprocess.DEVNULL, check=True,
                )
        except BaseException:
            destination.unlink(missing_ok=True)
            raise


def copy_database(source: Path, destination: Path, *, restore: bool = False) -> None:
    """Create a standalone database at a new path; never replace an existing file."""
    source_uri = source.resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(source_uri, uri=True)) as origin:
        # Only remove destination on failure if this invocation created it.
        os.close(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        try:
            with closing(sqlite3.connect(destination)) as copy:
                origin.backup(copy, pages=128)
                copy.execute("PRAGMA trusted_schema=OFF")
                copy.execute("PRAGMA journal_mode=DELETE")
                if copy.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                    raise BackupError("The database failed SQLite integrity checks.")
                tables = {name for (name,) in copy.execute(
                    "SELECT name FROM sqlite_schema WHERE type = 'table'"
                )}
                if not {"auth_user", "django_migrations"}.issubset(tables):
                    raise BackupError("The file is not a BumbleCD database.")
                if restore:
                    _discard_in_flight_jobs(copy, tables)
        except BaseException:
            destination.unlink(missing_ok=True)
            raise


def _discard_in_flight_jobs(copy: sqlite3.Connection, tables: set[str]) -> None:
    """The restored data directory does not have the original Huey queue."""
    message = "Interrupted by database restore. Check Swarm before retrying."
    with copy:
        if "deployments_deployment" in tables:
            copy.execute(
                "UPDATE deployments_deployment SET state = 'failed', error = ? "
                "WHERE state IN ('queued', 'running')",
                (message,),
            )
        if "servers_server" in tables:
            copy.execute(
                "UPDATE servers_server SET status = 'error', bootstrap_error = ?, last_error = ? "
                "WHERE status IN ('pending', 'provisioning')",
                (message, message),
            )
