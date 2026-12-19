"""Translate the optional PostgreSQL URL into Django connection settings."""

from django.core.exceptions import ImproperlyConfigured


def postgres_settings(url):
    from psycopg.conninfo import conninfo_to_dict
    from psycopg.errors import ProgrammingError

    message = "BUMBLECD_DATABASE_URL must be a PostgreSQL URL with a host and database name."
    if not url.startswith(("postgresql://", "postgres://")):
        raise ImproperlyConfigured(message)
    try:
        params = conninfo_to_dict(url)
    except ProgrammingError:
        raise ImproperlyConfigured(message) from None
    if not params.get("host") or not params.get("dbname") or any(
        char in value for value in params.values() for char in "\r\n"
    ):
        raise ImproperlyConfigured(message)
    params.setdefault("sslmode", "require")
    params.setdefault("connect_timeout", "5")
    return {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": params.pop("dbname"),
        "HOST": params.pop("host"),
        "PORT": params.pop("port", ""),
        "USER": params.pop("user", ""),
        "PASSWORD": params.pop("password", ""),
        "OPTIONS": params,
    }
