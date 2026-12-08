"""OAuth and repository discovery for hosted Git providers."""

import base64
import hashlib
import re
from dataclasses import dataclass
from datetime import timedelta
from urllib.parse import quote, urlencode, urlsplit

import requests
from django.conf import settings
from django.db.models import Q
from django.utils import timezone

from apps.core.fields import PREFIX
from apps.deployments.models import GitOAuthClient, SourceConnection
from apps.deployments.sources import repository_host

SHA = re.compile(r"[0-9a-fA-F]{40}")
PATH_PART = re.compile(r"[A-Za-z0-9_.-]+")


class GitProviderError(RuntimeError):
    pass


@dataclass(frozen=True)
class Provider:
    name: str
    host: str
    authorize: str
    token: str
    api: str
    scope: str
    git_user: str


PROVIDERS = {
    "github": Provider("GitHub", "github.com", "https://github.com/login/oauth/authorize",
                       "https://github.com/login/oauth/access_token",
                       "https://api.github.com", "repo", "x-access-token"),
    "gitlab": Provider("GitLab", "gitlab.com", "https://gitlab.com/oauth/authorize",
                       "https://gitlab.com/oauth/token", "https://gitlab.com/api/v4",
                       "read_api read_repository", "oauth2"),
    "bitbucket": Provider("Bitbucket", "bitbucket.org", "https://bitbucket.org/site/oauth2/authorize",
                          "https://bitbucket.org/site/oauth2/access_token",
                          "https://api.bitbucket.org/2.0", "", "x-token-auth"),
}


def client(provider):
    entry = GitOAuthClient.objects.filter(provider=provider).first()
    if entry:
        return entry.client_id, entry.client_secret
    # Older installs can keep using their original client until an owner saves one here.
    return settings.GIT_OAUTH_CLIENTS.get(provider, ("", ""))


def provider_options():
    configured = set(GitOAuthClient.objects.values_list("provider", flat=True))
    return [
        {"id": key, "name": provider.name,
         "enabled": key in configured or all(settings.GIT_OAUTH_CLIENTS.get(key, ("", "")))}
        for key, provider in PROVIDERS.items()
    ]


def authorization_url(provider, redirect_uri, state, verifier):
    config = PROVIDERS[provider]
    query = {"client_id": client(provider)[0], "response_type": "code",
             "redirect_uri": redirect_uri, "state": state}
    if config.scope:
        query["scope"] = config.scope
    if provider == "github":
        query["prompt"] = "select_account"
    if provider != "bitbucket":
        digest = hashlib.sha256(verifier.encode()).digest()
        query.update(code_challenge=base64.urlsafe_b64encode(digest).decode().rstrip("="),
                     code_challenge_method="S256")
    return f"{config.authorize}?{urlencode(query)}"


def _request(method, url, **kwargs):
    return requests.request(method, url, timeout=(3, 6), allow_redirects=False, **kwargs)


def _data(response):
    if response.status_code in {401, 403}:
        raise GitProviderError("Git provider access was denied. Reconnect the account or check its permissions.")
    if not 200 <= response.status_code < 300:
        raise GitProviderError("The Git provider could not complete the request.")
    return response.json()


def _token(provider, data):
    config = PROVIDERS[provider]
    key, secret = client(provider)
    if not key or not secret:
        raise GitProviderError(f"{config.name} OAuth is not configured.")
    auth = (key, secret) if provider == "bitbucket" else None
    if auth is None:
        data = {**data, "client_id": key, "client_secret": secret}
    try:
        response = _request("POST", config.token, data=data, auth=auth,
                            headers={"Accept": "application/json"})
        payload = _data(response)
        access, refresh = payload["access_token"], payload.get("refresh_token", "")
        for token in (access, refresh):
            if (not isinstance(token, str) or len(token) > 4096 or token.startswith(PREFIX)
                    or any(c.isspace() or not c.isprintable() for c in token)):
                raise ValueError
        if not access:
            raise ValueError
        expires = payload.get("expires_in")
        expires_at = timezone.now() + timedelta(seconds=int(expires)) if expires is not None else None
        return {"credential": access, "oauth_refresh_token": refresh, "oauth_expires_at": expires_at}
    except (requests.RequestException, ValueError, TypeError, KeyError, OverflowError):
        raise GitProviderError("The Git provider did not return a usable access token.") from None


