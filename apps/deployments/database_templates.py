"""Built-in database service defaults."""

from dataclasses import dataclass


def managed_environment(env):
    """Read old encrypted deployment snapshots without rewriting credentials or health checks."""
    values = dict(env)
    for suffix in ("DB_PASSWORD", "RPC_SECRET", "ADMIN_TOKEN"):
        if "WAGGLE_" + suffix in env:
            values.setdefault("BUMBLECD_" + suffix, env["WAGGLE_" + suffix])
    return values


@dataclass(frozen=True)
class DatabaseTemplate:
    name: str
    image: str
    port: int
    data_path: str
    description: str
    password_key: str
    username_key: str = ""
    database_key: str = ""
    root_key: str = ""
    arguments: tuple[str, ...] = ()
    healthcheck: str = ""


DATABASE_TEMPLATES = {
    "postgres": DatabaseTemplate(
        "PostgreSQL", "postgres:17", 5432, "/var/lib/postgresql/data", "Relational database with advanced SQL.",
        "POSTGRES_PASSWORD", "POSTGRES_USER", "POSTGRES_DB",
        healthcheck='pg_isready -h 127.0.0.1 -U "$POSTGRES_USER"',
    ),
    "mysql": DatabaseTemplate(
        "MySQL", "mysql:8.4", 3306, "/var/lib/mysql", "General-purpose relational database.",
        "MYSQL_PASSWORD", "MYSQL_USER", "MYSQL_DATABASE", "MYSQL_ROOT_PASSWORD",
        healthcheck="mysqladmin ping --silent",
    ),
    "mariadb": DatabaseTemplate(
        "MariaDB", "mariadb:11.4", 3306, "/var/lib/mysql", "MySQL-compatible relational database.",
        "MARIADB_PASSWORD", "MARIADB_USER", "MARIADB_DATABASE", "MARIADB_ROOT_PASSWORD",
        healthcheck="healthcheck.sh --connect --innodb_initialized",
    ),
    "redis": DatabaseTemplate(
        "Redis", "redis:8", 6379, "/data", "In-memory store for caches, queues, and sessions.",
        "BUMBLECD_DB_PASSWORD", arguments=("redis-server", "--bind", "0.0.0.0", "--appendonly", "yes"),
        healthcheck='REDISCLI_AUTH="$BUMBLECD_DB_PASSWORD" redis-cli ping | grep -qx PONG',
    ),
    "valkey": DatabaseTemplate(
        "Valkey", "valkey/valkey:8", 6379, "/data", "Redis-compatible in-memory store.",
        "BUMBLECD_DB_PASSWORD", arguments=("valkey-server", "--bind", "0.0.0.0", "--appendonly", "yes"),
        healthcheck='VALKEYCLI_AUTH="$BUMBLECD_DB_PASSWORD" valkey-cli ping | grep -qx PONG',
    ),
    "keydb": DatabaseTemplate(
        "KeyDB", "eqalpha/keydb:latest", 6379, "/data", "Multithreaded Redis-compatible store.",
        "BUMBLECD_DB_PASSWORD",
        arguments=("keydb-server", "/etc/keydb/keydb.conf", "--bind", "0.0.0.0", "--appendonly", "yes"),
        healthcheck='REDISCLI_AUTH="$BUMBLECD_DB_PASSWORD" keydb-cli ping | grep -qx PONG',
    ),
    "dragonfly": DatabaseTemplate(
        "Dragonfly", "docker.dragonflydb.io/dragonflydb/dragonfly:latest", 6379, "/data",
        "Redis-compatible in-memory store with disk snapshots.", "BUMBLECD_DB_PASSWORD",
        arguments=("--dir=/data", "--snapshot_cron=*/5 * * * *", "--proactor_threads=1"),
    ),
    "mongodb": DatabaseTemplate(
        "MongoDB", "mongo:8.0", 27017, "/data/db", "Document database for JSON-like data.",
        "MONGO_INITDB_ROOT_PASSWORD", "MONGO_INITDB_ROOT_USERNAME",
        healthcheck="mongosh --quiet --eval 'quit(db.adminCommand({ping:1}).ok ? 0 : 1)'",
    ),
    "clickhouse": DatabaseTemplate(
        "ClickHouse", "clickhouse/clickhouse-server:25.8", 9000, "/var/lib/clickhouse",
        "Column-oriented database for analytics.", "CLICKHOUSE_PASSWORD", "CLICKHOUSE_USER", "CLICKHOUSE_DB",
    ),
}
