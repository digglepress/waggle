"""Fetch an authenticated context before running the project's Dockerfile."""

import base64
import os
import shutil
import subprocess

from apps.deployments.git_oauth import PROVIDERS, SHA, GitProviderError, access_token
from apps.deployments.sources import repository_host


def checkout(destination, repository, revision, connections, *, timeout):
    # Keep provider credentials out of the build session and the checkout.
    repository_host(repository)
    if not SHA.fullmatch(revision):
        raise GitProviderError("A Git checkout requires a pinned commit.")
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_TERMINAL_PROMPT="0", GIT_ALLOW_PROTOCOL="https",
               GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
    config = [("http.followRedirects", "false")]
    for connection in connections:
        token = access_token(connection)
        if token:
            provider = PROVIDERS.get(connection.oauth_provider)
            username = provider.git_user if provider else "x-access-token"
            credentials = base64.b64encode(f"{username}:{token}".encode()).decode()
            config.append((f"http.https://{connection.host}/.extraHeader", f"Authorization: Basic {credentials}"))
    env["GIT_CONFIG_COUNT"] = str(len(config))
    for index, (key, value) in enumerate(config):
        env[f"GIT_CONFIG_KEY_{index}"] = key
        env[f"GIT_CONFIG_VALUE_{index}"] = value

    destination.mkdir()
    commands = (
        ("init", "--template="),
        ("remote", "add", "origin", repository),
        ("fetch", "--quiet", "--no-tags", "--depth=1", "origin", revision),
        ("checkout", "--quiet", "--detach", revision),
        ("submodule", "update", "--init", "--recursive", "--depth=1"),
    )
    try:
        for command in commands:
            subprocess.run(
                ["git", *command], cwd=destination, env=env, check=True, timeout=timeout,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
    except (OSError, subprocess.SubprocessError):
        raise GitProviderError(
            "Could not fetch the pinned Git commit or its submodules. Check access to the repository."
        ) from None
    # Git metadata is outside the source context used by remote BuildKit builds.
    shutil.rmtree(destination / ".git")
