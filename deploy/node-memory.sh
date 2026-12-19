#!/usr/bin/env bash
set -euo pipefail

limit="${1:-}"
node="${2:-}"
prepare="${3:-0}"
[[ "$limit" =~ ^(0|[1-9][0-9]{2,6})$ && "$node" =~ ^[a-z0-9]{20,64}$ ]] || exit 2
if [ "$limit" != 0 ] && (( limit < 128 )); then exit 2; fi
physical_kib="$(awk '/^MemTotal:/ { print $2; exit }' /proc/meminfo)"
if [[ "$physical_kib" =~ ^[0-9]+$ ]] && (( limit * 1024 > physical_kib )); then
    echo 'Choose a limit within the node’s physical memory.' >&2
    exit 1
fi

test "$(docker info --format '{{.Swarm.NodeID}}')" = "$node"
test "$(docker info --format '{{.CgroupDriver}} {{.CgroupVersion}}')" = 'systemd 2' ||
    { echo 'Node memory limits require Docker with the systemd cgroup v2 driver.' >&2; exit 1; }

slice=bumblecdcontainers.slice
daemon=/etc/docker/daemon.json

parent=
if [ -f "$daemon" ]; then
    if command -v jq >/dev/null 2>&1; then
        parent="$(jq -r '."cgroup-parent" // ""' "$daemon")"
    else
        parent="$(python3 -c 'import json, sys; print(json.load(sys.stdin).get("cgroup-parent", ""))' <"$daemon")"
    fi
fi
if [ "$parent" = wagglecontainers.slice ]; then slice="$parent"; fi
unit="/etc/systemd/system/$slice"
if [ ! -f "$unit" ]; then
    printf '[Unit]\nDescription=Memory limit for Docker containers\n\n[Slice]\nMemoryAccounting=yes\n' >"$unit"
    systemctl daemon-reload
fi
if [ "$parent" != "$slice" ]; then
    if [ -n "$parent" ]; then
        echo 'Docker already uses a different cgroup parent. The node configuration was left in place.' >&2
        exit 1
    fi
    if [ "$limit" = 0 ]; then exit 0; fi
    if [ "$prepare" != 1 ] || [ -n "$(docker ps -q)" ]; then
        echo 'Drain this node and stop any remaining Docker containers before enabling its first memory limit.' >&2
        exit 1
    fi
    work="$(mktemp -d /etc/docker/.bumblecd-memory.XXXXXX)"
    trap 'rm -f -- "$work/previous" "$work/next"; rmdir "$work"' EXIT
    if [ -f "$daemon" ]; then cp -p "$daemon" "$work/previous"; fi
    if [ ! -f "$work/previous" ]; then
        printf '{"cgroup-parent":"%s"}\n' "$slice" >"$work/next"
    elif command -v jq >/dev/null 2>&1; then
        jq --arg slice "$slice" '. + {"cgroup-parent": $slice}' "$work/previous" >"$work/next"
    else
        python3 -c 'import json, sys; print(json.dumps(json.load(sys.stdin) | {"cgroup-parent": sys.argv[1]}))' \
            "$slice" <"$work/previous" >"$work/next"
    fi
    dockerd --validate --config-file "$work/next"
    install -m 0644 "$work/next" "$daemon"
    if ! systemctl restart docker || ! docker info >/dev/null; then
        if [ -f "$work/previous" ]; then
            cp -p "$work/previous" "$daemon"
        else
            rm -f -- "$daemon"
        fi
        systemctl restart docker
        exit 1
    fi
fi

systemctl start "$slice"
if [ "$limit" = 0 ]; then
    systemctl set-property "$slice" MemoryMax=infinity
else
    for container in $(docker ps -q); do
        pid="$(docker inspect --type container --format '{{.State.Pid}}' "$container")"
        if [ -r "/proc/$pid/cgroup" ] && ! grep -Fq "/$slice/" "/proc/$pid/cgroup"; then
            echo 'A running Docker container is outside the managed slice. Recreate it before applying a node limit.' >&2
            exit 1
        fi
    done
    used="$(systemctl show "$slice" --property MemoryCurrent --value)"
    if [[ "$used" =~ ^[0-9]+$ ]] && (( limit * 1048576 <= used )); then
        echo 'Choose a limit above current Docker container memory use.' >&2
        exit 1
    fi
    systemctl set-property "$slice" "MemoryMax=${limit}M"
fi
