#!/usr/bin/env bash
set -euo pipefail

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bridge="$(dirname "$deploy_dir")/.upgrade"
pending="$bridge/requests/pending"
state="$bridge/status/state"

write_state() {
    local temp
    temp="$(mktemp "$bridge/status/.state.XXXXXX")"
    printf '%s %s\n' "$1" "${2:-}" >"$temp"
    chmod 644 "$temp"
    mv -fT "$temp" "$state"
}

require_trusted_path() {
    local path="$1" owner mode
    while [ "$path" != / ]; do
        [[ ! -L "$path" ]] && read -r owner mode < <(stat -c '%u %a' -- "$path") &&
            [ "$owner" = 0 ] && (( (8#$mode & 022) == 0 )) ||
            { echo "Unsafe upgrade service path: $path" >&2; return 1; }
        path="$(dirname "$path")"
    done
}

trusted_deployment() {
    local file
    for file in upgrade-agent.sh upgrade.sh docker-compose.yml .env .env.example; do
        require_trusted_path "$deploy_dir/$file" || return 1
    done
}

write_settings() {
    local temp
    temp="$(mktemp "$bridge/status/.settings.XXXXXX")"
    awk -F= '
        $1 == "BUMBLECD_DOMAIN" { domain = $2 }
        $1 == "BUMBLECD_HTTP_PORT" { public = ($2 ~ /^0[.]0[.]0[.]0:/) }
        $1 == "BUMBLECD_WEB_MEMORY" { memory = $2 }
        END { if (domain) print domain, (public ? 1 : 0), (memory ? memory : "384m") }
    ' "$deploy_dir/.env" >"$temp"
    chmod 644 "$temp"
    mv -fT "$temp" "$bridge/status/settings"
}

case "${1:-}" in
    install)
        [[ "$deploy_dir" =~ ^/[a-zA-Z0-9_./-]+$ ]] ||
            { echo 'The upgrade service requires an installation path without spaces.' >&2; exit 1; }
        trusted_deployment
        for dir in "$bridge" "$bridge/requests" "$bridge/status"; do
            if [[ -e "$dir" || -L "$dir" ]]; then
                require_trusted_path "$dir"
            fi
        done
        install -d -m 0755 "$bridge"
        install -d -m 0700 "$bridge/requests"
        install -d -m 0755 "$bridge/status"
        require_signature=0
        if [ "${BUMBLECD_REQUIRE_SIGNATURE:-0}" = 1 ]; then require_signature=1; fi
        cat >/etc/systemd/system/bumblecd-upgrade.service <<EOF
[Unit]
Description=Upgrade the BumbleCD control plane
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target

[Service]
Type=oneshot
UMask=0077
Environment=BUMBLECD_REQUIRE_SIGNATURE=$require_signature
TimeoutStartSec=20min
ExecStart=/bin/bash $deploy_dir/upgrade-agent.sh run
ExecStopPost=/bin/bash $deploy_dir/upgrade-agent.sh finish
EOF
        cat >/etc/systemd/system/bumblecd-upgrade.path <<EOF
[Unit]
Description=Watch for BumbleCD upgrade requests

[Path]
PathExists=$pending
Unit=bumblecd-upgrade.service

[Install]
WantedBy=multi-user.target
EOF
        systemctl daemon-reload
        if grep -qx 'BUMBLECD_LEGACY_INSTALL=1' "$deploy_dir/.env" &&
           [ -f /etc/systemd/system/waggle-upgrade.path ]; then
            systemctl disable --now waggle-upgrade.path
        fi
        systemctl enable --now bumblecd-upgrade.path
        [ -f "$state" ] || write_state idle
        write_settings
        ;;
    run)
        if [[ ! -f "$pending" || -L "$pending" ]]; then
            rm -f -- "$pending"
            exit 0
        fi
        tag="$(dd if="$pending" bs=384 count=1 iflag=nofollow,nonblock status=none)" || tag=
        if [[ "$tag" =~ ^memory\ ([a-z0-9]{20,64})\ (0|[1-9][0-9]{2,6})$ ]]; then
            node="${BASH_REMATCH[1]}" limit="${BASH_REMATCH[2]}"
            write_state running memory
            if trusted_deployment && require_trusted_path "$deploy_dir/node-memory.sh" &&
               bash "$deploy_dir/node-memory.sh" "$limit" "$node"; then
                temp="$(mktemp "$bridge/status/.memory.XXXXXX")"
                printf '%s %s\n' "$node" "$limit" >"$temp"
                chmod 644 "$temp"
                mv -fT "$temp" "$bridge/status/node-memory"
                rm -f -- "$pending"
                write_state succeeded memory
            else
                rm -f -- "$pending"
                write_state failed memory
                exit 1
            fi
            exit 0
        fi
        if [[ "$tag" =~ ^settings\ ([a-z0-9.-]{1,253})\ ([01])\ ([0-9]{3,5})$ ]]; then
            domain="${BASH_REMATCH[1]}" public="${BASH_REMATCH[2]}" memory="${BASH_REMATCH[3]}"
            write_state running settings
            if trusted_deployment &&
               require_trusted_path "$deploy_dir/control-plane-settings.sh" &&
               require_trusted_path "$deploy_dir/Caddyfile.example" &&
               bash "$deploy_dir/control-plane-settings.sh" "$domain" "$public" "$memory" &&
               write_settings; then
                rm -f -- "$pending"
                write_state succeeded settings
            else
                rm -f -- "$pending"
                write_state failed settings
                exit 1
            fi
            exit 0
        fi
        if [[ ! "$tag" =~ ^v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$ ]]; then
            rm -f -- "$pending"
            write_state failed
            exit 1
        fi
        write_state running "$tag"
        if trusted_deployment &&
            BUMBLECD_UPGRADE_MANAGED=1 bash "$deploy_dir/upgrade.sh" --version "$tag"; then
            rm -f -- "$pending"
            write_state succeeded "$tag"
        else
            rm -f -- "$pending"
            write_state failed "$tag"
            exit 1
        fi
        ;;
    finish)
        if read -r phase tag <"$state" && [ "$phase" = running ]; then
            rm -f -- "$pending"
            write_state failed "$tag"
        fi
        ;;
    *) echo "Usage: $0 install" >&2; exit 2 ;;
esac
