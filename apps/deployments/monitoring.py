"""Bounded, read-only resource sampling, separate from deployment and probe workers."""

import logging
import math
import re
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from django.db import close_old_connections
from django.utils import timezone

from orchestrator.errors import OrchestratorError

from .models import Application, ResourceSample
from .services import service_name
from .terminal import TerminalError, node_stats

log = logging.getLogger(__name__)
INTERVAL = 30
MAX_AGE = 75
RETENTION = timedelta(hours=6)
MIB = 1024**2


def _bytes(text):
    match = re.fullmatch(r"([0-9]+(?:\.[0-9]+)?)\s*([kmgtpe]?)(i?)b", text.strip().lower())
    if not match:
        raise ValueError("Unreadable Docker statistic")
    power = "kmgtpe".find(match[2]) + 1 if match[2] else 0
    return round(float(match[1]) * (1024 if match[3] else 1000) ** power)


def parse_stats(output):
    cpu, *rest = output.strip().splitlines()
    ticks = [int(item) for item in cpu.split()[1:9]]
    if not cpu.startswith("cpu ") or len(ticks) < 5:
        raise ValueError("Missing CPU statistics")
    memory = {line.split(":")[0]: int(line.split()[1]) for line in rest[:2]}
    fields = rest[2].split()
    host = {
        "ticks": [sum(ticks), ticks[3] + ticks[4]],
        "memory": round((memory["MemTotal"] - memory["MemAvailable"]) / 1024),
        "memory_total": round(memory["MemTotal"] / 1024),
        "disk": round(int(fields[-4]) / 1024),
        "disk_total": round(int(fields[-5]) / 1024),
    }
    containers = {}
    for line in rest[3:]:
        if line.count("|") != 3:
            continue
        cid, cpu, mem, io = line.split("|")
        if not re.fullmatch("[a-f0-9]{64}", cid) or not re.fullmatch(r"[\d.]+%", cpu):
            continue
        rx, tx = io.split("/")
        containers[cid] = {
            "cpu": round(float(cpu[:-1]) * 10, 2),
            "memory": round(_bytes(mem.split("/")[0]) / MIB, 3),
            "rx": _bytes(rx),
            "tx": _bytes(tx),
        }
    return host, containers


def _read_node(node, swarm):
    try:
        return parse_stats(node_stats(node.id, swarm))
    except (OSError, TerminalError, IndexError, KeyError, ValueError, ArithmeticError):
        return {}, {}
    finally:
        close_old_connections()


def traffic_counters(text):
    if text is None:
        return None
    totals = defaultdict(lambda: [0, 0, 0])
    for line in text.splitlines():
        if not line.startswith(
            ("traefik_service_requests_total{", "traefik_service_request_duration_seconds_sum{")
        ):
            continue
        service = re.search(r'[{,]service="([a-zA-Z0-9_.@-]+)"', line)
        code = re.search(r'[{,]code="(\d{3})"', line)
        if not service or not code:
            continue
        try:
            value = float(line.split("}", 1)[1].strip())
        except (ValueError, IndexError):
            continue
        if not math.isfinite(value) or value < 0:
            continue
        total = totals[service[1]]
        if "_seconds_sum{" in line:
            total[2] += value
        else:
            total[0] += value
            if code[1].startswith("5"):
                total[1] += value
    return totals


def traffic(counters, routes, previous, seconds):
    if counters is None or not routes:
        return {}
    counts = [sum(counters.get(route, (0, 0, 0))[i] for route in routes) for i in range(3)]
    result = {"counters": counts}
    if seconds and previous.get("counters"):
        requests, errors, duration = [
            a - b for a, b in zip(counts, previous["counters"], strict=True)
        ]
        if min(requests, errors, duration) >= 0 and errors <= requests:
            result.update(
                requests=round(requests / seconds, 3),
                errors=round(100 * errors / requests, 2) if requests else None,
                latency=round(duration * 1000 / requests, 2) if requests else None,
            )
    return result


