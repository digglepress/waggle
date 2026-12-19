"""Settings shared by Django and commands that run before Django starts."""

import os
from pathlib import Path


def setting(name: str, default: str | None = None) -> str | None:
    """An explicitly set BumbleCD variable always takes precedence, even when empty."""
    if name.startswith("BUMBLECD_") and name not in os.environ:
        return os.environ.get("WAGGLE_" + name.removeprefix("BUMBLECD_"), default)
    return os.environ.get(name, default)


def installation_namespace(data_dir: Path) -> str:
    """Keep existing Swarm object names and task queues across the rename."""
    if (
        (data_dir / "waggle.sqlite3").is_file()
        or "WAGGLE_SECRET_KEY" in os.environ
        or os.environ.get("BUMBLECD_LEGACY_INSTALL") == "1"
    ):
        return "waggle"
    return "bumblecd"


def sqlite_path(data_dir: Path) -> Path:
    current = data_dir / "bumblecd.sqlite3"
    previous = data_dir / "waggle.sqlite3"
    return previous if previous.is_file() and not current.exists() else current
