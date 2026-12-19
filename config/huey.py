"""Use the shared broker only for explicitly configured HA installations."""

from django.conf import settings
from huey import RedisHuey, SqliteHuey

options = dict(
    name=settings.INSTALLATION_NAMESPACE,
    results=True,
    store_none=False,
    immediate=getattr(settings, "HUEY_IMMEDIATE", False),
    utc=True,
)
if settings.HA:
    huey = RedisHuey(url=settings.REDIS_URL, **options)
else:
    huey = SqliteHuey(filename=str(settings.DATA_DIR / "huey.sqlite3"), **options)
