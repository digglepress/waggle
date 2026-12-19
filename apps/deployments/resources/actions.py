"""The same per-engine allowlist drives the GUI and authorizes each request."""

from dataclasses import asdict, dataclass

from apps.core.access import has_permission

from .catalog import TEMPLATES


@dataclass(frozen=True)
class Action:
    group: str
    title: str
    fields: str = ""
    permission: str = "inspect"
    confirm: bool = False

    def public(self, name):
        return {**asdict(self), "name": name, "fields": self.fields.split()}


def actions(app, user):
    engine = TEMPLATES[app.engine].manager
    catalog = {}

    def add(name, group, title, fields="", permission="inspect", confirm=False):
        catalog[name] = Action(group, title, fields, permission, confirm)

    if engine:
        add("overview", "Overview", "Overview")
    if engine in ("sql", "clickhouse", "mongodb"):
        mongo = engine == "mongodb"
        ch = engine == "clickhouse"
        db = "Databases"
        add("databases", db, "Databases")
        add(
            "create_database",
            db,
            "Create database or collection" if mongo else "Create database",
            "database collection" if mongo else "database",
            "create_database",
        )
        add("drop_database", db, "Drop database", "database", "drop_database", True)
        if mongo:
            add("collections", db, "Collections", "database")
            add(
                "drop_collection",
                db,
                "Drop collection",
                "database collection",
                "drop_database",
                True,
            )
            loc = "database collection"
            add("indexes", db, "Indexes", loc)
            add("add_index", db, "Create index", loc + " column unique", "indexes")
            add("drop_index", db, "Drop index", loc + " index", "indexes", True)
        else:
            loc = "database schema table" if app.engine == "postgres" else "database table"
            add("tables", db, "Tables", "database")
            add("structure", db, "Structure", loc)
        group = "Documents" if mongo else "Records"
        add(
            "rows",
            group,
            "Browse",
            loc + (" filter" if mongo else " column search" if ch else " column search sort"),
            "read",
        )
        add("insert", group, "Insert", loc + " values", "insert")
        add("edit", group, "Edit", loc + " identity values", "edit", True)
        add("delete", group, "Delete", loc + " identity", "delete", True)
        users = "Users"
        prefix = "database " if mongo else ""
        add("users", users, "Users", prefix, "accounts")
        add(
            "add_user",
            users,
            "Create user",
            prefix + "user password" + (" role" if mongo else ""),
            "accounts",
        )
        add("password", users, "Rotate password", prefix + "user password", "accounts", True)
        add("drop_user", users, "Remove user", prefix + "user", "accounts", True)
        if mongo:
            add("role", users, "Change role", prefix + "user role", "grants", True)
        else:
            add("grant", users, "Grant privileges", loc + " user privilege", "grants")
            add("revoke", users, "Revoke privileges", loc + " user privilege", "grants", True)
        if ch:
            add("roles", users, "Roles", "", "grants")
            add("add_role", users, "Create role", "role", "grants")
            add("drop_role", users, "Drop role", "role", "grants", True)
            add("assign_role", users, "Assign role", "user role", "grants")
            add("remove_role", users, "Revoke role", "user role", "grants", True)
            add("activity", "Overview", "Query activity")
    if engine == "redis":
        add("keys", "Keys", "Scan keys", "search", "read")
        add("get", "Keys", "View value", "key", "read")
        add("insert", "Keys", "Create key", "key kind values ttl", "insert")
        add("edit", "Keys", "Replace value", "key kind values ttl", "edit", True)
        add("expire", "Keys", "Set expiration", "key ttl", "edit", True)
        add("delete", "Keys", "Delete key", "key", "delete", True)
        if app.engine != "dragonfly":
            if not app.persistent_acl:
                add("migrate", "Users", "Enable persistent ACLs and redeploy", "", "accounts", True)
            else:
                add("users", "Users", "Access rules", "", "accounts")
                add(
                    "add_user",
                    "Users",
                    "Set user access",
                    "user password prefix access",
                    "accounts",
                    True,
                )
                add("drop_user", "Users", "Remove user", "user", "accounts", True)
    if engine == "storage":
        add("buckets", "Buckets", "Buckets", "search")
        add("inspect", "Buckets", "Bucket details", "bucket")
        add("create_bucket", "Buckets", "Create bucket", "bucket", "add_bucket")
        add("delete_bucket", "Buckets", "Delete empty bucket", "bucket", "delete_bucket", True)
        add("backup", "Buckets", "Use for BumbleCD backups", "bucket", "accounts")
        add("objects", "Object browser", "Browse", "bucket prefix", "download")
        add("upload", "Object browser", "Upload", "bucket prefix file", "upload")
        for op in ("start", "part", "finish", "cancel"):
            add(op, "", "", permission="upload")
        add("download", "Object browser", "Download", "bucket key", "download")
        add("copy", "Object browser", "Copy", "bucket key destination", "upload", True)
        add("move", "Object browser", "Move", "bucket key destination", "delete_object", True)
        add("delete_object", "Object browser", "Delete object", "bucket key", "delete_object", True)
        add("text", "File editor", "Open file", "bucket key", "download")
        add("save", "File editor", "Save text", "bucket key text", "upload", True)
        add("keys", "Access keys", "Access keys", "", "accounts")
        add("create_key", "Access keys", "Create key", "bucket access", "accounts")
        add("rotate", "Access keys", "Rotate key", "bucket access_key access", "accounts", True)
        add("disable", "Access keys", "Disable key", "access_key", "accounts", True)
        add("revoke", "Access keys", "Revoke key", "access_key", "accounts", True)
        add(
            "permissions",
            "Permissions",
            "Set bucket access",
            "bucket access_key access",
            "grants",
            True,
        )
    extra = {
        "migrate": ["services.add_deployment"],
        "backup": ["integrations.add", "backups.change_schedule"],
        "copy": ["resources.download"],
        "move": ["resources.download", "resources.upload"],
        "create_key": ["resources.grants"],
        "rotate": ["resources.grants"],
    }
    return {
        key: value
        for key, value in catalog.items()
        if has_permission(user, "resources." + value.permission)
        and all(has_permission(user, p) for p in extra.get(key, ()))
    }