def exchange(provider, code, redirect_uri, verifier):
    data = {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri}
    if provider != "bitbucket":
        data["code_verifier"] = verifier
    return _token(provider, data)


def access_token(connection):
    if not connection.oauth_provider:
        return connection.credential
    # Reload because another process may have refreshed or disconnected the account.
    current = SourceConnection.objects.get(pk=connection.pk)
    if not current.credential:
        raise GitProviderError("Reconnect this Git account to continue.")
    now = timezone.now()
    cutoff = now + timedelta(seconds=30)
    if current.oauth_expires_at is None or current.oauth_expires_at > cutoff:
        return current.credential
    if not current.oauth_refresh_token:
        raise GitProviderError("This Git account has expired. Reconnect it to continue.")
    lease = now + timedelta(seconds=30)
    owned = SourceConnection.objects.filter(pk=current.pk, oauth_expires_at__lte=cutoff).filter(
        Q(oauth_refresh_lease__isnull=True) | Q(oauth_refresh_lease__lt=now)
    )
    if not owned.update(oauth_refresh_lease=lease):
        current.refresh_from_db()
        if current.credential and (current.oauth_expires_at is None or current.oauth_expires_at > cutoff):
            return current.credential
        raise GitProviderError("This Git account is being refreshed. Try again in a moment.")
    locked = SourceConnection.objects.filter(pk=current.pk, oauth_refresh_lease=lease)
    try:
        data = {
            "grant_type": "refresh_token", "refresh_token": current.oauth_refresh_token,
        }
        if current.oauth_provider == "gitlab":
            data["redirect_uri"] = current.oauth_redirect_uri
        changed = _token(current.oauth_provider, data)
        changed["oauth_refresh_token"] = changed["oauth_refresh_token"] or current.oauth_refresh_token
        if not locked.update(**changed, oauth_refresh_lease=None):
            raise GitProviderError("This Git connection changed. Try again.")
        return changed["credential"]
    finally:
        locked.update(oauth_refresh_lease=None)


def _api(provider, token, path):
    base = PROVIDERS[provider].api
    url = base + path if path.startswith("/") else path
    target, origin = urlsplit(url), urlsplit(base)
    if (target.scheme, target.netloc) != (origin.scheme, origin.netloc) or not target.path.startswith(
        origin.path.rstrip("/") + "/"
    ):
        raise GitProviderError("The Git provider returned an invalid pagination link.")
    try:
        response = _request("GET", url, headers={"Authorization": f"Bearer {token}",
                                                 "Accept": "application/json"})
        return _data(response), response.links.get("next", {}).get("url", "")
    except (requests.RequestException, ValueError):
        raise GitProviderError("The Git provider is unavailable. Try again in a moment.") from None


def account(provider, token):
    details, _ = _api(provider, token, "/user")
    try:
        identity = details["uuid" if provider == "bitbucket" else "id"]
        label = details[{"github": "login", "gitlab": "username", "bitbucket": "display_name"}[provider]]
        if (not isinstance(identity, (str, int)) or not identity or len(str(identity)) > 128
                or not isinstance(label, str) or not label.strip()):
            raise ValueError
        return str(identity), label.strip()[:100]
    except (KeyError, TypeError, ValueError):
        raise GitProviderError("The Git provider did not return a valid account.") from None


def repository_path(connection, url):
    try:
        path = urlsplit(url).path.strip("/")[:-4]
        parts = path.split("/")
        if (repository_host(url) == connection.host and len(parts) >= 2
                and (connection.oauth_provider == "gitlab" or len(parts) == 2)
                and all(PATH_PART.fullmatch(part) and part not in {".", ".."} for part in parts)):
            return path
    except ValueError:
        pass
    raise GitProviderError("Choose a repository from the connected Git provider.")


