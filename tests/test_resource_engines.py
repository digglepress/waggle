"""Disposable engine integration tests. Opt in with BUMBLECD_ENGINE_TESTS=1."""

import os
import secrets
import subprocess
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from botocore.exceptions import ClientError
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase

from apps.core.backup_storage import _client, download_file, upload_file
from apps.deployments.database_templates import DATABASE_TEMPLATES
from apps.deployments.resources import clickhouse, mongodb, redis, sql
from apps.deployments.resources.catalog import CACHE, SQL, TEMPLATES
from apps.deployments.resources.common import Target
from apps.deployments.resources.runtime import garage_config, runtime_spec
from apps.deployments.resources.storage import Garage, run
from orchestrator.spec import ServiceSpec


def docker(*args, env=None):
    return subprocess.check_output(
        ["docker", *args],
        env={**os.environ, **(env or {})},
        text=True,
        timeout=300 if args[0] in ("create", "run") else 90,
    ).strip()


@unittest.skipUnless(
    os.environ.get("BUMBLECD_ENGINE_TESTS") == "1", "Requires local disposable Docker engines"
)
class EngineTests(SimpleTestCase):
    def start(self, key, adapter):
        template = DATABASE_TEMPLATES[key]
        image = {
            "keydb": "eqalpha/keydb:x86_64_v6.3.4",
            "dragonfly": "docker.dragonflydb.io/dragonflydb/dragonfly:v1.37.0",
        }.get(key, template.image)
        env = {
            k: v
            for k, v in [
                (template.database_key, "bumblecd"),
                (template.username_key, "operator"),
                (template.password_key, secrets.token_hex(16)),
                (template.root_key, secrets.token_hex(16)),
            ]
            if k
        }
        app = SimpleNamespace(
            engine=key,
            database_engine=key,
            template_key="",
            consumers=MagicMock(),
            backup_schedules=MagicMock(),
        )
        app.consumers.exists.return_value = False
        app.backup_schedules.filter.return_value.exists.return_value = False
        args = (
            (*template.arguments, "--requirepass", env[template.password_key])
            if template.arguments
            else ()
        )
        spec = runtime_spec(
            app, ServiceSpec("demo", image, args=args, env=env), {"persistent_acl": True}
        )
        options = ["--entrypoint", spec.command[0]] if spec.command else []
        if spec.user:
            options.extend(["--user", spec.user])
        command = list(spec.command[1:]) if spec.command else []
        name = docker(
            "run",
            "-d",
            "-p",
            f"127.0.0.1::{template.port}",
            *options,
            *[arg for var in env for arg in ["-e", var]],
            image,
            *command,
            *spec.args,
            env=env,
        )
        self.addCleanup(docker, "rm", "-fv", name)
        port = int(docker("port", name, str(template.port)).split(":")[-1])
        target = Target(app, "127.0.0.1", port, env)
        end = time.monotonic() + 75
        while True:
            try:
                adapter.run(target, "overview", {})
                return target, name
            except Exception:
                if (
                    time.monotonic() > end
                    or docker("inspect", "--format", "{{.State.Running}}", name) != "true"
                ):
                    raise
                time.sleep(1)

    def test_sql(self):
        for key in SQL:
            with self.subTest(engine=key):
                t, _ = self.start(key, sql)
                sql.run(t, "create_database", {"database": "sample"})
                with sql.connect(t, "sample") as cursor:
                    cursor.execute(
                        "CREATE TABLE "
                        + ("public." if key == "postgres" else "")
                        + "items (id INT PRIMARY KEY, label VARCHAR(64))"
                    )
                d = {"database": "sample", "table": "items"}
                self.assertTrue(sql.run(t, "structure", d)["rows"])
                sql.run(t, "insert", {**d, "values": {"id": 1, "label": "one"}})
                self.assertEqual(sql.run(t, "rows", d)["primary"], ["id"])
                row = {**d, "identity": {"id": 1}}
                sql.run(t, "edit", {**row, "values": {"label": "two"}})
                self.assertEqual(sql.run(t, "rows", d)["rows"][0]["label"], "two")
                sql.run(t, "delete", row)
                account = {
                    **d,
                    "user": "reader",
                    "password": secrets.token_hex(18),
                    "privilege": "SELECT",
                }
                for op in ["add_user", "grant", "revoke", "password", "drop_user", "drop_database"]:
                    sql.run(t, op, account)
            self.doCleanups()

    def test_cache(self):
        for key in CACHE:
            with self.subTest(engine=key):
                t, container = self.start(key, redis)
                for kind, value in [
                    ("string", "one"),
                    ("hash", {"a": "b"}),
                    ("list", ["a"]),
                    ("set", ["a"]),
                    ("zset", {"a": 3}),
                ]:
                    d = dict(key=kind, kind=kind, values=value, ttl="120")
                    redis.run(t, "insert", d)
                    self.assertEqual(redis.run(t, "get", d)["rows"][0]["kind"], kind)
                    redis.run(t, "expire", d)
                    redis.run(t, "delete", d)
                if key != "dragonfly":
                    account = dict(user="reader", access="read", password=secrets.token_hex(16))
                    redis.run(t, "add_user", account)
                    docker("restart", container)
                    time.sleep(2)
                    t.port = int(docker("port", container, "6379").split(":")[-1])
                    self.assertIn("reader", [u["user"] for u in redis.run(t, "users", {})["rows"]])
                    redis.run(t, "drop_user", account)
            self.doCleanups()

    def test_mongodb(self):
        t, _ = self.start("mongodb", mongodb)
        d = dict(
            database="sample",
            collection="items",
            column="sku",
            values='{"_id":1,"sku":"sku"}',
            identity='{"_id":1}',
        )
        for op in [
            "create_database",
            "add_index",
            "insert",
            "edit",
            "rows",
            "delete",
            "drop_database",
        ]:
            mongodb.run(t, op, d)

    def test_clickhouse(self):
        t, _ = self.start("clickhouse", clickhouse)
        d = dict(database="sample")
        for op in ["create_database", "tables", "activity", "users", "roles", "drop_database"]:
            clickhouse.run(t, op, d)

    def test_object_storage(self):
        for engine in ("garage", "silo"):
            with self.subTest(engine=engine), tempfile.TemporaryDirectory() as work:
                template = TEMPLATES[engine]
                env = (
                    dict(
                        GARAGE_DEFAULT_ACCESS_KEY="GK" + secrets.token_hex(12),
                        GARAGE_DEFAULT_SECRET_KEY=secrets.token_hex(32),
                        BUMBLECD_RPC_SECRET=secrets.token_hex(32),
                        BUMBLECD_ADMIN_TOKEN=secrets.token_hex(32),
                    )
                    if engine == "garage"
                    else dict(
                        MINIO_ROOT_USER=secrets.token_hex(10),
                        MINIO_ROOT_PASSWORD=secrets.token_hex(32),
                        MINIO_BROWSER="off",
                    )
                )
                app = MagicMock(engine=engine, pk=1, template_key=engine)
                app.bucket_connections.filter.return_value.exists.return_value = False
                spec = runtime_spec(app, ServiceSpec("demo", template.image, env=env), {})
                ports = [template.port, 3903] if engine == "garage" else [template.port]
                container = docker(
                    "create",
                    *[arg for port in ports for arg in ["-p", f"127.0.0.1::{port}"]],
                    *[arg for var in spec.env for arg in ["-e", var]],
                    template.image,
                    *spec.args,
                    env=spec.env,
                )
                self.addCleanup(docker, "rm", "-fv", container)
                if engine == "garage":
                    config = Path(work) / "garage.toml"
                    config.write_text(garage_config(env))
                    docker("cp", str(config), container + ":/etc/garage.toml")
                docker("start", container)
                mapped = [
                    int(docker("port", container, str(port)).split(":")[-1]) for port in ports
                ]
                t = Target(app, "127.0.0.1", mapped[0], env)
                with patch.object(Garage, "admin_port", mapped[-1]):
                    self.check_storage(t, Path(work))
            self.doCleanups()

    def check_storage(self, t, work):
        def call(op, **data):
            return run(t, op, {"bucket": "qa-backups", **data})

        end = time.monotonic() + 45
        while True:
            try:
                run(t, "overview", {})
                break
            except Exception:
                if time.monotonic() > end:
                    raise
                time.sleep(1)
        call("create_bucket")
        call("create_bucket", bucket="qa-unrelated")
        call("backup")
        storage = SimpleNamespace(**t.app.bucket_connections.create.call_args.kwargs, prefix="")
        source = work / "data"
        source.write_bytes(os.urandom(65536))
        upload_file(storage, source, "backups/sample")
        restored = work / "restored"
        download_file(storage, "backups/sample", restored)
        self.assertEqual(restored.read_bytes(), source.read_bytes())
        with closing(_client(storage)) as client, self.assertRaises(ClientError) as exc:
            client.list_objects_v2(Bucket="qa-unrelated")
        self.assertEqual(exc.exception.response["ResponseMetadata"]["HTTPStatusCode"], 403)
        handle = call("start", key="note")["handle"]
        tag = call(
            "part",
            key="note",
            handle=handle,
            part="1",
            file=SimpleUploadedFile("chunk", b"content"),
        )["etag"]
        call("finish", key="note", handle=handle, parts=[tag])
        self.assertEqual(call("text", key="note")["text"], "content")
        call("move", key="note", destination="folder/note")
        self.assertEqual(call("objects", prefix="folder/")["rows"][0]["key"], "folder/note")
        call("permissions", access_key=storage.access_key_id, access="read")
        call("disable", access_key=storage.access_key_id)
        call("revoke", access_key=storage.access_key_id)
        call("delete_bucket", bucket="qa-unrelated")


