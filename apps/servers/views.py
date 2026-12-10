from __future__ import annotations

import json
import time

from django.conf import settings
from django.contrib import messages
from django.contrib.auth.decorators import user_passes_test
from django.contrib.auth.mixins import LoginRequiredMixin, UserPassesTestMixin
from django.core.exceptions import PermissionDenied
from django.http import StreamingHttpResponse
from django.shortcuts import get_object_or_404, redirect
from django.urls import reverse
from django.views.decorators.http import require_POST
from django.views.generic import CreateView, DetailView, ListView

from apps.core import audit, upgrades
from apps.core.locks import LockBusy, operation_lock
from apps.core.logs import read_new_lines
from apps.core.management_panels import form_schema, panel_response
from apps.core.orchestration import cluster_status
from orchestrator.errors import OrchestratorError

from .constants import STEP_IDS, STEP_TITLES
from .forms import NodeMemoryForm, ServerForm, SSHKeyForm
from .models import Server, SSHKey
from .services import (
    apply_docker_memory_limit,
    bootstrap_log_path,
    refresh_server,
    remove_server,
    set_availability,
)
from .tasks import bootstrap_server


class ServerListView(LoginRequiredMixin, ListView):
    model = Server
    template_name = "servers/list.html"
    context_object_name = "servers"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context["cluster"] = cluster_status()
        return context


staff_required = user_passes_test(lambda user: user.is_active and user.is_staff)


class StaffOnlyMixin(LoginRequiredMixin, UserPassesTestMixin):
    def test_func(self):
        return self.request.user.is_staff


class ServerCreateView(StaffOnlyMixin, CreateView):
    model = Server
    form_class = ServerForm
    template_name = "servers/form.html"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context["has_keys"] = SSHKey.objects.exists()
        return context

    def form_valid(self, form):
        self.object = onboard_server(self.request, form)
        messages.info(
            self.request,
            f"Bootstrapping {self.object.name}. Watch the log on this page.",
        )
        return redirect(self.object.get_absolute_url())


def onboard_server(request, form):
    server = form.save()
    server.status = Server.Status.PROVISIONING
    server.save(update_fields=["status", "updated_at"])
    audit.record(request, "server.create", target=server,
                 detail={"role": server.role, "address": server.address})
    bootstrap_server(server.pk)
    return server


class ServerDetailView(StaffOnlyMixin, DetailView):
    model = Server
    template_name = "servers/detail.html"

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        server: Server = self.object
        context["steps"] = [
            {
                "id": step_id,
                "title": STEP_TITLES[step_id],
                "state": _step_state(index, server),
            }
            for index, step_id in enumerate(STEP_IDS)
        ]
        context["stream_url"] = reverse("servers:log", args=[server.pk])
        context["log_exists"] = bootstrap_log_path(server).exists()
        context["is_busy"] = server.is_busy
        context["cluster"] = cluster_status()
        if self.request.user.is_superuser and server.swarm_node_id:
            limit = server.docker_memory_limit_mb
            if server.is_local:
                try:
                    node, value = (upgrades.BRIDGE / "status" / "node-memory").read_text().split()
                    if node == server.swarm_node_id:
                        limit = int(value) or None
                except (OSError, ValueError):
                    pass
                context["memory_phase"], target = upgrades.upgrade_status()
                context["show_memory_status"] = target == "memory"
            context["memory_form"] = NodeMemoryForm(initial={"limit": limit})
        return context


def _step_state(index: int, server: Server) -> str:
    if index < server.step_index:
        return "done"
    if index == server.step_index and server.is_busy:
        return "active"
    return "pending"


@staff_required
@require_POST
def server_memory(request, pk):
    if not request.user.is_superuser:
        raise PermissionDenied
    server = get_object_or_404(Server, pk=pk)
    form = NodeMemoryForm(request.POST)
    if not form.is_valid():
        messages.error(request, form.errors["limit"][0])
        return redirect(server.get_absolute_url())
    limit = form.cleaned_data["limit"] or 0
    if not server.swarm_node_id or server.is_busy or (server.ram_mb and limit > server.ram_mb):
        messages.error(request, "Choose an available node and a limit within its physical memory.")
        return redirect(server.get_absolute_url())
    if server.is_local:
        try:
            if upgrades.host_settings() is None or upgrades.upgrade_status()[0] in {"queued", "running", "unavailable"}:
                raise ValueError("The host service cannot apply a memory limit right now.")
            upgrades.queue_upgrade(f"memory {server.swarm_node_id} {limit}")
        except (OSError, ValueError) as exc:
            messages.error(request, str(exc) if isinstance(exc, ValueError) else "The host service could not accept the change.")
            return redirect(server.get_absolute_url())
        messages.success(request, "Docker memory limit queued on the manager.")
    else:
        try:
            with operation_lock(f"node-memory-{server.pk}"):
                apply_docker_memory_limit(server, limit)
        except (ValueError, OSError, OrchestratorError, LockBusy) as exc:
            messages.error(request, str(exc))
            return redirect(server.get_absolute_url())
        messages.success(request, "Docker memory limit applied.")
    audit.record(request, "server.docker_memory_limit_requested", target=server, detail={"limit_mb": limit})
    return redirect(server.get_absolute_url())


