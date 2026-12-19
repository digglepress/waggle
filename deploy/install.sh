#!/usr/bin/env bash
#
# BumbleCD one-click installer — run this on the machine that will be the Swarm manager.
#
#   curl -fsSL https://github.com/digglepress/bumble-cd/releases/latest/download/install.sh | sudo bash
#
# Or from a checkout:
#
#   sudo ./deploy/install.sh
#
# It checks prerequisites, installs Docker Engine if needed, configures daemon log
# rotation, initialises the Swarm, generates secrets, pulls (or builds) the
# control plane, starts it with Compose, and sets up the initial administrator.
# It is idempotent: re-running it updates the running control plane in place.
#
# Environment overrides:
#   BUMBLECD_REPO=digglepress/bumble-cd   GitHub repository for release downloads
#   BUMBLECD_INSTALL_DIR=/opt/bumblecd   installation directory for piped installs
#   BUMBLECD_WEB_SETUP=1               allow claiming the first admin via /setup/
#   BUMBLECD_DATABASE_URL=             optional PostgreSQL URL for fresh installs
#   BUMBLECD_SWARM_ADVERTISE_ADDR=     address other nodes should use
#   BUMBLECD_SWARM_FIREWALL_CIDRS=     space-separated IPv4 CIDRs for Swarm peers
#   BUMBLECD_DOCKER_POOL_BASE=         optional Docker default-address-pool CIDR
#   BUMBLECD_DOCKER_POOL_SIZE=24       optional Docker default-address-pool prefix size
#   BUMBLECD_FORCE_DOCKER_RESTART=0    set to 1 to restart Docker even with running containers

set -euo pipefail

# --------------------------------------------------------------------------- #
# Terminal UI & Logging
# --------------------------------------------------------------------------- #

STEP_NUM=0
STEP_TOTAL=8
STEP_NAME=""
CADDY_HTTPS_READY=0
LOG_FILE=""
STAMP="$(date -u +%Y%m%d-%H%M%S)"
UI_WARNINGS=()

if [ -t 1 ] && [ "${TERM:-dumb}" != "dumb" ] && [ -z "${NO_COLOR:-}" ]; then
    C_RESET=$'\033[0m'
    C_BOLD=$'\033[1m'
    C_DIM=$'\033[2m'
    C_GREEN=$'\033[32m'
    C_YELLOW=$'\033[33m'
    C_RED=$'\033[31m'
else
    C_RESET="" C_BOLD="" C_DIM="" C_GREEN="" C_YELLOW="" C_RED=""
fi

log()  { printf '%s==>%s %s\n' "${C_YELLOW}" "${C_RESET}" "$*"; }
warn() {
    printf '%swarning:%s %s\n' "${C_YELLOW}" "${C_RESET}" "$*" >&2
    UI_WARNINGS+=("$*")
    if [ -n "${LOG_FILE}" ]; then
        printf '[WARN] %s\n' "$*" >>"${LOG_FILE}" 2>/dev/null || true
    fi
}
die()  { printf '%serror:%s %s\n' "${C_RED}" "${C_RESET}" "$*" >&2; exit 1; }

step_start() {
    STEP_NUM=$((STEP_NUM + 1))
    STEP_NAME="$1"
    printf '%s[%d/%d]%s %s...\n' "${C_DIM}" "${STEP_NUM}" "${STEP_TOTAL}" "${C_RESET}" "${STEP_NAME}"
    if [ -n "${LOG_FILE}" ]; then
        printf '\n==== [%d/%d] %s ====\n' "${STEP_NUM}" "${STEP_TOTAL}" "${STEP_NAME}" >>"${LOG_FILE}"
    fi
}

step_done() {
    local detail="${1:-}"
    if [ -n "${detail}" ]; then
        printf '  %s✓%s %s %s(%s)%s\n' "${C_GREEN}" "${C_RESET}" "${STEP_NAME}" "${C_DIM}" "${detail}" "${C_RESET}"
    else
        printf '  %s✓%s %s\n' "${C_GREEN}" "${C_RESET}" "${STEP_NAME}"
    fi
    STEP_NAME=""
}

run_logged() {
    if [ -n "${LOG_FILE}" ]; then
        if [ "${BUMBLECD_VERBOSE:-0}" = "1" ]; then
            "$@" 2>&1 | tee -a "${LOG_FILE}"
        else
            "$@" >>"${LOG_FILE}" 2>&1
        fi
    else
        "$@"
    fi
}

on_exit() {
    local code=$?
    if [ "${code}" -ne 0 ] && [ -n "${LOG_FILE}" ] && [ -f "${LOG_FILE}" ]; then
        printf '\n%sInstallation failed.%s Last lines of %s:\n\n' "${C_RED}" "${C_RESET}" "${LOG_FILE}" >&2
        tail -n 20 "${LOG_FILE}" | sed 's/^/  /' >&2 || true
        printf '\n' >&2
    fi
}
trap on_exit EXIT

# --------------------------------------------------------------------------- #
# Arguments & Privileges
# --------------------------------------------------------------------------- #

# Preserve options from unattended installs, especially signature and network settings.
for old in "${!WAGGLE_@}"; do
    key="BUMBLECD_${old#WAGGLE_}"
    if [[ ! -v "$key" ]]; then export "$key=${!old}"; fi
done
REPO="${BUMBLECD_REPO:-digglepress/bumble-cd}"
VERSION="${BUMBLECD_VERSION:-}"
SOURCE=""
REF=""
IMAGE="${BUMBLECD_IMAGE:-}"
OFFLINE="${BUMBLECD_OFFLINE:-}"
DOMAIN=""
WEB_SETUP="${BUMBLECD_WEB_SETUP:-1}"
ASSUME_YES=0
RAW_ARGS=("$@")