@unittest.skipUnless(
    os.environ.get("BUMBLECD_TEMPLATE_TESTS") == "1", "Requires Docker and the curated service images"
)
class ServiceTests(SimpleTestCase):
    def check_service(self, key):
        import requests

        from apps.deployments.resources.catalog import connection_variables
        from apps.deployments.resources.install import InstallInput, configure

        template = TEMPLATES[key]
        net = "wg-test-" + secrets.token_hex(6)
        docker("network", "create", net)
        self.addCleanup(docker, "network", "rm", net)
        if key == "wordpress":
            password = secrets.token_hex(18)
            db_env = dict(
                MYSQL_DATABASE="blog",
                MYSQL_USER="author",
                MYSQL_PASSWORD=password,
                MYSQL_ROOT_PASSWORD=secrets.token_hex(18),
            )
            db = docker(
                "run",
                "-d",
                "--network",
                net,
                "--network-alias",
                "db",
                *[s for k in db_env for s in ["-e", k]],
                "mysql:8.4",
                env=db_env,
            )
            self.addCleanup(docker, "rm", "-fv", db)
            env = connection_variables(key, "mysql", "db", 3306, "blog", "author", password)
        else:
            data = InstallInput(data={"template": key, "slug": key, "node": "fixture"})
            data.is_valid(raise_exception=True)
            app = SimpleNamespace(database_engine="")
            configure(app, data.validated_data, None, [])
            env = app.environment
        name = docker(
            "run",
            "-d",
            "--network",
            net,
            "-v",
            template.path,
            "-p",
            f"127.0.0.1::{template.port}",
            *[s for k in env for s in ["-e", k]],
            template.image,
            env=env,
        )
        self.addCleanup(docker, "rm", "-fv", name)
        port = int(docker("port", name, str(template.port)).split(":")[-1])
        end = time.monotonic() + 140
        while time.monotonic() < end:
            try:
                response = requests.get(
                    f"http://127.0.0.1:{port}/", timeout=4, allow_redirects=False
                )
                if 200 <= response.status_code < 400:
                    return
            except requests.RequestException:
                pass
            if docker("inspect", "--format", "{{.State.Running}}", name) != "true":
                break
            time.sleep(2)
        self.fail(f"{template.name} did not start")

    def test_gitea(self):
        self.check_service("gitea")

    def test_grafana(self):
        self.check_service("grafana")

    def test_uptime(self):
        self.check_service("uptime-kuma")

    def test_n8n(self):
        self.check_service("n8n")

    def test_wordpress(self):
        self.check_service("wordpress")
