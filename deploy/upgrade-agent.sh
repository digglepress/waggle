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
        if [ "${WAGGLE_REQUIRE_SIGNATURE:-0}" = 1 ]; then require_signature=1; fi
        cat >/etc/systemd/system/waggle-upgrade.service <<EOF
[Unit]
Description=Upgrade the Waggle control plane
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target

[Service]
Type=oneshot
UMask=0077
Environment=WAGGLE_REQUIRE_SIGNATURE=$require_signature
TimeoutStartSec=20min
ExecStart=/bin/bash $deploy_dir/upgrade-agent.sh run
ExecStopPost=/bin/bash $deploy_dir/upgrade-agent.sh finish
EOF
        cat >/etc/systemd/system/waggle-upgrade.path <<EOF
[Unit]
Description=Watch for Waggle upgrade requests

[Path]
PathExists=$pending
Unit=waggle-upgrade.service

[Install]
WantedBy=multi-user.target
EOF
        systemctl daemon-reload
        systemctl enable --now waggle-upgrade.path
        [ -f "$state" ] || write_state idle
        ;;
    run)
        if [[ ! -f "$pending" || -L "$pending" ]]; then
            rm -f -- "$pending"
            exit 0
        fi
        tag="$(dd if="$pending" bs=64 count=1 iflag=nofollow,nonblock status=none)" || tag=
        if [[ ! "$tag" =~ ^v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$ ]]; then
            rm -f -- "$pending"
            write_state failed
            exit 1
        fi
        write_state running "$tag"
        if trusted_deployment &&
            WAGGLE_UPGRADE_MANAGED=1 bash "$deploy_dir/upgrade.sh" --version "$tag"; then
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
