"""Connect hosted Git accounts and serve repository picker data."""

import secrets
import time
from urllib.parse import urlsplit

from django import forms
from django.contrib import messages
from django.core import signing
from django.core.exceptions import PermissionDenied
from django.http import Http404, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils.crypto import constant_time_compare
from django.views.decorators.cache import never_cache
from django.views.decorators.debug import sensitive_post_parameters
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from apps.core import audit
from apps.core.fields import PREFIX
from apps.core.middleware import CSP
from apps.deployments import git_oauth
from apps.deployments.forms import StyledForm
from apps.deployments.models import Environment, GitOAuthClient, SourceConnection
from apps.deployments.views import staff_required

OAUTH_SESSION = "waggle_git_oauth"
CURSOR_SALT = "waggle-git-picker"


def _integrations_url(environment):
    return reverse("deployments:git_integrations", query={"environment": environment} if environment else None)


def _return_to_flow(environment, connection=None):
    if environment and connection:
        return redirect(reverse("deployments:new", args=[environment, "git"], query={"connection": connection}))
    return redirect(_integrations_url(environment))


def _environment(value):
    if value and (len(value) > 18 or not value.isascii() or not value.isdecimal()
                  or not Environment.objects.filter(pk=value).exists()):
        raise Http404
    return value


def _allow_oauth_redirects(response, providers):
    # Chromium applies form-action to redirects following a form POST.
    origins = []
    for provider in providers:
        authorize = urlsplit(git_oauth.PROVIDERS[provider].authorize)
        origins.append(f"{authorize.scheme}://{authorize.netloc}")
    if origins:
        response["Content-Security-Policy"] = CSP.replace(
            "form-action 'self'", " ".join(["form-action 'self'", *origins]),
        )
    return response


@staff_required
@never_cache
@require_GET
def integrations(request):
    connections = SourceConnection.objects.filter(kind=SourceConnection.Kind.GIT).defer(
        "credential", "oauth_refresh_token",
    )
    providers = git_oauth.provider_options()
    response = render(request, "deployments/git_integrations.html", {
        "git_providers": providers,
        "environment": _environment(request.GET.get("environment", "")),
        "accounts": connections.exclude(oauth_provider="").exclude(credential=""),
    })
    return _allow_oauth_redirects(response, [provider["id"] for provider in providers if provider["enabled"]])


class OAuthClientForm(StyledForm, forms.Form):
    client_id = forms.CharField(label="Client ID", max_length=255)
    client_secret = forms.CharField(
        label="Client secret", max_length=4096, strip=False, widget=forms.PasswordInput,
    )

    def clean(self):
        values = super().clean()
        for field, value in values.items():
            if value.startswith(PREFIX) or any(char.isspace() or not char.isprintable() for char in value):
                self.add_error(field, "Enter the value issued by the provider without extra whitespace.")
        return values


@staff_required
@never_cache
@require_http_methods(["GET", "POST"])
@sensitive_post_parameters("client_secret")
def setup(request, provider):
    if not request.user.is_superuser:
        raise PermissionDenied
    config = git_oauth.PROVIDERS.get(provider)
    if config is None:
        raise Http404
    environment = _environment(request.GET.get("environment", ""))
    current_id, _ = git_oauth.client(provider)
    form = OAuthClientForm(request.POST if request.method == "POST" else None,
                           initial={"client_id": current_id})
    if request.method == "POST" and form.is_valid():
        if current_id and current_id != form.cleaned_data["client_id"] and SourceConnection.objects.filter(
            oauth_provider=provider,
        ).exclude(credential="").exists():
            form.add_error("client_id", "Disconnect this provider’s accounts before changing the client ID.")
        else:
            GitOAuthClient.objects.update_or_create(provider=provider, defaults=form.cleaned_data)
            audit.record(request, "connection.oauth_client_saved", detail={"provider": provider})
            return _start(request, provider, environment)
    response = render(request, "deployments/git_client_setup.html", {
        "form": form, "provider": provider, "provider_name": config.name,
        "redirect_uri": _callback_uri(request, provider), "back_url": _integrations_url(environment),
    })
    return _allow_oauth_redirects(response, [provider])


def _callback_uri(request, provider):
    return request.build_absolute_uri(reverse("deployments:git_callback", args=[provider]))


@staff_required
@require_POST
def connect(request, provider):
    if provider not in git_oauth.PROVIDERS:
        raise Http404
    environment = _environment(request.POST.get("environment", ""))
    if not all(git_oauth.client(provider)):
        if request.user.is_superuser:
            query = {"environment": environment} if environment else None
            return redirect(reverse("deployments:git_setup", args=[provider], query=query))
        messages.error(request, "Ask a Waggle owner to set up this provider’s OAuth client.")
        return _return_to_flow(environment)
    return _start(request, provider, environment)


def _start(request, provider, environment):
    redirect_uri = _callback_uri(request, provider)
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    request.session[OAUTH_SESSION] = {
        "state": state, "provider": provider, "verifier": verifier, "redirect_uri": redirect_uri,
        "environment": environment, "user": request.user.pk, "issued_at": time.time(),
        "client_id": git_oauth.client(provider)[0],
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
    if pending.get("client_id") != git_oauth.client(provider)[0]:
        messages.error(request, "The OAuth client changed. Connect the Git account again.")
        return _return_to_flow(environment)
    try:
        tokens = git_oauth.exchange(provider, code, pending["redirect_uri"], pending["verifier"])
        account, username = git_oauth.account(provider, tokens["credential"])
    except git_oauth.GitProviderError as exc:
        messages.error(request, str(exc))
        return _return_to_flow(environment)
    config = git_oauth.PROVIDERS[provider]
    item, created = SourceConnection.objects.update_or_create(
        oauth_provider=provider, oauth_account=account,
        defaults={
            "kind": SourceConnection.Kind.GIT, "name": f"{config.name} · {username}"[:100],
            "host": config.host, "username": username,
            "oauth_refresh_lease": None, "oauth_redirect_uri": pending["redirect_uri"], **tokens,
        },
    )
    audit.record(request, "connection.oauth_connect", target=item, detail={"provider": provider})
    if created:
        messages.success(request, f"Connected {username} on {config.name}.")
    else:
        messages.success(request, f"Refreshed the connection for {username} on {config.name}.")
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
    return redirect("deployments:git_integrations")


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
