"""Owner-only role and per-member access management endpoints."""

from django.contrib.auth import get_user_model
from django.db import IntegrityError
from django.shortcuts import get_object_or_404
from django.utils.text import slugify
from rest_framework import serializers
from rest_framework.permissions import BasePermission
from rest_framework.response import Response

from apps.deployments.ui_api import SessionView

from . import audit
from .access import is_owner, permission_catalog, role_permissions
from .models import TEAM_PERMISSION_CODES, TeamMemberAccess, TeamRole

User = get_user_model()


class IsBumbleCDOwner(BasePermission):
    def has_permission(self, request, view):
        return is_owner(request.user)


class OwnerView(SessionView):
    permission_classes = [IsBumbleCDOwner]


def role_data(role):
    return {
        "id": role.pk,
        "name": role.name,
        "slug": role.slug,
        "description": role.description,
        "permissions": role_permissions(role),
        "system": role.is_system,
        "members": role.members.count(),
    }


class RoleInput(serializers.Serializer):
    name = serializers.CharField(max_length=80, trim_whitespace=True)
    description = serializers.CharField(max_length=240, allow_blank=True, required=False)
    permissions = serializers.ListField(child=serializers.CharField(max_length=80), required=False)

    def validate_name(self, value):
        if not slugify(value):
            raise serializers.ValidationError("Use letters or numbers in the role name.")
        return value

    def validate_permissions(self, values):
        allowed = set(TEAM_PERMISSION_CODES)
        unknown = sorted(set(values) - allowed)
        if unknown:
            raise serializers.ValidationError("Unknown permission: " + ", ".join(unknown))
        return sorted(set(values))


class Roles(OwnerView):
    def get(self, request):
        return Response({"permissions": permission_catalog(), "roles": [role_data(role) for role in TeamRole.objects.all()]})

    def post(self, request):
        serializer = RoleInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        try:
            role = TeamRole.objects.create(
                name=values["name"], slug=slugify(values["name"]),
                description=values.get("description", ""), permissions=values.get("permissions", []),
            )
        except IntegrityError:
            return Response({"error": "A role with this name already exists."}, status=409)
        audit.record(request, "team.role.create", target=role, detail={"permissions": role.permissions})
        return Response(role_data(role), status=201)


class RoleDetail(OwnerView):
    def patch(self, request, pk):
        role = get_object_or_404(TeamRole, pk=pk)
        if role.is_system:
            return Response({"error": "The Owner role is managed by BumbleCD."}, status=400)
        serializer = RoleInput(data={
            "name": request.data.get("name", role.name),
            "description": request.data.get("description", role.description),
            "permissions": request.data.get("permissions", role.permissions),
        })
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        role.name = values["name"]
        role.slug = slugify(values["name"])
        role.description = values.get("description", "")
        role.permissions = values.get("permissions", [])
        try:
            role.save(update_fields=["name", "slug", "description", "permissions", "updated_at"])
        except IntegrityError:
            return Response({"error": "A role with this name already exists."}, status=409)
        audit.record(request, "team.role.update", target=role, detail={"permissions": role.permissions})
        return Response(role_data(role))

    def delete(self, request, pk):
        role = get_object_or_404(TeamRole, pk=pk)
        if role.is_system:
            return Response({"error": "The Owner role cannot be deleted."}, status=400)
        if role.members.exists():
            return Response({"error": "Unassign this role from its members before deleting it."}, status=409)
        audit.record(request, "team.role.delete", target=role)
        role.delete()
        return Response(status=204)


class MemberAccessInput(serializers.Serializer):
    role = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    overrides = serializers.DictField(required=False)

    def validate_overrides(self, values):
        allowed = set(TEAM_PERMISSION_CODES)
        unknown = sorted(set(values) - allowed)
        if unknown:
            raise serializers.ValidationError("Unknown permission: " + ", ".join(unknown))
        cleaned = {}
        for code, value in values.items():
            if value is not None and not isinstance(value, bool):
                raise serializers.ValidationError("Permission overrides must be true, false, or null.")
            if value is not None:
                cleaned[code] = value
        return cleaned


class MemberAccess(OwnerView):
    def patch(self, request, pk):
        member = get_object_or_404(User, pk=pk)
        if is_owner(member) and member != request.user:
            return Response({"error": "Owner access can only be changed by that owner."}, status=400)
        serializer = MemberAccessInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        access, _ = TeamMemberAccess.objects.get_or_create(user=member)
        if "role" in values:
            role = get_object_or_404(TeamRole, pk=values["role"]) if values["role"] else None
            if is_owner(member) and (role is None or not role.is_system):
                return Response({"error": "An Owner must keep the Owner role."}, status=400)
            access.role = role
            member.is_staff = bool(role) or member.is_staff
            member.save(update_fields=["is_staff"])
        if "overrides" in values:
            access.overrides = values["overrides"]
        access.save(update_fields=["role", "overrides", "updated_at"])
        audit.record(request, "team.member.access", target=member,
                     detail={"role_id": access.role_id, "override_count": len(access.overrides or {})})
        return Response({"id": member.pk, "role_id": access.role_id, "overrides": access.overrides})


urlpatterns = []
