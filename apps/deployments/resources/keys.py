"""Private engine administration. Generated keys are scoped to an individual bucket."""

import json
import re
import secrets

import requests
import urllib3
from minio import MinioAdmin
from minio.credentials import StaticProvider

from .common import require, table


class Garage:
    region = "garage"
    admin_port = 3903

    def __init__(self, t):
        self.host = t.host
        self.token = t.env["BUMBLECD_ADMIN_TOKEN"]
        self.root = t.env["GARAGE_DEFAULT_ACCESS_KEY"]
        self.secret = t.env["GARAGE_DEFAULT_SECRET_KEY"]

    def admin(self, name, body=None, **params):
        response = requests.request(
            "GET" if body is None else "POST",
            f"http://{self.host}:{self.admin_port}/v2/{name}",
            params=params,
            json=body,
            headers={"Authorization": "Bearer " + self.token},
            timeout=6,
            allow_redirects=False,
        )
        response.raise_for_status()
        return response.json() if response.content else None

    def list(self):
        return table(
            [
                dict(access_key=k["id"], name=k["name"], disabled=k["expired"])
                for k in self.admin("ListKeys")
                if k["id"] != self.root
            ]
        )

    def info(self, bucket):
        return self.admin("GetBucketInfo", globalAlias=bucket)

    def grant(self, bucket, key, access):
        item = dict(bucketId=self.info(bucket)["id"], accessKeyId=key)
        self.admin(
            "DenyBucketKey", {**item, "permissions": dict(read=True, write=True, owner=False)}
        )
        self.admin(
            "AllowBucketKey",
            {**item, "permissions": dict(read=True, write=access == "write", owner=False)},
        )

    def create(self, bucket, access):
        data = self.admin("CreateKey", dict(name="bumblecd-" + bucket))
        key = data["accessKeyId"]
        try:
            self.grant(bucket, key, access)
        except Exception:
            self.remove(key)
            raise
        return key, data["secretAccessKey"]

    def remove(self, key):
        self.admin("DeleteKey", {}, id=key)

    def disable(self, key):
        self.admin("UpdateKey", {"expiration": "2000-01-01T00:00:00.000Z"}, id=key)


def policy(bucket, access):
    actions = ["s3:GetObject"]
    if access == "write":
        actions += [
            "s3:PutObject",
            "s3:DeleteObject",
            "s3:AbortMultipartUpload",
            "s3:ListMultipartUploadParts",
        ]
    arn = "arn:aws:s3:::" + bucket
    return dict(
        Version="2012-10-17",
        Statement=[
            dict(Effect="Allow", Action=["s3:ListBucket", "s3:GetBucketLocation"], Resource=[arn]),
            dict(Effect="Allow", Action=actions, Resource=[arn + "/*"]),
        ],
    )


class Silo:
    region = "us-east-1"

    def __init__(self, t):
        self.root = t.env["MINIO_ROOT_USER"]
        self.secret = t.env["MINIO_ROOT_PASSWORD"]
        self.admin = MinioAdmin(
            endpoint=f"{t.host}:{t.port}",
            credentials=StaticProvider(self.root, self.secret),
            secure=False,
            http_client=urllib3.PoolManager(timeout=6, retries=False),
        )

    def list(self):
        data = json.loads(self.admin.list_service_account(self.root))
        return table(
            [
                dict(access_key=k["accessKey"], status=k.get("accountStatus"))
                for k in data.get("accounts") or []
            ]
        )

    def grant(self, bucket, key, access):
        self.admin.update_service_account(access_key=key, policy=policy(bucket, access))

    def create(self, bucket, access):
        key = secrets.token_hex(10)
        secret = secrets.token_hex(20)
        self.admin.add_service_account(
            access_key=key, secret_key=secret, policy=policy(bucket, access)
        )
        return key, secret

    def remove(self, key):
        self.admin.delete_service_account(key)

    def disable(self, key):
        self.admin.update_service_account(access_key=key, status="off")


def credentials(t, provider, op, d):
    if op == "keys":
        return provider.list()
    key = d.get("access_key", "")
    if op not in ("create_key", "backup"):
        require(
            re.fullmatch(r"[A-Za-z0-9_-]{3,128}", key) and key != provider.root,
            "Choose a non-management key.",
        )
        require(
            not t.app.bucket_connections.filter(access_key_id=key).exists(),
            "Disconnect the backup integration first.",
        )
        require(any(item["access_key"] == key for item in provider.list()["rows"]), "Unknown key.")
    bucket = d.get("bucket", "")
    access = d.get("access", "write")
    require(access in ("read", "write"))
    if op == "revoke":
        provider.remove(key)
    elif op == "disable":
        provider.disable(key)
    elif op == "permissions":
        provider.grant(bucket, key, access)
    else:
        if op == "backup":
            require(
                not t.app.bucket_connections.filter(bucket=bucket).exists(),
                "Already registered for backups.",
            )
        new, secret = provider.create(bucket, access)
        try:
            if op == "backup":
                t.app.bucket_connections.create(
                    name=f"{t.app.pk} · {bucket}",
                    bucket=bucket,
                    region=provider.region,
                    endpoint=f"http://{t.host}:{t.port}",
                    access_key_id=new,
                    secret_access_key=secret,
                    path_style=True,
                )
                return {"message": "Bucket registered in Integrations → S3 connections."}
            if op == "rotate":
                provider.remove(key)
        except Exception:
            provider.remove(new)
            raise
        return table(
            [dict(access_key=new, secret_key=secret)],
            message="Copy the secret now. It is shown once.",
        )
    return {"message": "Access updated."}
