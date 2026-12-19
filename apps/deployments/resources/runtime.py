"""Runtime invariants for services with local persistent state."""

import hashlib
import json
from dataclasses import replace

from django.conf import settings

from apps.deployments.database_templates import managed_environment
from orchestrator.spec import FileRef

from .catalog import STORES, TEMPLATES


def garage_config(env):
    env = managed_environment(env)
    # This file is delivered as a Swarm secret. Its credentials never enter a Docker config.
    return f"""metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "127.0.0.1:3901"
rpc_public_addr = "127.0.0.1:3901"
rpc_secret = {json.dumps(env["BUMBLECD_RPC_SECRET"])}
[s3_api]
s3_region = "garage"
api_bind_addr = "[::]:3900"
[admin]
api_bind_addr = "[::]:3903"
admin_token = {json.dumps(env["BUMBLECD_ADMIN_TOKEN"])}
"""


def runtime_spec(app, spec, values):
    if app.template_key == "garage":
        config = garage_config(spec.env).encode()
        name = f"{settings.OBJECT_PREFIX}-{app.pk}-garage-{hashlib.sha256(config).hexdigest()[:16]}"
        return replace(
            spec,
            secrets=(FileRef(name, "/etc/garage.toml", mode=0o400),),
            args=("/garage", "server", "--single-node", "--default-access-key"),
            env={k: v for k, v in spec.env.items() if not k.startswith(("BUMBLECD_", "WAGGLE_"))},
        )
    if app.template_key == "silo":
        return replace(spec, args=("server", "/data", "--console-address", ":9001"))
    if app.database_engine in ("valkey", "redis", "keydb") and values.get("persistent_acl"):
        # The daemon needs write permission to rename its ACL file on SAVE.
        user = "valkey" if app.engine == "valkey" else "redis"
        password = hashlib.sha256(spec.env["BUMBLECD_DB_PASSWORD"].encode()).hexdigest()
        script = f"""set -eu
if [ ! -s /data/users.acl ]; then
  umask 077
  echo 'user default on #{password} ~* &* +@all' > /data/users.acl.tmp
  mv /data/users.acl.tmp /data/users.acl
fi
exec "$@" --aclfile /data/users.acl"""
        args = spec.args[:-2]
        if app.engine == "keydb":
            args = (args[0], *args[2:])
            script = script.replace(" &*", "")
            # KeyDB ships a root-owned data directory. Match its stock entrypoint
            # and drop privileges before reading or creating any ACL file.
            args = (script, *args)
            script = 'set -eu; chown keydb:keydb /data; inner=$1; shift; exec gosu keydb /bin/sh -c "$inner" init "$@"'
        return replace(
            spec,
            command=("/bin/sh", "-c"),
            args=(script, "init", *args),
            user=user if app.engine != "keydb" else None,
        )
    return spec


def check_storage_route(app, port, path):
    if app.template_key in STORES:
        if not (settings.CADDY_EDGE or settings.ROUTE_TLS):
            raise ValueError("Enable HTTPS routing before exposing S3.")
        if port != TEMPLATES[app.template_key].port or path:
            raise ValueError("Only the S3 API port at the domain root can be published.")
