#!/bin/sh
# The only command accepted by the lab's dedicated SSH key.
set -eu
deny() { printf '%s\n' "$1" >&2; exit 125; }
restricted=false
if [ "$#" -eq 0 ]; then
    restricted=true
    set -f
    # Split a fixed protocol with base64 input, never evaluate shell from SSH.
    set -- ${SSH_ORIGINAL_COMMAND:-}
    case "$#:${1:-}" in
        6:bumblecd-terminal|7:bumblecd-probe|6:waggle-terminal|7:waggle-probe) ;;
        *) deny "Unsupported terminal request." ;;
    esac
    shift
    decoded="$(printf '%s' "$5" | base64 -d)" || deny "Invalid terminal request."
    set -- "$1" "$2" "$3" "$4" "$decoded" ${6:+"$6"}
fi

[ "$#" -eq 5 ] || [ "$#" -eq 6 ] || deny "Invalid terminal target."
node="$1" service="$2" task="$3" container="$4" command="$5"
if [ "${6:-}" = stats ]; then
    [ "$(docker info --format '{{.Swarm.NodeID}}')" = "$node" ] || deny "Docker node identity changed."
    # Fixed, read-only collection on the host. No user-provided command or container list.
    export LC_ALL=C
    head -n 1 /proc/stat
    grep -E '^(MemTotal|MemAvailable):' /proc/meminfo
    df -Pk / | tail -n 1
    ids=$(
        for owner in bumblecd waggle; do
            docker ps --no-trunc -q --filter "label=$owner.managed=true" --filter label=com.docker.swarm.task.id
        done | sort -u
    )
    [ -n "$ids" ] || exit 0
    # Docker returns only hexadecimal container IDs, one per line.
    set -f
    set -- $ids
    exec docker stats --no-stream --no-trunc --format '{{.ID}}|{{.CPUPerc}}|{{.MemUsage}}|{{.NetIO}}' "$@"
fi
case "$container" in ""|*[!0-9a-f]*) deny "Invalid container ID." ;; esac
[ "${#container}" -eq 64 ] || deny "Invalid container ID."
[ "$(docker info --format '{{.Swarm.NodeID}}')" = "$node" ] || deny "Docker node identity changed."
identity="$(docker inspect --type container --format \
    '{{.State.Running}}|{{index .Config.Labels "com.docker.swarm.service.id"}}|{{index .Config.Labels "com.docker.swarm.task.id"}}|{{or (index .Config.Labels "bumblecd.managed") (index .Config.Labels "waggle.managed")}}' \
    "$container")" || deny "Container is no longer available."
IFS='|' read -r running actual_service actual_task managed <<EOF
$identity
EOF
[ "$running" = true ] && [ "$actual_service" = "$service" ] && [ "$actual_task" = "$task" ] ||
    deny "Container no longer belongs to this running task."
if [ "$restricted" = true ] && [ "$managed" != true ]; then
    deny "This container is not marked for terminal access. Redeploy it from BumbleCD."
fi

# The command is passed as an argument to the container shell, never the host shell.
case "${6:-20}" in
    replace)
        [ "$managed" = true ] || deny "Unmanaged replica."
        # Respect the configured stop grace period, especially for databases.
        exec docker stop "$container" ;;
    [1-9]|1[0-9]|20) exec docker exec "$container" timeout -k 2 "${6:-20}" /bin/sh -c "$command" ;;
    *) deny "Invalid probe timeout." ;;
esac
