"""Connect hosted Git accounts and serve repository picker data."""

import secrets
import time

from django.contrib import messages
from django.core import signing
from django.http import Http404, JsonResponse
from django.shortcuts import get_object_or_404, redirect
from django.urls import reverse
from django.utils.crypto import constant_time_compare
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from apps.core import audit
from apps.deployments import git_oauth
from apps.deployments.models import Environment, SourceConnection
from apps.deployments.views import staff_required

OAUTH_SESSION = "waggle_git_oauth"
CURSOR_SALT = "waggle-git-picker"


def _return_to_flow(environment, connection=None):
    if not environment:
        return redirect("deployments:connections")
    url = reverse("deployments:new", kwargs={"env_id": environment, "kind": "git"})
    return redirect(f"{url}?connection={connection}" if connection else url)


@staff_required
@require_POST
def connect(request, provider):
    if provider not in git_oauth.PROVIDERS:
        raise Http404
    environment = request.POST.get("environment", "")
    if environment and (len(environment) > 18 or not environment.isascii() or not environment.isdecimal()
                        or not Environment.objects.filter(pk=environment).exists()):
        raise Http404
    if not all(git_oauth.client(provider)):
        messages.error(request, "OAuth has not been configured for this Git provider.")
        return _return_to_flow(environment)
    redirect_uri = request.build_absolute_uri(reverse("deployments:git_callback", args=[provider]))
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    request.session[OAUTH_SESSION] = {
        "state": state, "provider": provider, "verifier": verifier, "redirect_uri": redirect_uri,
        "environment": environment, "user": request.user.pk, "issued_at": time.time(),
    }
    return redirect(git_oauth.authorization_url(provider, redirect_uri, state, verifier))


@staff_required
@never_cache
@require_GET
def callback(request, provider):
    pending = request.session.get(OAUTH_SESSION)
    if (not pending or provider != pending["provider"] or request.user.pk != pending["user"]
            or not constant_time_compare(request.GET.get("state", ""), pending["state"])):
        messages.error(request, "This Git authorization is invalid. Start the connection again.")
        return _return_to_flow(None)
    request.session.pop(OAUTH_SESSION)
    environment = pending["environment"]
    code = request.GET.get("code", "")
    if not code or len(code) > 4096 or time.time() - pending["issued_at"] > 600:
        messages.error(request, "Git authorization was cancelled or expired. Connect the account again.")
        return _return_to_flow(environment)
    try:
        tokens = git_oauth.exchange(provider, code, pending["redirect_uri"], pending["verifier"])
        account, username = git_oauth.account(provider, tokens["credential"])
    except git_oauth.GitProviderError as exc:
        messages.error(request, str(exc))
        return _return_to_flow(environment)
    config = git_oauth.PROVIDERS[provider]
    item, _ = SourceConnection.objects.update_or_create(
        oauth_provider=provider, oauth_account=account,
        defaults={
            "kind": SourceConnection.Kind.GIT, "name": f"{config.name} · {username}"[:100],
            "host": config.host, "username": username,
            "oauth_refresh_lease": None, "oauth_redirect_uri": pending["redirect_uri"], **tokens,
        },
    )
    audit.record(request, "connection.oauth_connect", target=item, detail={"provider": provider})
    messages.success(request, f"Connected {username} on {config.name}.")
    return _return_to_flow(environment, item.pk)


@staff_required
@require_POST
def disconnect(request, pk):
    item = get_object_or_404(SourceConnection, pk=pk, kind=SourceConnection.Kind.GIT)
    if not item.oauth_provider:
        raise Http404
    SourceConnection.objects.filter(pk=pk).update(
        credential="", oauth_refresh_token="", oauth_expires_at=None, oauth_refresh_lease=None,
    )
    audit.record(request, "connection.oauth_disconnect", target=item)
    messages.success(request, "Git account disconnected from Waggle.")
    return redirect("deployments:connections")


@staff_required
@never_cache
@require_GET
def picker(request, pk, resource):
    connection = get_object_or_404(
        SourceConnection, pk=pk, kind=SourceConnection.Kind.GIT,
        oauth_provider__in=git_oauth.PROVIDERS,
    )
    repository = request.GET.get("repository", "") if resource == "branches" else ""
    if resource not in {"repositories", "branches"} or len(repository) > 300:
        raise Http404
    scope = [pk, resource, repository]
    cursor = ""
    if signed := request.GET.get("cursor", ""):
        try:
            stored, cursor = signing.loads(signed, salt=CURSOR_SALT, max_age=900)
            if stored != scope:
                raise signing.BadSignature
        except signing.BadSignature:
            return JsonResponse({"error": "This page expired. Reload the repository picker."}, status=400)
    try:
        if resource == "repositories":
            items, more = git_oauth.repositories(connection, cursor)
        else:
            items, more = git_oauth.branches(connection, repository, cursor)
    except git_oauth.GitProviderError as exc:
        return JsonResponse({"error": str(exc)}, status=502)
    return JsonResponse({"items": items, "next": signing.dumps([scope, more], salt=CURSOR_SALT) if more else ""})
