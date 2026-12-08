"""Create a per-build Docker configuration for a saved registry credential."""

import base64
import json
import os
import shutil
from pathlib import Path


def build_environment(directory, registry, environment=None):
    env = dict(os.environ if environment is None else environment)
    original = Path(env.get("DOCKER_CONFIG") or Path.home() / ".docker").resolve()
    directory.mkdir(mode=0o700)
    try:
        config = json.loads((original / "config.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        config = {}

    # Keep the selected Docker context and Buildx instance. Override only the destination's auth.
    if (original / "contexts").is_dir():
        shutil.copytree(original / "contexts", directory / "contexts")
    if (original / "cli-plugins").is_dir():
        config.setdefault("cliPluginsExtraDirs", []).insert(0, str(original / "cli-plugins"))
    server = "https://index.docker.io/v1/" if registry.host == "docker.io" else registry.host
    encoded = (
        base64.b64encode(f"{registry.username}:{registry.credential}".encode()).decode()
        if registry.credential else ""
    )
    config.setdefault("auths", {})[server] = {"auth": encoded}
    config.setdefault("credHelpers", {})[server] = ""
    descriptor = os.open(directory / "config.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(config, handle)
    if env.get("DOCKER_AUTH_CONFIG"):
        auth_environment = json.loads(env["DOCKER_AUTH_CONFIG"])
        auth_environment.setdefault("auths", {})[server] = {"auth": encoded}
        env["DOCKER_AUTH_CONFIG"] = json.dumps(auth_environment)
    env.setdefault("BUILDX_CONFIG", str(original / "buildx"))
    env["DOCKER_CONFIG"] = str(directory)
    return env
