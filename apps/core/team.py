import secrets

from django import forms
from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.core.exceptions import PermissionDenied
from django.shortcuts import get_object_or_404, redirect
from django.views.decorators.http import require_http_methods, require_POST

from apps.core.access import (
    effective_permissions,
    ensure_owner_access,
    is_owner,
    member_access,
    permission_catalog,
    role_permissions,
)
from apps.core.management_panels import form_schema, panel_response
from apps.core.models import TeamMemberAccess, TeamRole
from apps.deployments.forms import StyledForm

from . import audit

User = get_user_model()


class TeamMemberForm(StyledForm, forms.ModelForm):
    role = forms.ModelChoiceField(
        queryset=TeamRole.objects.none(), required=False, empty_label="No role assigned",
        help_text="A member can have additional permission overrides after they are created.",
    )

    class Meta:
        model = User
        fields = ("username", "email", "is_staff", "role")
        labels = {"is_staff": "Operator access", "role": "Role"}
        help_texts = {"is_staff": "Operators can manage deployments and servers. Viewers can inspect status."}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["role"].queryset = TeamRole.objects.order_by("name")


def _role(role):
    return {
        "id": role.pk,
        "name": role.name,
        "slug": role.slug,
        "description": role.description,
        "permissions": role_permissions(role),
        "system": role.is_system,
        "members": role.members.count(),
    }


def team_access_payload():
    roles = list(TeamRole.objects.order_by("name", "id"))
    members = []
    for member in User.objects.select_related("bumblecd_access__role").order_by("username"):
        access = member_access(member)
        role = access.role if access else None
        members.append({
            "id": member.pk,
            "username": member.username,
            "email": member.email,
            "active": member.is_active,
            "staff": member.is_staff,
            "owner": is_owner(member),
            "role_id": role.pk if role else None,
            "role_name": role.name if role else "Unassigned",
            "overrides": access.overrides if access else {},
            "effective": effective_permissions(member),
        })
    return {"permissions": permission_catalog(), "roles": [_role(item) for item in roles], "members": members}


def _rows():
    rows = []
    for member in User.objects.select_related("bumblecd_access__role").order_by("username"):
        access = member_access(member)
        role_name = access.role.name if access and access.role else "Unassigned"
        detail = role_name + (" · disabled" if not member.is_active else "")
        actions = [] if is_owner(member) else [
            {"label": label, "fields": {"action": action}, "endpoint": f"team/{member.pk}/"}
            for label, action in (
                ("Make viewer", "viewer") if member.is_staff else ("Make operator", "operator"),
                ("Disable", "disable") if member.is_active else ("Enable", "enable"),
            )
        ]
        rows.append({"title": member.username, "detail": detail, "actions": actions})
    return rows


@login_required
@require_http_methods(["GET", "POST"])
def team(request):
    if not is_owner(request.user):
        raise PermissionDenied
    ensure_owner_access(request.user)
    form = TeamMemberForm(request.POST if request.method == "POST" else None)
    password = ""
    if request.method == "POST" and form.is_valid():
        member = form.save(commit=False)
        role = form.cleaned_data.get("role")
        member.is_staff = bool(role) or member.is_staff
        password = secrets.token_urlsafe(24)
        member.set_password(password)
        member.save()
        TeamMemberAccess.objects.update_or_create(user=member, defaults={"role": role, "overrides": {}})
        audit.record(request, "team.create", target=member,
                     detail={"role": role.name if role else "", "is_staff": member.is_staff, "is_active": member.is_active})
        form = TeamMemberForm()
    return panel_response(
        "Team access",
        sections=[form_schema(form, submit="Create team member")],
        rows=_rows(),
        extra={
            "secret": password, "team": team_access_payload(),
            "note": "Password shown once. Store it securely." if password else None,
        },
        invalid=form.is_bound and bool(form.errors),
    )


@login_required
@require_POST
def update_team(request, pk):
    if not is_owner(request.user):
        raise PermissionDenied
    member = get_object_or_404(User, pk=pk)
    if is_owner(member) and member.pk != request.user.pk:
        raise PermissionDenied
    action = request.POST.get("action")
    if action in {"operator", "viewer"}:
        member.is_staff = action == "operator"
        member.save(update_fields=["is_staff"])
    elif action in {"enable", "disable"}:
        member.is_active = action == "enable"
        member.save(update_fields=["is_active"])
    elif request.POST.get("role"):
        role = get_object_or_404(TeamRole, pk=request.POST["role"])
        access, _ = TeamMemberAccess.objects.get_or_create(user=member)
        access.role = role
        access.save(update_fields=["role", "updated_at"])
    else:
        return redirect("core:team")
    audit.record(request, f"team.{action or 'role'}", target=member,
                 detail={"is_staff": member.is_staff, "is_active": member.is_active})
    return redirect("core:team")
