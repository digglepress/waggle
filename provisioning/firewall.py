"""Apply the same host firewall rules during install and node provisioning."""

from __future__ import annotations

import os
import shlex
from collections.abc import Callable
from pathlib import Path

from .executor import Executor
from .preflight import SWARM_PORTS


def ensure_firewall_ports(
    ex: Executor,
    log: Callable[[str], None],
    *,
    ports: tuple[str, ...] = SWARM_PORTS,
) -> str:
    script = (Path(__file__).resolve().parents[1] / "deploy" / "host-firewall.sh").read_text()
    cidrs = os.environ.get("WAGGLE_SWARM_FIREWALL_CIDRS", "")
    result = ex.run(
        shlex.join(["env", f"WAGGLE_SWARM_FIREWALL_CIDRS={cidrs}",
                    "sh", "-c", script, "waggle-firewall", "swarm", *ports]),
        timeout=60,
    )
    output = result.stdout.strip().splitlines()
    backend = output[-1] if output else "none"
    if backend != "none":
        log(f"allowed Swarm traffic in {backend} ({', '.join(ports)})")
    log(f"cloud ingress must also allow Swarm traffic between nodes ({', '.join(ports)})")
    return backend.split(" ", 1)[0]