usage() {
    cat <<'EOF'
BumbleCD self-hosting installer

Usage:
  One-click (latest release):
    curl -fsSL https://github.com/digglepress/bumble-cd/releases/latest/download/install.sh | sudo bash

  From a checkout:
    sudo bash deploy/install.sh [options]

Options:
  The installer prompts for a dashboard hostname or public IPv4 address and configures Caddy.
  --version TAG        Install a specific release tag (e.g. v0.2.0) instead of latest
  --repo OWNER/REPO    GitHub repository for release downloads (default: digglepress/bumble-cd)
  --image REF          Digest-pinned container image (repo@sha256:...)
  --offline TARBALL    Load image from an offline tarball (requires --image)
  --source URL         Clone a Git repository instead of downloading a release bundle
  --ref REF            Git tag or branch to clone (requires --source)
  -y, --yes            Accept non-interactive defaults
  -h, --help           Show this help
EOF
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --repo) [ "$#" -ge 2 ] || die "--repo needs OWNER/REPO."; REPO="$2"; shift 2 ;;
        --version) [ "$#" -ge 2 ] || die "--version needs a release tag."; VERSION="$2"; shift 2 ;;
        --source) [ "$#" -ge 2 ] || die "--source needs a repository URL."; SOURCE="$2"; shift 2 ;;
        --ref) [ "$#" -ge 2 ] || die "--ref needs a release tag or branch."; REF="$2"; shift 2 ;;
        --image) [ "$#" -ge 2 ] || die "--image needs a pinned image reference."; IMAGE="$2"; shift 2 ;;
        --offline) [ "$#" -ge 2 ] || die "--offline needs an image tarball."; OFFLINE="$2"; shift 2 ;;
        -y|--yes) ASSUME_YES=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) die "Unknown option: $1" ;;
    esac
done

if [ "$(uname -s)" != "Linux" ]; then
    die "Use a Linux manager for install.sh. For a local Docker Desktop lab, use deploy/lab.sh."
fi
if [ "$(id -u)" -eq 0 ]; then
    SUDO=""
elif command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
else
    die "run as root, or install sudo."
fi

# --------------------------------------------------------------------------- #
# OS Detection & Package Installation
# --------------------------------------------------------------------------- #

OS_TYPE="unknown"
OS_VERSION="unknown"
APT_UPDATED=0

detect_os() {
    if [ ! -r /etc/os-release ]; then
        return
    fi
    local id="" id_like="" version_id=""
    # shellcheck disable=SC1091
    id="$(. /etc/os-release && printf '%s' "${ID:-}")"
    # shellcheck disable=SC1091
    id_like="$(. /etc/os-release && printf '%s' "${ID_LIKE:-}")"
    # shellcheck disable=SC1091
    version_id="$(. /etc/os-release && printf '%s' "${VERSION_ID:-}")"

    case "${id}" in
        pop|linuxmint|zorin) id="ubuntu" ;;
        manjaro|manjaro-arm|endeavouros|cachyos) id="arch" ;;
        fedora-asahi-remix) id="fedora" ;;
    esac
    case " ${id_like} " in
        *" arch "*) id="arch" ;;
    esac

    OS_TYPE="${id:-unknown}"
    OS_VERSION="${version_id:-unknown}"
    if [ "${OS_TYPE}" = "amzn" ] && [ "${OS_VERSION}" = "2" ]; then
        die "Amazon Linux 2 reached end of life. Use Amazon Linux 2023 or a supported distribution."
    fi
}

install_packages() {
    local pkgs=("$@")
    local missing=()
    local pkg
    for pkg in "${pkgs[@]}"; do
        if ! command -v "${pkg}" >/dev/null 2>&1; then
            missing+=("${pkg}")
        fi
    done
    [ "${#missing[@]}" -gt 0 ] || return 0

    case "${OS_TYPE}" in
        ubuntu|debian|raspbian)
            if [ "${APT_UPDATED}" -eq 0 ]; then
                run_logged ${SUDO} env DEBIAN_FRONTEND=noninteractive apt-get update -qq
                APT_UPDATED=1
            fi
            run_logged ${SUDO} env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}"
            ;;
        centos|fedora|rhel|ol|rocky|almalinux|amzn|tencentos)
            if command -v dnf >/dev/null 2>&1; then
                run_logged ${SUDO} dnf install -y "${missing[@]}"
            else
                run_logged ${SUDO} yum install -y "${missing[@]}"
            fi
            ;;
        arch|archarm)
            run_logged ${SUDO} pacman -Sy --noconfirm --needed "${missing[@]}"
            ;;
        alpine|postmarketos)
            run_logged ${SUDO} apk add --no-cache "${missing[@]}"
            ;;
        sles|opensuse-leap|opensuse-tumbleweed)
            run_logged ${SUDO} zypper --non-interactive install "${missing[@]}"
            ;;
        *)
            die "Missing required command(s) (${missing[*]}) and unsupported package manager for '${OS_TYPE}'."
            ;;
    esac
}

detect_os

# --------------------------------------------------------------------------- #
# Bootstrap from Source or GitHub Release (when piped / requested)
# --------------------------------------------------------------------------- #

