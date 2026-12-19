"""One-time browser onboarding for creating the initial administrator."""

from __future__ import annotations

from django import forms
from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth import login as auth_login
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.db import IntegrityError, connection, transaction
from django.http import Http404, HttpResponseForbidden
from django.shortcuts import redirect, render
from django.utils.crypto import constant_time_compare
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_http_methods

from . import audit
from .access import ensure_owner_access
from .react_dashboard import auth_context

User = get_user_model()


class InitialAdminForm(forms.Form):
    username = forms.CharField(max_length=150, initial="admin")
    email = forms.EmailField(required=False)
    password = forms.CharField(widget=forms.PasswordInput, min_length=8)
    password_confirm = forms.CharField(widget=forms.PasswordInput, label="Confirm password")

    def clean_username(self):
        username = self.cleaned_data["username"].strip()
        if not username:
            raise ValidationError("Enter a username.")
        return username

    def clean(self):
        cleaned = super().clean()
        password = cleaned.get("password")
        confirm = cleaned.get("password_confirm")
        if password and confirm and password != confirm:
            self.add_error("password_confirm", "Passwords do not match.")
        if password:
            validate_password(password)
        return cleaned


def setup_available() -> bool:
    return bool(settings.WEB_SETUP) and not User.objects.exists()


@never_cache
@require_http_methods(["GET", "POST"])
def initial_setup(request):
    """Create the very first superuser when BUMBLECD_WEB_SETUP=1 and no users exist."""
    if User.objects.exists():
        return redirect("login")
    if not settings.WEB_SETUP:
        raise Http404

    expected_token = settings.SETUP_TOKEN or ""
    supplied_token = (
        request.POST.get("token", "") if request.method == "POST" else request.GET.get("token", "")
    )
    if expected_token and (request.method == "POST" or supplied_token) and not constant_time_compare(
        supplied_token, expected_token,
    ):
        return HttpResponseForbidden("A valid setup token is required.")

    form = InitialAdminForm(request.POST if request.method == "POST" else None)
    if request.method == "POST" and form.is_valid():
        try:
            with transaction.atomic():
                if connection.vendor == "postgresql":
                    # Serialize first-admin creation even when usernames differ.
                    with connection.cursor() as cursor:
                        cursor.execute("LOCK TABLE auth_user IN SHARE ROW EXCLUSIVE MODE")
                if User.objects.exists():
                    return redirect("login")
                user = User.objects.create_superuser(
                    username=form.cleaned_data["username"],
                    email=form.cleaned_data["email"],
                    password=form.cleaned_data["password"],
                )
                ensure_owner_access(user)
        except IntegrityError:
            return redirect("login")

        auth_login(request, user)
        audit.record(
            request,
            "setup.create_admin",
            target=user,
            detail={"username": user.username},
        )
        return redirect("core:dashboard")

    return render(request, "react/dashboard.html", auth_context(request, "setup", setup={
        "tokenRequired": bool(expected_token),
        "username": form["username"].value() or "",
        "email": form["email"].value() or "",
        "errors": {name: list(errors) for name, errors in form.errors.items()},
    }))
