#!/bin/sh
# Usage: host-firewall.sh web|swarm PORT/PROTOCOL ...
set -eu

purpose=$1
shift
sources=0.0.0.0/0
if [ "$purpose" = swarm ]; then
    sources="${BUMBLECD_SWARM_FIREWALL_CIDRS:-10.0.0.0/8 172.16.0.0/12 192.168.0.0/16}"
fi
set -f
for source in $sources; do
    case "$source" in
        *[!0-9./]*) echo "Expected IPv4 CIDRs, got $source" >&2; exit 1 ;;
    esac
done

if command -v ufw >/dev/null 2>&1 && LC_ALL=C ufw status | grep -q '^Status: active'; then
    for source in $sources; do
        for port do ufw allow from "$source" to any port "${port%/*}" proto "${port#*/}"; done
    done
    echo "ufw"
    exit
fi

if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    for source in $sources; do
        for port do
            rule="rule family=ipv4 source address=$source port port=${port%/*} protocol=${port#*/} accept"
            firewall-cmd --permanent --add-rich-rule="$rule"
            firewall-cmd --add-rich-rule="$rule"
        done
    done
    echo "firewalld"
    exit
fi

if ! command -v iptables >/dev/null 2>&1; then
    echo "none"
    exit
fi
input=$(iptables -w -S INPUT)
if ! printf '%s\n' "$input" | grep -Eq '^-P INPUT DROP$|^-A INPUT .*-j (DROP|REJECT)( |$)'; then
    echo "none"
    exit
fi

saved=/etc/iptables/rules.v4
persisted=0
if [ -f "$saved" ] && grep -qx '\*filter' "$saved"; then
    tmp=$(mktemp "${saved}.XXXXXX")
    trap 'rm -f "$tmp"' EXIT
    cp -p "$saved" "$tmp"
    persisted=1
fi
rules=''
for source in $sources; do
    for port do
        proto=${port#*/}
        number=${port%/*}
        if [ "$persisted" -eq 1 ]; then
            rule="-A INPUT -s $source -p $proto -m $proto --dport $number -j ACCEPT"
            if ! grep -Fxq -- "$rule" "$saved"; then
                rules="${rules}${rule}
"
            fi
        fi
        if ! iptables -w -C INPUT -s "$source" -p "$proto" -m "$proto" --dport "$number" -j ACCEPT; then
            iptables -w -I INPUT 1 -s "$source" -p "$proto" -m "$proto" --dport "$number" -j ACCEPT
        fi
    done
done

if [ "$persisted" -eq 1 ] && [ -n "$rules" ]; then
    awk -v rules="$rules" '
        /^\*filter$/ { filter = 1 }
        filter && !inserted && (/^-A INPUT / || /^COMMIT$/) {
            printf "%s", rules
            inserted = 1
        }
        { print }
        /^COMMIT$/ { filter = 0 }
    ' "$saved" >"$tmp"
    iptables-restore --test <"$tmp"
    mv -f "$tmp" "$saved"
fi
if [ "$persisted" -eq 0 ]; then
    echo "iptables (runtime only; configure your boot firewall to retain these rules)"
else
    echo "iptables"
fi