if [ -n "${SOURCE}" ]; then
    case "${SOURCE}" in https://*) ;; *) die "--source must be a trusted HTTPS Git repository." ;; esac
    [ -n "${REF}" ] || die "Set --ref to a trusted release tag or branch."
    TARGET="${BUMBLECD_INSTALL_DIR:-/opt/bumblecd}"
    case "${TARGET}" in /*) ;; *) die "BUMBLECD_INSTALL_DIR must be an absolute path." ;; esac
    [ ! -e "${TARGET}" ] && [ ! -L "${TARGET}" ] ||
        die "${TARGET} already exists. Run its deploy/install.sh for an existing installation."
    install_packages git ca-certificates
    log "Fetching BumbleCD ${REF} into ${TARGET}"
    ${SUDO} git clone --depth 1 --branch "${REF}" -- "${SOURCE}" "${TARGET}"
    exec ${SUDO} env \
        ${IMAGE:+BUMBLECD_IMAGE=${IMAGE}} \
        ${OFFLINE:+BUMBLECD_OFFLINE=${OFFLINE}} \
        BUMBLECD_WEB_SETUP="${WEB_SETUP}" \
        bash "${TARGET}/deploy/install.sh" ${RAW_ARGS[@]+"${RAW_ARGS[@]}"}
fi
[ -z "${REF}" ] || die "--ref requires --source."

SCRIPT="${BASH_SOURCE[0]:-}"
if [ ! -f "${SCRIPT}" ] || [ -n "${VERSION}" ]; then
    # Piped via `curl ... | sudo bash` or explicit `--version` release install.
    case "${REPO}" in
        */*) ;;
        *) die "--repo must be in OWNER/REPO format (got '${REPO}')." ;;
    esac
    install_packages curl ca-certificates tar
    if [ -z "${BUMBLECD_INSTALL_DIR:-}" ] && [ -f /opt/waggle/deploy/.env ] &&
       [ ! -e /opt/bumblecd ]; then
        BUMBLECD_INSTALL_DIR=/opt/waggle
    fi
    TARGET="${BUMBLECD_INSTALL_DIR:-/opt/bumblecd}"
    case "${TARGET}" in /*) ;; *) die "BUMBLECD_INSTALL_DIR must be an absolute path." ;; esac

    if [ -n "${VERSION}" ]; then
        RELEASE_BASE="https://github.com/${REPO}/releases/download/${VERSION}"
    else
        RELEASE_BASE="https://github.com/${REPO}/releases/latest/download"
    fi

    TMP_DIR="$(mktemp -d)"
    trap 'rm -rf "${TMP_DIR}"' EXIT

    log "Fetching BumbleCD release metadata from ${REPO}"
    curl -fsSL "${RELEASE_BASE}/bumblecd-release.env" -o "${TMP_DIR}/bumblecd-release.env" ||
        die "Could not download bumblecd-release.env from ${RELEASE_BASE}. Check --repo/--version or use --source."
    if curl -fsSL "${RELEASE_BASE}/bumblecd-release.env.sha256" -o "${TMP_DIR}/bumblecd-release.env.sha256" 2>/dev/null; then
        ( cd "${TMP_DIR}" && sha256sum -c bumblecd-release.env.sha256 >/dev/null ) ||
            die "bumblecd-release.env checksum verification failed."
    fi

    # Parse release metadata safely without executing arbitrary shell code.
    RELEASE_IMAGE="$(sed -n 's/^BUMBLECD_IMAGE=//p' "${TMP_DIR}/bumblecd-release.env" | head -n 1)"
    RELEASE_DIGEST="$(sed -n 's/^BUMBLECD_IMAGE_DIGEST=//p' "${TMP_DIR}/bumblecd-release.env" | head -n 1)"
    RELEASE_COSIGN_ID="$(sed -n 's/^BUMBLECD_COSIGN_IDENTITY=//p' "${TMP_DIR}/bumblecd-release.env" | head -n 1)"
    RELEASE_COSIGN_ISSUER="$(sed -n 's/^BUMBLECD_COSIGN_ISSUER=//p' "${TMP_DIR}/bumblecd-release.env" | head -n 1)"
    [ -n "${IMAGE}" ] || IMAGE="${RELEASE_IMAGE}"

    log "Fetching deployment bundle into ${TARGET}"
    curl -fsSL "${RELEASE_BASE}/bumblecd-deploy.tar.gz" -o "${TMP_DIR}/bumblecd-deploy.tar.gz" ||
        die "Could not download bumblecd-deploy.tar.gz from ${RELEASE_BASE}."
    if curl -fsSL "${RELEASE_BASE}/bumblecd-deploy.tar.gz.sha256" -o "${TMP_DIR}/bumblecd-deploy.tar.gz.sha256" 2>/dev/null; then
        ( cd "${TMP_DIR}" && sha256sum -c bumblecd-deploy.tar.gz.sha256 >/dev/null ) ||
            die "bumblecd-deploy.tar.gz checksum verification failed."
    fi

    ${SUDO} mkdir -p "${TARGET}"
    if [ -f "${TARGET}/deploy/.env" ]; then
        ${SUDO} cp -p "${TARGET}/deploy/.env" "${TMP_DIR}/.env.preserved"
    fi
    ${SUDO} tar --no-same-owner -xzf "${TMP_DIR}/bumblecd-deploy.tar.gz" -C "${TARGET}"
    if [ -f "${TMP_DIR}/.env.preserved" ] && [ ! -f "${TARGET}/deploy/.env" ]; then
        ${SUDO} mv "${TMP_DIR}/.env.preserved" "${TARGET}/deploy/.env"
        ${SUDO} chmod 600 "${TARGET}/deploy/.env"
    fi
    ${SUDO} chmod +x "${TARGET}/deploy/"*.sh 2>/dev/null || true

    rm -rf "${TMP_DIR}"
    trap - EXIT

    # Strip --version so the extracted installer runs locally without re-downloading.
    NEXT_ARGS=()
    skip_next=0
    for arg in "${RAW_ARGS[@]}"; do
        if [ "${skip_next}" -eq 1 ]; then
            skip_next=0
            continue
        fi
        if [ "${arg}" = "--version" ]; then
            skip_next=1
            continue
        fi
        NEXT_ARGS+=("${arg}")
    done

    exec ${SUDO} env \
        BUMBLECD_REPO="${REPO}" \
        ${IMAGE:+BUMBLECD_IMAGE=${IMAGE}} \
        ${RELEASE_DIGEST:+BUMBLECD_IMAGE_DIGEST=${RELEASE_DIGEST}} \
        ${RELEASE_COSIGN_ID:+BUMBLECD_COSIGN_IDENTITY=${RELEASE_COSIGN_ID}} \
        ${RELEASE_COSIGN_ISSUER:+BUMBLECD_COSIGN_ISSUER=${RELEASE_COSIGN_ISSUER}} \
        ${OFFLINE:+BUMBLECD_OFFLINE=${OFFLINE}} \
        BUMBLECD_WEB_SETUP="${WEB_SETUP}" \
        bash "${TARGET}/deploy/install.sh" ${NEXT_ARGS[@]+"${NEXT_ARGS[@]}"}
fi

# --------------------------------------------------------------------------- #
# Paths & Log Initialization
# --------------------------------------------------------------------------- #

REPO_DIR="$(cd "$(dirname "${SCRIPT}")/.." && pwd)"
DEPLOY_DIR="${REPO_DIR}/deploy"
ENV_FILE="${DEPLOY_DIR}/.env"
ENV_EXAMPLE="${DEPLOY_DIR}/.env.example"
LOG_DIR="${REPO_DIR}/logs"
${SUDO} mkdir -p "${LOG_DIR}"
${SUDO} chmod 700 "${LOG_DIR}" 2>/dev/null || true
LOG_FILE="${LOG_DIR}/install-${STAMP}.log"
${SUDO} touch "${LOG_FILE}"
${SUDO} chmod 600 "${LOG_FILE}" 2>/dev/null || true

HTTP_BIND="127.0.0.1:8000"
PROXY_NETWORK="${BUMBLECD_PROXY_NETWORK:-paas_proxy}"

if [ ! -f "${DEPLOY_DIR}/docker-compose.yml" ]; then
    die "cannot find deploy/docker-compose.yml next to install.sh (${DEPLOY_DIR})."
fi

compose() {
    if ${SUDO} docker compose version >/dev/null 2>&1; then
        ${SUDO} docker compose --env-file "${ENV_FILE}" -f "${DEPLOY_DIR}/docker-compose.yml" "$@"
    elif command -v docker-compose >/dev/null 2>&1; then
        ${SUDO} docker-compose --env-file "${ENV_FILE}" -f "${DEPLOY_DIR}/docker-compose.yml" "$@"
    else
        die "the Docker Compose plugin is missing. Install docker-compose-plugin."
    fi
}

# --------------------------------------------------------------------------- #
# Preflight & Prerequisites
# --------------------------------------------------------------------------- #

preflight_checks() {
    step_start "Checking system prerequisites (${OS_TYPE} ${OS_VERSION})"
    install_packages curl ca-certificates openssl jq

    local avail_gb
    avail_gb="$(df -BG / 2>/dev/null | awk 'NR==2 {gsub(/G/, "", $4); print $4}' || true)"
    if [[ "${avail_gb}" =~ ^[0-9]+$ ]] && [ "${avail_gb}" -lt 10 ]; then
        warn "Only ${avail_gb} GiB free on / (10+ GiB recommended for images and builds)."
    fi

    if command -v snap >/dev/null 2>&1 && snap list docker >/dev/null 2>&1; then
        die "Docker is installed via snap, which breaks bind mounts and socket permissions. Remove snap Docker and re-run."
    fi
    step_done "${OS_TYPE} ${OS_VERSION}"
}

# --------------------------------------------------------------------------- #
# Docker Engine & Daemon Hardening
# --------------------------------------------------------------------------- #

wait_for_docker_daemon() {
    local i
    for i in $(seq 1 30); do
        if ${SUDO} docker info >/dev/null 2>&1; then
            return 0
        fi
        sleep 1
    done
    return 1
}

restart_docker_daemon() {
    if command -v systemctl >/dev/null 2>&1; then
        run_logged ${SUDO} systemctl enable --now docker
        run_logged ${SUDO} systemctl restart docker
    elif command -v service >/dev/null 2>&1; then
        run_logged ${SUDO} service docker restart
    else
        die "No service manager found to restart Docker."
    fi
    wait_for_docker_daemon || die "Docker daemon did not respond after restart."
}

configure_docker_daemon() {
    step_start "Configuring Docker daemon"
    local daemon_json="/etc/docker/daemon.json"
    local current="{}" updated="" running=0

    ${SUDO} mkdir -p /etc/docker
    if [ -s "${daemon_json}" ]; then
        if ! current="$(${SUDO} jq -S . "${daemon_json}" 2>/dev/null)"; then
            warn "${daemon_json} is not valid JSON; leaving it untouched."
            step_done "skipped"
            return
        fi
    fi

    if [ -n "${BUMBLECD_DOCKER_POOL_BASE:-}" ]; then
        local pool_size="${BUMBLECD_DOCKER_POOL_SIZE:-24}"
        [[ "${pool_size}" =~ ^[0-9]+$ ]] && [ "${pool_size}" -ge 16 ] && [ "${pool_size}" -le 28 ] ||
            die "BUMBLECD_DOCKER_POOL_SIZE must be an integer between 16 and 28."
        updated="$(${SUDO} jq -S --arg base "${BUMBLECD_DOCKER_POOL_BASE}" --argjson size "${pool_size}" \
            '. * {"log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"}, "live-restore": false, "features": {"buildkit": true}, "default-address-pools": [{"base": $base, "size": $size}]}' \
            <<<"${current}")"
    else
        updated="$(${SUDO} jq -S \
            '. * {"log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"}, "live-restore": false, "features": {"buildkit": true}}' \
            <<<"${current}")"
    fi

    if [ -f /sys/fs/cgroup/cgroup.controllers ] &&
       [ "$(${SUDO} docker info --format '{{.CgroupDriver}}' 2>/dev/null || true)" = systemd ]; then
        updated="$(printf '%s' "${updated}" |
            jq -S 'if has("cgroup-parent") then . else . + {"cgroup-parent": "bumblecdcontainers.slice"} end')"
    fi
    if [ "${updated}" = "${current}" ] &&
        [ "$(${SUDO} docker info --format '{{.LiveRestoreEnabled}}')" != "true" ]; then
        step_done "already configured"
        return
    fi

    running="$({ ${SUDO} docker ps -q 2>/dev/null || true; } | wc -l | tr -d ' ')"
    if [ "${running}" -gt 0 ] && [ "${BUMBLECD_FORCE_DOCKER_RESTART:-0}" != "1" ]; then
        warn "Skipped updating ${daemon_json} because ${running} container(s) are running (set BUMBLECD_FORCE_DOCKER_RESTART=1 to apply)."
        step_done "skipped · containers running"
        return
    fi

    if [ "${updated}" != "${current}" ]; then
        if [ -f "${daemon_json}" ]; then
            ${SUDO} cp "${daemon_json}" "${daemon_json}.bak-${STAMP}"
        fi
        printf '%s\n' "${updated}" | ${SUDO} tee "${daemon_json}" >/dev/null
        ${SUDO} chmod 644 "${daemon_json}"
    fi
    restart_docker_daemon
    step_done "log rotation & buildkit enabled"
}

install_docker() {
    step_start "Checking Docker Engine"
    if ! command -v docker >/dev/null 2>&1 || ! ${SUDO} docker info >/dev/null 2>&1; then
        case "${OS_TYPE}" in
            alpine|postmarketos)
                run_logged ${SUDO} apk add --no-cache docker docker-cli-compose
                run_logged ${SUDO} rc-update add docker default || true
                run_logged ${SUDO} service docker start || true
                ;;
            arch|archarm)
                run_logged ${SUDO} pacman -Syu --noconfirm --needed docker docker-compose
                run_logged ${SUDO} systemctl enable --now docker.service
                ;;
            *)
                run_logged ${SUDO} sh -c 'curl -fsSL https://get.docker.com | sh'
                if command -v systemctl >/dev/null 2>&1; then
                    run_logged ${SUDO} systemctl enable --now docker
                elif command -v service >/dev/null 2>&1; then
                    run_logged ${SUDO} service docker start
                fi
                ;;
        esac
        wait_for_docker_daemon || die "Docker did not start cleanly."
    fi

    local server_ver major_ver
    server_ver="$(${SUDO} docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
    major_ver="${server_ver%%.*}"
    if [[ "${major_ver}" =~ ^[0-9]+$ ]] && [ "${major_ver}" -lt 24 ]; then
        warn "Docker Engine ${server_ver} is older than recommended (24+)."
    fi
    step_done "${server_ver:+v${server_ver}}"
}

# --------------------------------------------------------------------------- #
# Release Image Verification & Offline Load
# --------------------------------------------------------------------------- #

require_pinned_image() {
    [ -n "${IMAGE}" ] || return 0
    case "${IMAGE}" in
        *@sha256:*) ;;
        *)
            if [ "${BUMBLECD_ALLOW_UNPINNED:-0}" != "1" ]; then
                die "release images must be pinned by digest (repo@sha256:…); set BUMBLECD_ALLOW_UNPINNED=1 only for local testing."
            fi
            warn "installing an unpinned image: ${IMAGE}"
            ;;
    esac
}

verify_image() {
    [ -n "${IMAGE}" ] || return 0
    if [ -n "${BUMBLECD_IMAGE_DIGEST:-}" ]; then
        local actual="${IMAGE##*@}"
        [ "${actual}" = "${BUMBLECD_IMAGE_DIGEST}" ] ||
            die "image digest mismatch: expected ${BUMBLECD_IMAGE_DIGEST}, got ${actual}."
    fi
    if [ -n "${OFFLINE}" ]; then
        if [ "${BUMBLECD_REQUIRE_SIGNATURE:-0}" = "1" ]; then
            warn "offline install verifies the tarball checksum, not the registry signature; verify the digest before transfer."
        fi
        return 0
    fi
    if command -v cosign >/dev/null 2>&1; then
        if [ -n "${BUMBLECD_COSIGN_IDENTITY:-}" ]; then
            run_logged cosign verify \
                --certificate-identity "${BUMBLECD_COSIGN_IDENTITY}" \
                --certificate-oidc-issuer "${BUMBLECD_COSIGN_ISSUER:-https://token.actions.githubusercontent.com}" \
                "${IMAGE}" ||
                die "the image signature did not verify."
        elif [ "${BUMBLECD_REQUIRE_SIGNATURE:-0}" = "1" ]; then
            die "BUMBLECD_REQUIRE_SIGNATURE=1 requires BUMBLECD_COSIGN_IDENTITY."
        fi
    elif [ "${BUMBLECD_REQUIRE_SIGNATURE:-0}" = "1" ]; then
        die "BUMBLECD_REQUIRE_SIGNATURE=1 requires cosign on PATH."
    fi
}

load_offline_image() {
    [ -n "${OFFLINE}" ] || return 0
    [ -n "${IMAGE}" ] || die "--offline also needs the --image reference it contains."
    [ -f "${OFFLINE}" ] || die "cannot find the offline image tarball ${OFFLINE}."
    if [ -f "${OFFLINE}.sha256" ]; then
        local checksum_dir checksum_file
        checksum_dir="$(cd "$(dirname "${OFFLINE}")" && pwd)"
        checksum_file="$(basename "${OFFLINE}").sha256"
        ( cd "${checksum_dir}" && sha256sum -c "${checksum_file}" ) ||
            die "the offline image checksum did not verify."
    else
        warn "no ${OFFLINE}.sha256 next to the tarball; checksum verification skipped."
    fi
    run_logged ${SUDO} docker load --input "${OFFLINE}"
}

# --------------------------------------------------------------------------- #
# Swarm & Overlay Network
# --------------------------------------------------------------------------- #

detect_advertise_addr() {
    if [ -n "${BUMBLECD_SWARM_ADVERTISE_ADDR:-}" ]; then
        echo "${BUMBLECD_SWARM_ADVERTISE_ADDR}"
        return
    fi
    ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}'
}

configure_host_firewall() {
    local firewall
    firewall="$(${SUDO} env BUMBLECD_SWARM_FIREWALL_CIDRS="${BUMBLECD_SWARM_FIREWALL_CIDRS:-}" \
        sh "${DEPLOY_DIR}/host-firewall.sh" "$@")" ||
        die "Could not configure the host firewall for $1. Check its rules and retry."
    case "${firewall##*$'\n'}" in
        *"runtime only"*) warn "${firewall##*$'\n'}" ;;
    esac
}

ensure_swarm() {
    step_start "Initialising Docker Swarm & overlay network"
    local state
    state="$(${SUDO} docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null || echo inactive)"
    if [ "${state}" = "active" ]; then
        [ "$(${SUDO} docker info --format '{{.Swarm.ControlAvailable}}')" = "true" ] ||
            die "This host is already a Swarm worker. Run the installer on its manager."
    else
        local addr
        if [ "$(${SUDO} docker info --format '{{.LiveRestoreEnabled}}')" = "true" ]; then
            die "Docker live-restore is still enabled. Swarm requires it to be disabled. If the installer skipped the Docker restart because containers are running, stop them or rerun with BUMBLECD_FORCE_DOCKER_RESTART=1 when a restart is safe. Remove any --live-restore flag from the Docker service configuration."
        fi
        addr="$(detect_advertise_addr)"
        [ -n "${addr}" ] || die "cannot determine the advertise address; set BUMBLECD_SWARM_ADVERTISE_ADDR."
        run_logged ${SUDO} docker swarm init --advertise-addr "${addr}"
    fi
    configure_host_firewall swarm 2377/tcp 7946/tcp 7946/udp 4789/udp

    if ! ${SUDO} docker network inspect "${PROXY_NETWORK}" >/dev/null 2>&1; then
        run_logged ${SUDO} docker network create --driver overlay --attachable "${PROXY_NETWORK}"
    fi
    step_done "${PROXY_NETWORK}"
}

# --------------------------------------------------------------------------- #
# Environment Configuration
# --------------------------------------------------------------------------- #

generate_secret() {
    if command -v openssl >/dev/null 2>&1; then
        openssl rand -base64 48 | tr -d '\n'
    else
        od -An -N48 -tx1 /dev/urandom | tr -d ' \n'
    fi
}

set_env_value() {
    local key="$1" value="$2" temp
    temp="$(mktemp "${ENV_FILE}.XXXXXX")"
    KEY="${key}" VALUE="${value}" awk '
        BEGIN { found = 0; k = ENVIRON["KEY"]; v = ENVIRON["VALUE"] }
        index($0, k "=") == 1 { print k "=" v; found = 1; next }
        { print }
        END { if (!found) print k "=" v }
    ' "${ENV_FILE}" >"${temp}"
    chmod 600 "${temp}" 2>/dev/null || true
    mv "${temp}" "${ENV_FILE}"
}

merge_missing_env_defaults() {
    [ -f "${ENV_EXAMPLE}" ] || return 0
    local line key
    while IFS= read -r line; do
        case "${line}" in
            ""|\#*) continue ;;
            *=*)
                key="${line%%=*}"
                if ! grep -q "^${key}=" "${ENV_FILE}"; then
                    printf '%s\n' "${line}" >>"${ENV_FILE}"
                fi
                ;;
        esac
    done <"${ENV_EXAMPLE}"
}

# Convert only setting names. Do not source .env or rewrite credentials, URLs or comments.
migrate_legacy_env() {
    [ -f "$ENV_FILE" ] && grep -q '^WAGGLE_SECRET_KEY=' "$ENV_FILE" || return 0
    local temp
    if grep -q '^BUMBLECD_.*=' "$ENV_FILE"; then
        die "Found mixed setting prefixes in $ENV_FILE. Resolve duplicate configuration before installing."
    fi
    cp -p "$ENV_FILE" "$ENV_FILE.pre-bumblecd-$STAMP"
    chmod 600 "$ENV_FILE.pre-bumblecd-$STAMP"
    temp="$(mktemp "$ENV_FILE.XXXXXX")"
    sed 's/^WAGGLE_/BUMBLECD_/' "$ENV_FILE" >"$temp"
    cat >>"$temp" <<'EOF'

BUMBLECD_LEGACY_INSTALL=1
BUMBLECD_COMPOSE_NAMESPACE=waggle
BUMBLECD_DATA_VOLUME=waggle_waggle-data
BUMBLECD_EXTERNAL_DATA=true
BUMBLECD_HA_VOLUME=waggle-ha-data
EOF
    mv "$temp" "$ENV_FILE"
}

select_dashboard_address() {
    local saved="" fallback label='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
    PUBLIC_IP="$(curl -4fsSL --max-time 5 https://ifconfig.io/ip 2>/dev/null || true)"
    [[ "${PUBLIC_IP}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || PUBLIC_IP=""
    if [ -f "${ENV_FILE}" ]; then
        saved="$(sed -n 's/^BUMBLECD_DOMAIN=//p' "${ENV_FILE}" | tail -n 1)"
        if [ -z "${saved}" ]; then
            saved="$(sed -n 's/^BUMBLECD_ALLOWED_HOSTS=//p' "${ENV_FILE}" |
                tr ',' '\n' | awk '/[a-zA-Z].*\./ { print; exit }')"
        fi
    fi
    fallback="${saved:-${PUBLIC_IP:-$(detect_advertise_addr || true)}}"
    fallback="${fallback:-127.0.0.1}"
    if [ "${ASSUME_YES}" -eq 0 ] && ( : </dev/tty ) 2>/dev/null; then
        read -r -p "Dashboard hostname or IPv4 address [${fallback}]: " DOMAIN </dev/tty || DOMAIN=""
    fi
    DOMAIN="${DOMAIN:-${fallback}}"
    DOMAIN="${DOMAIN,,}"
    if ! [[ "${DOMAIN}" =~ ^($label\.)+$label$ && "${#DOMAIN}" -le 253 ]]; then
        die "Enter a dashboard hostname or IPv4 address without a scheme, port, or path."
    fi
}

SETUP_TOKEN=""

select_database() {
    DATABASE_URL=""
    [ ! -f "${ENV_FILE}" ] || return 0
    DATABASE_URL="${BUMBLECD_DATABASE_URL:-}"
    if [ -z "${DATABASE_URL}" ] && [ "${ASSUME_YES}" -eq 0 ] && ( : </dev/tty ) 2>/dev/null; then
        read -r -s -p "External PostgreSQL URL (press Enter for SQLite): " DATABASE_URL </dev/tty || DATABASE_URL=""
        printf '\n' >/dev/tty
    fi
    [ -n "${DATABASE_URL}" ] || return 0
    case "${DATABASE_URL}" in
        postgres://?*|postgresql://?*) ;;
        *) die "Use a PostgreSQL URL or leave it blank for SQLite." ;;
    esac
    if [[ "${DATABASE_URL}" == *[[:space:]]* || "${DATABASE_URL}" == *"'"* ]]; then
        die "Percent-encode spaces and single quotes in the database URL."
    fi
}

write_env() {
    step_start "Configuring environment (${ENV_FILE})"
    local allowed
    allowed="$(printf '%s\n' "${DOMAIN}" localhost 127.0.0.1 "${PUBLIC_IP}" | awk 'NF && !seen[$0]++' | paste -sd, -)"

    if [ -f "${ENV_FILE}" ]; then
        ${SUDO} cp -p "${ENV_FILE}" "${ENV_FILE}.bak-${STAMP}"
        ${SUDO} chmod 600 "${ENV_FILE}.bak-${STAMP}"
        merge_missing_env_defaults

        local saved_bind
        saved_bind="$(sed -n 's/^BUMBLECD_HTTP_PORT=//p' "${ENV_FILE}" | tail -n 1)"
        HTTP_BIND="${saved_bind:-${HTTP_BIND}}"
        [ -z "${IMAGE}" ] || set_env_value BUMBLECD_IMAGE "${IMAGE}"
        [ -z "${BUMBLECD_SWARM_FIREWALL_CIDRS:-}" ] ||
            set_env_value BUMBLECD_SWARM_FIREWALL_CIDRS "${BUMBLECD_SWARM_FIREWALL_CIDRS}"
        set_env_value BUMBLECD_DOMAIN "${DOMAIN}"
        set_env_value BUMBLECD_PUBLIC_IP "${PUBLIC_IP}"
        set_env_value BUMBLECD_ALLOWED_HOSTS "${allowed}"
        set_env_value BUMBLECD_CSRF_TRUSTED_ORIGINS "https://${DOMAIN}"
        set_env_value BUMBLECD_SECURE_COOKIES "1"
        set_env_value BUMBLECD_CADDY_EDGE "1"
        step_done "preserved & updated"
        return
    fi

    local secret secure_cookies csrf_origins="" database_assignment=""
    secret="$(generate_secret)"
    secure_cookies="${BUMBLECD_SECURE_COOKIES:-0}"
    if [ -n "${DOMAIN}" ]; then
        secure_cookies="1"
        csrf_origins="BUMBLECD_CSRF_TRUSTED_ORIGINS=https://${DOMAIN}"
    fi

    if [ "${WEB_SETUP}" -eq 1 ]; then
        SETUP_TOKEN="$(openssl rand -hex 24 2>/dev/null || generate_secret)"
    fi
    if [ -n "${DATABASE_URL}" ]; then
        printf -v database_assignment "BUMBLECD_DATABASE_URL='%s'" "${DATABASE_URL}"
    fi

    (umask 077; cat >"${ENV_FILE}") <<EOF
# Generated by deploy/install.sh on ${STAMP}. Keep this file out of git and back it up safely.
BUMBLECD_SECRET_KEY=${secret}
BUMBLECD_SECRET_KEYS=${secret}
BUMBLECD_DEBUG=0
BUMBLECD_DOMAIN=${DOMAIN}
BUMBLECD_PUBLIC_IP=${PUBLIC_IP}
BUMBLECD_ALLOWED_HOSTS=${allowed}
${csrf_origins}
BUMBLECD_HTTP_PORT=${HTTP_BIND}
${BUMBLECD_SWARM_FIREWALL_CIDRS:+BUMBLECD_SWARM_FIREWALL_CIDRS="${BUMBLECD_SWARM_FIREWALL_CIDRS}"}
BUMBLECD_PROXY_NETWORK=${PROXY_NETWORK}
${IMAGE:+BUMBLECD_IMAGE=${IMAGE}}
${database_assignment}
# Set to 1 once TLS is in front. Cookies are marked Secure while this is 1.
BUMBLECD_SECURE_COOKIES=${secure_cookies}
BUMBLECD_CADDY_EDGE=1
BUMBLECD_SSL_REDIRECT=${BUMBLECD_SSL_REDIRECT:-0}
BUMBLECD_WEB_SETUP=${WEB_SETUP}
${SETUP_TOKEN:+BUMBLECD_SETUP_TOKEN=${SETUP_TOKEN}}
# Optional Prometheus scrape token (leave empty to disable /metrics).
BUMBLECD_METRICS_TOKEN=${BUMBLECD_METRICS_TOKEN:-}
EOF
    chmod 600 "${ENV_FILE}" 2>/dev/null || true
    step_done "created"
}

# --------------------------------------------------------------------------- #
# Pull, Start & Health Check
# --------------------------------------------------------------------------- #

pull_with_retry() {
    local attempt=1 max_attempts=5 delay=5
    until run_logged compose pull web worker; do
        if [ "${attempt}" -ge "${max_attempts}" ]; then
            return 1
        fi
        warn "Image pull failed (attempt ${attempt}/${max_attempts}); retrying in ${delay}s..."
        sleep "${delay}"
        attempt=$((attempt + 1))
        delay=$((delay * 2))
    done
}

start_control_plane() {
    step_start "Starting BumbleCD control plane"
    require_pinned_image
    verify_image

    if [ -n "${OFFLINE}" ]; then
        load_offline_image
        run_logged compose up -d --no-build --remove-orphans
    elif [ -n "${IMAGE}" ]; then
        pull_with_retry || die "Failed to pull ${IMAGE} after multiple attempts."
        run_logged compose up -d --no-build --remove-orphans
    else
        run_logged compose up -d --build --remove-orphans
    fi
    step_done "${IMAGE:-local build}"
}

wait_for_health() {
    step_start "Waiting for control plane readiness (/readyz)"
    local deadline=$((SECONDS + 180)) probe_host="${HTTP_BIND%:*}"
    case "${probe_host}" in
        "${HTTP_BIND}"|""|0.0.0.0) probe_host=127.0.0.1 ;;
    esac
    while [ "${SECONDS}" -lt "${deadline}" ]; do
        if curl -fsS --max-time 4 -H 'Host: localhost' -H 'X-Forwarded-Proto: https' \
            "http://${probe_host}:${HTTP_BIND##*:}/readyz" >/dev/null 2>&1; then
            step_done "healthy"
            return 0
        fi
        sleep 3
    done
    compose logs --tail 60 web >>"${LOG_FILE}" 2>&1 || true
    die "the control plane did not become healthy within three minutes."
}

configure_caddy() {
    step_start "Configuring Caddy TLS proxy for ${DOMAIN}"
    configure_host_firewall web 80/tcp 443/tcp
    if ! command -v caddy >/dev/null 2>&1; then
        case "${OS_TYPE}" in
            ubuntu|debian|raspbian)
                install_packages debian-keyring debian-archive-keyring apt-transport-https curl
                run_logged ${SUDO} sh -c 'curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg'
                run_logged ${SUDO} sh -c 'curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list'
                APT_UPDATED=0
                install_packages caddy
                ;;
            fedora|rhel|centos|rocky|almalinux)
                install_packages caddy || warn "Install Caddy manually and copy deploy/Caddyfile.example."
                ;;
            arch|archarm)
                install_packages caddy
                ;;
            *)
                warn "Automatic Caddy installation is not configured for '${OS_TYPE}'; install Caddy manually using deploy/Caddyfile.example."
                step_done "skipped"
                return 0
                ;;
        esac
    fi

    if command -v caddy >/dev/null 2>&1 && [ -f "${DEPLOY_DIR}/Caddyfile.example" ]; then
        run_logged ${SUDO} docker compose --env-file "${ENV_FILE}" \
            -f "${DEPLOY_DIR}/edge-caddy.yml" up -d
        local candidate backup=""
        candidate="$(mktemp)"
        sed -e "s/bumblecd\.example\.org/${DOMAIN}/g" \
            -e "s/127\.0\.0\.1:8000/127.0.0.1:${HTTP_BIND##*:}/g" \
            "${DEPLOY_DIR}/Caddyfile.example" >"${candidate}"
        ${SUDO} mkdir -p /etc/caddy /var/log/caddy
        if ! run_logged ${SUDO} caddy validate --config "${candidate}" --adapter caddyfile; then
            rm -f "${candidate}"
            die "could not validate the Caddy configuration."
        fi
        if [ -f /etc/caddy/Caddyfile ]; then
            backup="/etc/caddy/Caddyfile.bak-${STAMP}"
            ${SUDO} cp -p /etc/caddy/Caddyfile "${backup}"
        fi
        ${SUDO} install -m 0644 "${candidate}" /etc/caddy/Caddyfile
        rm -f "${candidate}"
        if command -v systemctl >/dev/null 2>&1; then
            if ! run_logged ${SUDO} systemctl enable --now caddy ||
               ! run_logged ${SUDO} systemctl reload caddy; then
                [ -z "${backup}" ] || ${SUDO} cp -p "${backup}" /etc/caddy/Caddyfile
                die "could not activate the Caddy configuration."
            fi
        fi
        local deadline=$((SECONDS + 180)) status
        while [ "${SECONDS}" -lt "${deadline}" ]; do
            status="$(curl --noproxy '*' -fsS --max-time 5 -o /dev/null -w '%{http_code}' \
                "https://${DOMAIN}/readyz" 2>>"${LOG_FILE}")" || status=
            if [ "${status}" = 200 ]; then
                CADDY_HTTPS_READY=1
                step_done "https://${DOMAIN} is ready"
                return 0
            fi
            sleep 5
        done
        ${SUDO} journalctl -u caddy -n 40 --no-pager >>"${LOG_FILE}" 2>&1 || true
        warn "HTTPS readiness could not be verified. Check DNS, cloud ingress and the host firewall on TCP 80/443. Caddy continues to retry certificate issuance. See ${LOG_FILE}."
        step_done "HTTPS verification pending"
    else
        step_done "manual setup needed"
    fi
}


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #

STEP_TOTAL=9

printf '\n  %sBumbleCD Installer%s\n' "${C_BOLD}" "${C_RESET}"
printf '  %sLog: %s%s\n\n' "${C_DIM}" "${LOG_FILE}" "${C_RESET}"

preflight_checks
migrate_legacy_env
select_dashboard_address
select_database
install_docker
configure_docker_daemon
if [ -z "${BUMBLECD_SWARM_FIREWALL_CIDRS:-}" ] && [ -f "${ENV_FILE}" ]; then
    BUMBLECD_SWARM_FIREWALL_CIDRS="$(sed -n 's/^BUMBLECD_SWARM_FIREWALL_CIDRS=//p' "${ENV_FILE}" | tail -n 1 | tr -d '"')"
fi
ensure_swarm
write_env
PROXY_NETWORK="$(sed -n 's/^BUMBLECD_PROXY_NETWORK=//p' "${ENV_FILE}" | tail -n 1)"
PROXY_NETWORK="${BUMBLECD_PROXY_NETWORK:-${PROXY_NETWORK:-paas_proxy}}"
if command -v systemctl >/dev/null 2>&1; then
    run_logged ${SUDO} bash "${DEPLOY_DIR}/upgrade-agent.sh" install ||
        warn "Could not enable one-click upgrades. See ${LOG_FILE}."
fi
start_control_plane
wait_for_health
configure_caddy

step_start "Synchronising cluster"
run_logged compose exec -T web python manage.py sync_cluster || warn "sync_cluster failed; run it again once the UI is reachable."
step_done

# --------------------------------------------------------------------------- #
# Summary
# --------------------------------------------------------------------------- #

PORT="${HTTP_BIND##*:}"
PRIVATE_IP="$(detect_advertise_addr || true)"

printf '\n  %sBumbleCD is running.%s\n\n' "${C_GREEN}${C_BOLD}" "${C_RESET}"
if [ -n "${DOMAIN}" ]; then
    if [ "${CADDY_HTTPS_READY}" -eq 0 ]; then
        printf '  Pending  https://%s/ (HTTPS readiness unverified)\n' "${DOMAIN}"
    else
        printf '  URL      https://%s/\n' "${DOMAIN}"
    fi
else
    printf '  Local    http://127.0.0.1:%s/\n' "${PORT}"
    if [ -n "${PUBLIC_IP}" ]; then
        printf '  Tunnel   ssh -L %s:127.0.0.1:%s root@%s\n' "${PORT}" "${PORT}" "${PUBLIC_IP}"
    fi
fi

if [ "${WEB_SETUP}" -eq 1 ]; then
    local_token="${SETUP_TOKEN:-$(sed -n 's/^BUMBLECD_SETUP_TOKEN=//p' "${ENV_FILE}" | tail -n 1)}"
    if [ -n "${DOMAIN}" ]; then
        printf '  Setup    https://%s/setup/\n' "${DOMAIN}"
        [ -z "${local_token}" ] || printf '  Setup token  %s\n' "${local_token}"
    else
        printf '  Setup    http://127.0.0.1:%s/setup/%s\n' "${PORT}" "${local_token:+?token=${local_token}}"
    fi
fi

cat <<EOF
  Logs     docker compose -f ${DEPLOY_DIR}/docker-compose.yml logs -f web
  Config   ${ENV_FILE}
  Backup   sudo bash ${DEPLOY_DIR}/backup.sh
  Upgrade  sudo bash ${DEPLOY_DIR}/upgrade.sh --latest
  Install  ${LOG_FILE}

Back up ${ENV_FILE} (especially BUMBLECD_SECRET_KEY) to a safe location outside this host.
EOF

if [ "${#UI_WARNINGS[@]}" -gt 0 ]; then
    printf '\nWarnings:\n'
    for w in "${UI_WARNINGS[@]}"; do
        printf '  ! %s\n' "${w}"
    done
fi