def _repository_api(provider, path):
    if provider == "gitlab":
        return f"/projects/{quote(path, safe='')}/repository/branches"
    if provider == "github":
        return f"/repos/{quote(path)}/branches"
    return f"/repositories/{quote(path)}/refs/branches"


def _bitbucket_repositories(token, cursor):
    workspaces = cursor.get("workspaces", []) if cursor else []
    workspace_next = cursor.get("workspace_next", "") if cursor else "/user/workspaces?pagelen=25"
    repository_next = cursor.get("repository_next", "") if cursor else ""
    if not workspaces and workspace_next:
        page, _ = _api("bitbucket", token, workspace_next)
        workspaces = [
            slug for item in page["values"]
            if isinstance(slug := item["workspace"].get("slug"), str) and PATH_PART.fullmatch(slug)
            and slug not in {".", ".."}
        ]
        workspace_next = page.get("next", "")
    items = []
    if workspaces:
        route = repository_next or f"/repositories/{quote(workspaces[0])}?pagelen=50"
        page, _ = _api("bitbucket", token, route)
        items = page["values"]
        repository_next = page.get("next", "")
        if not repository_next:
            workspaces = workspaces[1:]
    return items, (
        {"workspaces": workspaces, "workspace_next": workspace_next, "repository_next": repository_next}
        if workspaces or workspace_next else ""
    )


def repositories(connection, cursor=""):
    provider = connection.oauth_provider
    token = access_token(connection)
    try:
        if provider == "bitbucket":
            payload, more = _bitbucket_repositories(token, cursor)
        else:
            path = {
                "github": "/user/repos?affiliation=owner,collaborator,organization_member&sort=full_name&per_page=50",
                "gitlab": "/projects?min_access_level=20&simple=true&order_by=path&sort=asc&per_page=50",
            }[provider]
            payload, more = _api(provider, token, cursor or path)
        result = []
        path_key = "path_with_namespace" if provider == "gitlab" else "full_name"
        for item in payload:
            name = item[path_key]
            if item.get("archived") or item.get("empty_repo"):
                continue
            url = f"https://{connection.host}/{name}.git"
            try:
                repository_path(connection, url)
            except GitProviderError:
                continue
            default = (item.get("mainbranch") or {}).get("name") if provider == "bitbucket" else item.get("default_branch")
            repository = {"name": name, "url": url, "default_branch": default or ""}
            if provider == "github":
                repository["private"] = item.get("private") is True
            result.append(repository)
        return result, more
    except (AttributeError, KeyError, TypeError):
        raise GitProviderError("The Git provider returned an invalid repository list.") from None


def branches(connection, repository, cursor=""):
    provider = connection.oauth_provider
    path = _repository_api(provider, repository_path(connection, repository))
    page_size = "pagelen" if provider == "bitbucket" else "per_page"
    payload, more = _api(provider, access_token(connection), cursor or f"{path}?{page_size}=50")
    try:
        if provider == "bitbucket":
            more = payload.get("next", "")
            payload = payload["values"]
        return [item["name"] for item in payload], more
    except (AttributeError, KeyError, TypeError):
        raise GitProviderError("The Git provider returned an invalid branch list.") from None


def resolve_branch(connection, repository, branch):
    if not connection or connection.oauth_provider not in PROVIDERS:
        raise GitProviderError("Choose a connected Git account to deploy this branch.")
    if not branch or branch in {".", ".."} or any(ord(char) < 32 for char in branch):
        raise GitProviderError("Choose a branch to deploy.")
    provider = connection.oauth_provider
    path = _repository_api(provider, repository_path(connection, repository))
    details, _ = _api(provider, access_token(connection), f"{path}/{quote(branch, safe='')}")
    field, key = {"github": ("commit", "sha"), "gitlab": ("commit", "id"),
                  "bitbucket": ("target", "hash")}[provider]
    try:
        revision = details[field][key]
        if details["name"] == branch and SHA.fullmatch(revision):
            return revision.lower()
    except (KeyError, TypeError):
        pass
    raise GitProviderError("The Git provider did not return a valid commit for this branch.")
