#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
domain="${1:-}"
public="${2:-}"
memory="${3:-}"
label='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
[[ "$domain" =~ ^($label\.)+$label$ && "${#domain}" -le 253 &&
   "$public" =~ ^[01]$ && "$memory" =~ ^[1-9][0-9]{2,4}$ ]] || exit 2
(( memory >= 256 && memory <= 32768 )) || exit 2

read_env() { sed -n "s/^$1=//p" .env | tail -n 1; }
compose() { docker compose --env-file .env -f docker-compose.yml "$@"; }

exec 9>>.env.upgrade.lock
flock -n 9
grep -Fqx '# Managed Caddy configuration for the BumbleCD control plane and deployed services.' /etc/caddy/Caddyfile
[[ "$(read_env BUMBLECD_CADDY_EDGE)" = 1 ]]

port="$(read_env BUMBLECD_HTTP_PORT)"
port="${port##*:}"
[[ "$port" =~ ^[0-9]{1,5}$ ]] && (( 10#$port >= 1 && 10#$port <= 65535 ))
public_ip="$(read_env BUMBLECD_PUBLIC_IP)"
[[ "$public_ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || public_ip=""
ssl_redirect="$(read_env BUMBLECD_SSL_REDIRECT)"
[[ "$ssl_redirect" =~ ^[01]$ ]] || ssl_redirect=1
host_ip=127.0.0.1
if [ "$public" = 1 ]; then
    host_ip=0.0.0.0
    ssl_redirect=1
fi
allowed="$(printf '%s\n' "$domain" localhost 127.0.0.1 "$public_ip" | awk 'NF && !seen[$0]++' | paste -sd, -)"

work="$(mktemp -d)"
trap 'rm -f -- "$work/env" "$work/caddy" "$work/env.next" "$work/caddy.next"; rmdir "$work"' EXIT
cp -p .env "$work/env"
cp -p /etc/caddy/Caddyfile "$work/caddy"
awk '!/^BUMBLECD_(DOMAIN|PUBLIC|ALLOWED_HOSTS|CSRF_TRUSTED_ORIGINS|HTTP_PORT|WEB_MEMORY|SSL_REDIRECT)=/' .env >"$work/env.next"
printf '%s\n' "BUMBLECD_DOMAIN=$domain" "BUMBLECD_PUBLIC=$public" "BUMBLECD_ALLOWED_HOSTS=$allowed" \
    "BUMBLECD_CSRF_TRUSTED_ORIGINS=https://$domain" "BUMBLECD_HTTP_PORT=$host_ip:$port" \
    "BUMBLECD_WEB_MEMORY=${memory}m" "BUMBLECD_SSL_REDIRECT=$ssl_redirect" >>"$work/env.next"
sed -e "s/bumblecd\.example\.org/$domain/g" -e "s/127\.0\.0\.1:8000/127.0.0.1:$port/g" \
    Caddyfile.example >"$work/caddy.next"
caddy validate --config "$work/caddy.next" --adapter caddyfile

wait_for_web() {
    local attempt
    for attempt in {1..45}; do
        if curl -fsS --max-time 4 -H 'X-Forwarded-Proto: https' \
            "http://127.0.0.1:$port/readyz" >/dev/null 2>&1; then return 0; fi
        sleep 2
    done
    return 1
}

wait_for_caddy() {
    local attempt
    local -a tls=()
    if [[ "$domain" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
        # Caddy may use its local CA for an IP. This probe connects only to loopback.
        tls=(--insecure)
    fi
    for attempt in {1..18}; do
        if curl -fsS --noproxy '*' --max-time 5 "${tls[@]}" \
            --resolve "$domain:443:127.0.0.1" "https://$domain/readyz" >/dev/null 2>&1; then return 0; fi
        sleep 5
    done
    return 1
}

install -m 0600 "$work/env.next" .env
if compose up -d --no-deps --no-build web && wait_for_web &&
   install -m 0644 "$work/caddy.next" /etc/caddy/Caddyfile && systemctl reload caddy && wait_for_caddy; then
    exit 0
fi

echo 'Could not apply control-plane settings. Restoring the previous configuration.' >&2
cp -p "$work/env" .env
cp -p "$work/caddy" /etc/caddy/Caddyfile
compose up -d --no-deps --no-build web
systemctl reload caddy
wait_for_web
exit 1