def sample(engine):
    swarm = engine.swarm_info()
    if not swarm or not swarm.control_available:
        return
    nodes = engine.list_nodes()
    services = {
        s.name: s for s in engine.list_services() if s.labels.get("bumblecd.managed") == "true"
    }
    tasks = engine.active_tasks()
    now = timezone.now()
    last = ResourceSample.objects.filter(application=None).order_by("-collected_at").first()
    seconds = (now - last.collected_at).total_seconds() if last else 0
    if not 0 < seconds <= MAX_AGE:
        seconds = 0
    prev = last.data["nodes"] if last and seconds else {}
    old = (
        {
            pk: data
            for pk, data in ResourceSample.objects.filter(
                collected_at=last.collected_at, application__isnull=False
            ).values_list("application_id", "data")
        }
        if seconds
        else {}
    )
    with ThreadPoolExecutor(max_workers=4) as pool:
        pending = {n.id: pool.submit(_read_node, n, swarm) for n in nodes if n.is_ready}
        try:
            counters = traffic_counters(engine.edge_metrics())
        except OrchestratorError:
            counters = None

    hosts, stats, running = {}, {}, defaultdict(list)
    for n in nodes:
        host, containers = pending[n.id].result() if n.id in pending else ({}, {})
        stats[n.id] = containers
        node = hosts[n.id] = {
            **host,
            "name": n.hostname,
            "state": n.state,
            "availability": n.availability,
            "cpu_total": n.cpu_cores * 1000,
            "capacity_memory": n.memory_mb,
            "reserved_cpu": 0,
            "reserved_memory": 0,
        }
        if host and prev.get(n.id, {}).get("ticks"):
            total, idle = (a - b for a, b in zip(host["ticks"], prev[n.id]["ticks"], strict=True))
            if total > 0 and 0 <= idle <= total:
                node["cpu"] = round(100 * (total - idle) / total, 1)
    for task in tasks:
        if task.node_id in hosts:
            node = hosts[task.node_id]
            node["reserved_cpu"] += task.reservations.get("NanoCPUs", 0) / 1e6
            node["reserved_memory"] += task.reservations.get("MemoryBytes", 0) / MIB
        if task.is_running and task.desired_state == "running":
            running[task.service_id].append(task)

    records = []
    for app in Application.objects.only("id", "slug", "legacy_service_name"):
        live = services.get(service_name(app))
        if not live or live.labels.get("bumblecd.app-id") != str(app.pk) or not live.replicas_desired:
            continue
        prior = old.get(app.pk, {})
        replicas = {}
        for task in running[live.id]:
            values = stats.get(task.node_id, {}).get(task.container_id, {})
            replica = replicas[task.id] = {"slot": task.slot, **values}
            previous = prior.get("replicas", {}).get(task.id, {})
            for key in ("rx", "tx"):
                if key in values and key in previous and values[key] >= previous[key]:
                    rate = round((values[key] - previous[key]) / seconds)
                    replica[key + "_rate"] = rate
                    node = hosts[task.node_id]
                    node[key + "_rate"] = node.get(key + "_rate", 0) + rate
        routes = {
            value if "@" in value else value + "@swarm"
            for key, value in live.labels.items()
            if key.startswith("traefik.http.routers." + live.name)
            and key.endswith(".service")
            and re.fullmatch(re.escape(live.name) + r"(?:-\d+)?(?:-ready-\d+@file)?", value)
        }
        data = {
            "deployment": live.labels.get("bumblecd.deployment-id", ""),
            "desired": live.replicas_desired,
            "replicas": replicas,
            **traffic(counters, routes, prior, seconds),
        }
        records.append(ResourceSample(application=app, collected_at=now, data=data))
    records.append(ResourceSample(collected_at=now, data={"nodes": hosts}))
    ResourceSample.objects.bulk_create(records)


def collect(engine):
    try:
        sample(engine)
    except OrchestratorError:
        log.warning("Swarm unavailable for monitoring")
    except Exception:
        log.exception("Could not sample cluster usage")
    finally:
        close_old_connections()
