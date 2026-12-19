"""S3-compatible storage helpers for BumbleCD backup archives."""

from pathlib import Path

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError


class BackupStorageError(RuntimeError):
    """Raised when an archive cannot be read from or written to object storage."""


def _client(storage):
    return boto3.client(
        "s3",
        endpoint_url=storage.endpoint or None,
        region_name=storage.region or None,
        aws_access_key_id=storage.access_key_id or None,
        aws_secret_access_key=storage.secret_access_key or None,
        config=Config(
            signature_version="s3v4", request_checksum_calculation="when_required", response_checksum_validation="when_required",
            s3={"addressing_style": "path" if storage.path_style else "auto"},
        ),
    )


def object_key(storage, key: str) -> str:
    prefix = (storage.prefix or "").strip("/")
    return f"{prefix}/{key.lstrip('/')}" if prefix else key.lstrip("/")


def upload_file(storage, source: Path, key: str) -> str:
    # Persist the logical key without the connection prefix.  The prefix is
    # applied exactly once for the remote object and again by download_file.
    logical_key = key.lstrip("/")
    try:
        _client(storage).upload_file(
            str(source), storage.bucket, object_key(storage, logical_key),
            ExtraArgs={"ContentType": "application/octet-stream"},
        )
    except (BotoCoreError, ClientError, OSError) as exc:
        raise BackupStorageError("Could not upload the backup to object storage.") from exc
    return logical_key


def download_file(storage, key: str, destination: Path) -> None:
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = destination.with_suffix(destination.suffix + ".partial")
    try:
        _client(storage).download_file(storage.bucket, object_key(storage, key), str(temporary))
        temporary.replace(destination)
        destination.chmod(0o600)
    except (BotoCoreError, ClientError, OSError) as exc:
        temporary.unlink(missing_ok=True)
        raise BackupStorageError("Could not download the backup from object storage.") from exc
