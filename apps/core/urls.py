from __future__ import annotations

from django.urls import path

from apps.deployments.domains import allow_certificate

from . import team, upgrades, views

app_name = "core"

urlpatterns = [
    path("", views.DashboardView.as_view(), name="dashboard"),
    path("cluster/", views.ClusterView.as_view(), name="cluster"),
    path("healthz", views.health, name="health"),
    path("readyz", views.ready, name="ready"),
    path("_waggle/edge/certificate", allow_certificate, name="allow_certificate"),
    path("metrics", views.metrics, name="metrics"),
    path("audit/", views.audit_log, name="audit"),
    path("team/", team.team, name="team"),
    path("upgrade/", upgrades.upgrade, name="upgrade"),
    path("team/<int:pk>/", team.update_team, name="team_member"),
]