@staff_required
@require_POST
def server_action(request, pk: int):
    server = get_object_or_404(Server, pk=pk)
    action = request.POST.get("action", "")

    try:
        if action == "bootstrap":
            if server.is_local:
                raise OrchestratorError(
                    "the control-plane host is installed by deploy/install.sh, not bootstrapped"
                )
            if not server.can_bootstrap:
                raise OrchestratorError("this worker joined externally and has no SSH key")
            server.status = Server.Status.PROVISIONING
            server.bootstrap_step = ""
            server.save(update_fields=["status", "bootstrap_step", "updated_at"])
            bootstrap_server(server.pk)
            messages.info(request, f"Bootstrap queued for {server.name}.")
        elif action == "refresh":
            refresh_server(server)
            messages.success(request, f"Refreshed {server.name} from the swarm.")
        elif action == "drain":
            set_availability(server, Server.Availability.DRAIN)
            messages.success(request, f"{server.name} is draining. Tasks are moving off it.")
        elif action == "activate":
            set_availability(server, Server.Availability.ACTIVE)
            messages.success(request, f"{server.name} is accepting tasks again.")
        elif action == "pause":
            set_availability(server, Server.Availability.PAUSE)
            messages.success(request, f"{server.name} is paused. Existing tasks keep running.")
        elif action == "remove":
            name = server.name
            audit.record(request, "server.remove", target=server)
            remove_server(server)
            messages.success(request, f"{name} was removed from the swarm.")
            return redirect("servers:list")
        else:
            messages.error(request, f"Unknown action: {action!r}")
            return redirect(server.get_absolute_url())
    except (OrchestratorError, ValueError, ConnectionError) as exc:
        messages.error(request, str(exc))
    else:
        audit.record(request, f"server.{action}", target=server)

    return redirect(server.get_absolute_url())


@staff_required
def server_log(request, pk: int):
    """Server-sent events carrying the bootstrap log.

    The worker writes lines to a file; this view tails it. No Redis, no
    Channels, and the stream survives a web-process restart.
    """
    server = get_object_or_404(Server, pk=pk)
    path = bootstrap_log_path(server)

    def events():
        position = 0
        started = time.monotonic()
        last_ping = started
        while True:
            lines, position = read_new_lines(path, position)
            for line in lines:
                yield f"data: {json.dumps(line)}\n\n"

            try:
                server.refresh_from_db(fields=["status"])
            except Server.DoesNotExist:
                yield "event: done\ndata: {}\n\n"
                return

            if not server.is_busy:
                yield "event: done\ndata: {}\n\n"
                return

            now = time.monotonic()
            if now - started >= settings.SSE_STREAM_SECONDS:
                yield "event: done\ndata: {}\n\n"
                return
            if now - last_ping >= 15:
                yield ": keepalive\n\n"
                last_ping = now
            time.sleep(0.5)

    response = StreamingHttpResponse(events(), content_type="text/event-stream")
    response["Cache-Control"] = "no-cache, no-store"
    response["X-Accel-Buffering"] = "no"
    return response


class SSHKeyListView(StaffOnlyMixin, ListView):
    model = SSHKey
    template_name = "servers/keys.html"
    context_object_name = "keys"

    def render_to_response(self, context, **response_kwargs):
        if getattr(self.request, "management_panel", False):
            return panel_response("SSH keys", rows=[
                {"title": key.name, "detail": key.public_key} for key in context["keys"]
            ], links=[{"label": "Add SSH key", "href": reverse("servers:key_add")}])
        return super().render_to_response(context, **response_kwargs)



class SSHKeyCreateView(StaffOnlyMixin, CreateView):
    model = SSHKey
    form_class = SSHKeyForm
    template_name = "servers/key_form.html"

    def render_to_response(self, context, **response_kwargs):
        if getattr(self.request, "management_panel", False):
            form = context["form"]
            return panel_response("Add SSH key", sections=[form_schema(form, submit="Save SSH key")],
                                  invalid=form.is_bound and bool(form.errors))
        return super().render_to_response(context, **response_kwargs)

    def get_success_url(self):
        return reverse("servers:keys")

    def form_valid(self, form):
        response = super().form_valid(form)
        audit.record(self.request, "ssh_key.create", target=self.object)
        messages.success(self.request, "SSH key saved.")
        return response
