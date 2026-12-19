"""Bounded cache operations with optimistic concurrency on value replacement."""

import json

import redis
from redis.backoff import NoBackoff
from redis.retry import Retry

from .common import document, ident, number, require, table


def run(t, op, d):
    with redis.Redis(
        host=t.host,
        port=t.port,
        password=t.env["BUMBLECD_DB_PASSWORD"],
        socket_connect_timeout=4,
        socket_timeout=5,
        decode_responses=True,
        protocol=2,
        retry=Retry(NoBackoff(), 0),
    ) as client:
        return operate(client, op, d)


def operate(client, op, d):
    if op == "overview":
        info = client.info()
        return table(
            [
                {
                    k: info.get(k)
                    for k in (
                        "redis_version",
                        "connected_clients",
                        "used_memory_human",
                        "keyspace_hits",
                        "keyspace_misses",
                        "evicted_keys",
                    )
                }
            ]
        )
    cursor = number(d.get("cursor") or 0, 2**64 - 1)
    if op == "keys":
        following, keys = client.scan(cursor, match=d.get("search") or "*", count=50)
        with client.pipeline(transaction=False) as pipe:
            for key in keys:
                pipe.type(key).ttl(key)
            results = iter(pipe.execute())
            return table(
                [dict(key=k, kind=next(results), ttl=next(results)) for k in keys],
                next=str(following or ""),
            )
    if op == "users":
        return table(
            [
                {
                    "user": u["username"],
                    "enabled": u["enabled"],
                    "commands": u["commands"],
                    "keys": u["keys"],
                }
                for u in (client.acl_getuser(n) | {"username": n} for n in client.acl_users())
            ]
        )
    if op in ("add_user", "drop_user"):
        user = ident(d["user"])
        require(user.lower() != "default", "The default account is protected.")
        if op == "add_user":
            require(len(d["password"]) >= 12 and d["access"] in ("read", "write"))
            prefix = d.get("prefix", "")
            require(not prefix or ident(prefix))
            rules = ["+@read"] + (
                ["+@write", "-flushall", "-flushdb"] if d["access"] == "write" else []
            )
            client.execute_command(
                "ACL",
                "SETUSER",
                user,
                "reset",
                "on",
                ">" + d["password"],
                "~" + prefix + "*",
                *rules,
                "-@dangerous",
                "-@admin",
            )
        else:
            client.acl_deluser(user)
        client.acl_save()
        return {"message": "Access rules saved."}
    key = d["key"]
    require(0 < len(key) <= 1024)
    if op == "get":
        kind = client.type(key)
        require(
            kind in {"string", "hash", "list", "set", "zset"}, "No supported value at that key."
        )
        sizes = {
            "string": client.strlen,
            "list": client.llen,
            "set": client.scard,
            "hash": client.hlen,
            "zset": client.zcard,
        }
        require(
            sizes[kind](key) <= (500000 if kind == "string" else 2000),
            "Value too large for inline editing.",
        )
        read = {
            "string": client.get,
            "list": lambda k: client.lrange(k, 0, -1),
            "set": lambda k: sorted(client.smembers(k)),
            "hash": client.hgetall,
            "zset": lambda k: dict(client.zrange(k, 0, -1, withscores=True)),
        }
        value = read[kind](key)
        return table(
            [
                dict(
                    key=key,
                    kind=kind,
                    values=value if kind == "string" else json.dumps(value),
                    ttl=client.ttl(key),
                )
            ]
        )
    if op == "delete":
        client.delete(key)
        return {"message": "Key deleted."}
    ttl = number(d.get("ttl") or 0, 2**31 - 1)
    with client.pipeline() as pipe:
        pipe.watch(key)
        require(bool(pipe.exists(key)) == (op != "insert"), "Check whether the key already exists.")
        pipe.multi()
        if op != "expire":
            kind = d["kind"]
            value = d["values"]
            require(kind in {"string", "hash", "list", "set", "zset"})
            pipe.delete(key)
            if kind == "string":
                pipe.set(key, value)
            elif kind in {"hash", "zset"}:
                mapping = document(value)
                require(all(type(v) in (int, float, str) for v in mapping.values()))
                if kind == "zset":
                    import math

                    require(all(math.isfinite(float(v)) for v in mapping.values()))
                    pipe.zadd(key, mapping)
                else:
                    pipe.hset(key, mapping=mapping)
            else:
                items = document(value, list)
                require(all(type(v) in (int, float, str) for v in items))
                (pipe.rpush if kind == "list" else pipe.sadd)(key, *items)
        if ttl:
            pipe.expire(key, ttl)
        else:
            pipe.persist(key)
        pipe.execute()
    return {"message": "Key updated."}
