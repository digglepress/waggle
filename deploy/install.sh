#!/usr/bin/env bash
#
# Waggle one-click installer — run this on the machine that will be the Swarm manager.
#
#   curl -fsSL https://github.com/digglepress/waggle/releases/latest/download/install.sh | sudo bash
#
# With a custom domain + Caddy TLS:
#
#   curl -fsSL https://github.com/digglepress/waggle/releases/latest/download/install.sh \
#     | sudo bash -s -- --domain waggle.example.org --caddy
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
#   WAGGLE_REPO=digglepress/waggle   GitHub repository for release downloads
#   WAGGLE_INSTALL_DIR=/opt/waggle   installation directory for piped installs
#   WAGGLE_HTTP_PORT=127.0.0.1:8000  host publish address and port for the UI
#   WAGGLE_ALLOWED_HOSTS=localhost   Django ALLOWED_HOSTS (comma separated)
#   WAGGLE_SECURE_COOKIES=0          set to 1 once TLS terminates in front
#   WAGGLE_ADMIN_USER=admin
#   WAGGLE_ADMIN_PASSWORD=...        if unset, prompt, generate, or use --web-setup
#   WAGGLE_WEB_SETUP=0               set to 1 to claim the first admin via /setup/
#   WAGGLE_SWARM_ADVERTISE_ADDR=     address other nodes should use
#   WAGGLE_SWARM_FIREWALL_CIDRS=     space-separated IPv4 CIDRs for Swarm peers
#   WAGGLE_DOCKER_POOL_BASE=         optional Docker default-address-pool CIDR
#   WAGGLE_DOCKER_POOL_SIZE=24       optional Docker default-address-pool prefix size
#   WAGGLE_FORCE_DOCKER_RESTART=0    set to 1 to restart Docker even with running containers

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
        if [ "${WAGGLE_VERBOSE:-0}" = "1" ]; then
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

REPO="${WAGGLE_REPO:-digglepress/waggle}"
VERSION="${WAGGLE_VERSION:-}"
SOURCE=""
REF=""
IMAGE="${WAGGLE_IMAGE:-}"
OFFLINE="${WAGGLE_OFFLINE:-}"
DOMAIN="${WAGGLE_DOMAIN:-}"
INSTALL_CADDY="${WAGGLE_INSTALL_CADDY:-0}"
PUBLIC_BIND="${WAGGLE_PUBLIC:-0}"
CUSTOM_BIND="${WAGGLE_HTTP_PORT:-}"
WEB_SETUP="${WAGGLE_WEB_SETUP:-0}"
ASSUME_YES=0
RAW_ARGS=("$@")

usage() {
    cat <<'EOF'
Waggle self-hosting installer

Usage:
  One-click (latest release):
    curl -fsSL https://github.com/digglepress/waggle/releases/latest/download/install.sh | sudo bash

  From a checkout:
    sudo bash deploy/install.sh [options]

Options:
  --domain HOST        Configure WAGGLE_ALLOWED_HOSTS, CSRF origins, and Secure cookies for HOST
  --caddy              With --domain, install and configure Caddy as a TLS reverse proxy
  --public             Bind UI on 0.0.0.0:8000 and allow detected host IPs (use only behind firewall/TLS)
  --bind ADDR:PORT     Custom host bind address and port (default: 127.0.0.1:8000)
  --web-setup          Skip CLI admin creation and enable one-time browser onboarding at /setup/
  --version TAG        Install a specific release tag (e.g. v0.2.0) instead of latest
  --repo OWNER/REPO    GitHub repository for release downloads (default: digglepress/waggle)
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
        --domain) [ "$#" -ge 2 ] || die "--domain needs a hostname."; DOMAIN="$2"; shift 2 ;;
        --caddy) INSTALL_CADDY=1; shift ;;
        --public) PUBLIC_BIND=1; shift ;;
        --bind) [ "$#" -ge 2 ] || die "--bind needs ADDR:PORT."; CUSTOM_BIND="$2"; shift 2 ;;
        --web-setup) WEB_SETUP=1; shift ;;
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
    TARGET="${WAGGLE_INSTALL_DIR:-/opt/waggle}"
    case "${TARGET}" in /*) ;; *) die "WAGGLE_INSTALL_DIR must be an absolute path." ;; esac
    [ ! -e "${TARGET}" ] && [ ! -L "${TARGET}" ] ||
        die "${TARGET} already exists. Run its deploy/install.sh for an existing installation."
    install_packages git ca-certificates
    log "Fetching Waggle ${REF} into ${TARGET}"
    ${SUDO} git clone --depth 1 --branch "${REF}" -- "${SOURCE}" "${TARGET}"
    exec ${SUDO} env \
        ${IMAGE:+WAGGLE_IMAGE=${IMAGE}} \
        ${OFFLINE:+WAGGLE_OFFLINE=${OFFLINE}} \
        ${DOMAIN:+WAGGLE_DOMAIN=${DOMAIN}} \
        ${CUSTOM_BIND:+WAGGLE_HTTP_PORT=${CUSTOM_BIND}} \
        WAGGLE_INSTALL_CADDY="${INSTALL_CADDY}" \
        WAGGLE_PUBLIC="${PUBLIC_BIND}" \
        WAGGLE_WEB_SETUP="${WEB_SETUP}" \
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
    TARGET="${WAGGLE_INSTALL_DIR:-/opt/waggle}"
    case "${TARGET}" in /*) ;; *) die "WAGGLE_INSTALL_DIR must be an absolute path." ;; esac

    if [ -n "${VERSION}" ]; then
        RELEASE_BASE="https://github.com/${REPO}/releases/download/${VERSION}"
    else
        RELEASE_BASE="https://github.com/${REPO}/releases/latest/download"
    fi

    TMP_DIR="$(mktemp -d)"
    trap 'rm -rf "${TMP_DIR}"' EXIT

    log "Fetching Waggle release metadata from ${REPO}"
    curl -fsSL "${RELEASE_BASE}/waggle-release.env" -o "${TMP_DIR}/waggle-release.env" ||
        die "Could not download waggle-release.env from ${RELEASE_BASE}. Check --repo/--version or use --source."
    if curl -fsSL "${RELEASE_BASE}/waggle-release.env.sha256" -o "${TMP_DIR}/waggle-release.env.sha256" 2>/dev/null; then
        ( cd "${TMP_DIR}" && sha256sum -c waggle-release.env.sha256 >/dev/null ) ||
            die "waggle-release.env checksum verification failed."
    fi

    # Parse release metadata safely without executing arbitrary shell code.
    RELEASE_IMAGE="$(sed -n 's/^WAGGLE_IMAGE=//p' "${TMP_DIR}/waggle-release.env" | head -n 1)"
    RELEASE_DIGEST="$(sed -n 's/^WAGGLE_IMAGE_DIGEST=//p' "${TMP_DIR}/waggle-release.env" | head -n 1)"
    RELEASE_COSIGN_ID="$(sed -n 's/^WAGGLE_COSIGN_IDENTITY=//p' "${TMP_DIR}/waggle-release.env" | head -n 1)"
    RELEASE_COSIGN_ISSUER="$(sed -n 's/^WAGGLE_COSIGN_ISSUER=//p' "${TMP_DIR}/waggle-release.env" | head -n 1)"
    [ -n "${IMAGE}" ] || IMAGE="${RELEASE_IMAGE}"

    log "Fetching deployment bundle into ${TARGET}"
    curl -fsSL "${RELEASE_BASE}/waggle-deploy.tar.gz" -o "${TMP_DIR}/waggle-deploy.tar.gz" ||
        die "Could not download waggle-deploy.tar.gz from ${RELEASE_BASE}."
    if curl -fsSL "${RELEASE_BASE}/waggle-deploy.tar.gz.sha256" -o "${TMP_DIR}/waggle-deploy.tar.gz.sha256" 2>/dev/null; then
        ( cd "${TMP_DIR}" && sha256sum -c waggle-deploy.tar.gz.sha256 >/dev/null ) ||
            die "waggle-deploy.tar.gz checksum verification failed."
    fi

    ${SUDO} mkdir -p "${TARGET}"
    if [ -f "${TARGET}/deploy/.env" ]; then
        ${SUDO} cp -p "${TARGET}/deploy/.env" "${TMP_DIR}/.env.preserved"
    fi
    ${SUDO} tar --no-same-owner -xzf "${TMP_DIR}/waggle-deploy.tar.gz" -C "${TARGET}"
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
        WAGGLE_REPO="${REPO}" \
        ${IMAGE:+WAGGLE_IMAGE=${IMAGE}} \
        ${RELEASE_DIGEST:+WAGGLE_IMAGE_DIGEST=${RELEASE_DIGEST}} \
        ${RELEASE_COSIGN_ID:+WAGGLE_COSIGN_IDENTITY=${RELEASE_COSIGN_ID}} \
        ${RELEASE_COSIGN_ISSUER:+WAGGLE_COSIGN_ISSUER=${RELEASE_COSIGN_ISSUER}} \
        ${OFFLINE:+WAGGLE_OFFLINE=${OFFLINE}} \
        ${DOMAIN:+WAGGLE_DOMAIN=${DOMAIN}} \
        ${CUSTOM_BIND:+WAGGLE_HTTP_PORT=${CUSTOM_BIND}} \
        WAGGLE_INSTALL_CADDY="${INSTALL_CADDY}" \
        WAGGLE_PUBLIC="${PUBLIC_BIND}" \
        WAGGLE_WEB_SETUP="${WEB_SETUP}" \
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

if [ -n "${CUSTOM_BIND}" ]; then
    HTTP_BIND="${CUSTOM_BIND}"
elif [ "${PUBLIC_BIND}" -eq 1 ]; then
    HTTP_BIND="0.0.0.0:8000"
else
    HTTP_BIND="127.0.0.1:8000"
fi
PROXY_NETWORK="${WAGGLE_PROXY_NETWORK:-paas_proxy}"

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

    if [ -n "${WAGGLE_DOCKER_POOL_BASE:-}" ]; then
        local pool_size="${WAGGLE_DOCKER_POOL_SIZE:-24}"
        [[ "${pool_size}" =~ ^[0-9]+$ ]] && [ "${pool_size}" -ge 16 ] && [ "${pool_size}" -le 28 ] ||
            die "WAGGLE_DOCKER_POOL_SIZE must be an integer between 16 and 28."
        updated="$(${SUDO} jq -S --arg base "${WAGGLE_DOCKER_POOL_BASE}" --argjson size "${pool_size}" \
            '. * {"log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"}, "live-restore": false, "features": {"buildkit": true}, "default-address-pools": [{"base": $base, "size": $size}]}' \
            <<<"${current}")"
    else
        updated="$(${SUDO} jq -S \
            '. * {"log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"}, "live-restore": false, "features": {"buildkit": true}}' \
            <<<"${current}")"
    fi

    if [ "${updated}" = "${current}" ] &&
        [ "$(${SUDO} docker info --format '{{.LiveRestoreEnabled}}')" != "true" ]; then
        step_done "already configured"
        return
    fi

    running="$({ ${SUDO} docker ps -q 2>/dev/null || true; } | wc -l | tr -d ' ')"
    if [ "${running}" -gt 0 ] && [ "${WAGGLE_FORCE_DOCKER_RESTART:-0}" != "1" ]; then
        warn "Skipped updating ${daemon_json} because ${running} container(s) are running (set WAGGLE_FORCE_DOCKER_RESTART=1 to apply)."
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
            if [ "${WAGGLE_ALLOW_UNPINNED:-0}" != "1" ]; then
                die "release images must be pinned by digest (repo@sha256:…); set WAGGLE_ALLOW_UNPINNED=1 only for local testing."
            fi
            warn "installing an unpinned image: ${IMAGE}"
            ;;
    esac
}

verify_image() {
    [ -n "${IMAGE}" ] || return 0
    if [ -n "${WAGGLE_IMAGE_DIGEST:-}" ]; then
        local actual="${IMAGE##*@}"
        [ "${actual}" = "${WAGGLE_IMAGE_DIGEST}" ] ||
            die "image digest mismatch: expected ${WAGGLE_IMAGE_DIGEST}, got ${actual}."
    fi
    if [ -n "${OFFLINE}" ]; then
        if [ "${WAGGLE_REQUIRE_SIGNATURE:-0}" = "1" ]; then
            warn "offline install verifies the tarball checksum, not the registry signature; verify the digest before transfer."
        fi
        return 0
    fi
    if command -v cosign >/dev/null 2>&1; then
        if [ -n "${WAGGLE_COSIGN_IDENTITY:-}" ]; then
            run_logged cosign verify \
                --certificate-identity "${WAGGLE_COSIGN_IDENTITY}" \
                --certificate-oidc-issuer "${WAGGLE_COSIGN_ISSUER:-https://token.actions.githubusercontent.com}" \
                "${IMAGE}" ||
                die "the image signature did not verify."
        elif [ "${WAGGLE_REQUIRE_SIGNATURE:-0}" = "1" ]; then
            die "WAGGLE_REQUIRE_SIGNATURE=1 requires WAGGLE_COSIGN_IDENTITY."
        fi
    elif [ "${WAGGLE_REQUIRE_SIGNATURE:-0}" = "1" ]; then
        die "WAGGLE_REQUIRE_SIGNATURE=1 requires cosign on PATH."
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
    if [ -n "${WAGGLE_SWARM_ADVERTISE_ADDR:-}" ]; then
        echo "${WAGGLE_SWARM_ADVERTISE_ADDR}"
        return
    fi
    ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}'
}

configure_host_firewall() {
    local firewall
    firewall="$(${SUDO} env WAGGLE_SWARM_FIREWALL_CIDRS="${WAGGLE_SWARM_FIREWALL_CIDRS:-}" \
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
            die "Docker live-restore is still enabled. Swarm requires it to be disabled. If the installer skipped the Docker restart because containers are running, stop them or rerun with WAGGLE_FORCE_DOCKER_RESTART=1 when a restart is safe. Remove any --live-restore flag from the Docker service configuration."
        fi
        addr="$(detect_advertise_addr)"
        [ -n "${addr}" ] || die "cannot determine the advertise address; set WAGGLE_SWARM_ADVERTISE_ADDR."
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

detect_host_ips() {
    local priv pub
    priv="$(detect_advertise_addr || true)"
    pub="$(curl -4fsS --max-time 3 https://ifconfig.io 2>/dev/null || true)"
    printf '%s\n%s\n' "${priv}" "${pub}" | awk 'NF && !seen[$0]++' | paste -sd, -
}

SETUP_TOKEN=""

write_env() {
    step_start "Configuring environment (${ENV_FILE})"
    local allowed="${WAGGLE_ALLOWED_HOSTS:-localhost}"

    if [ -n "${DOMAIN}" ]; then
        case ",${allowed}," in
            *",${DOMAIN},"*) ;;
            *) allowed="${DOMAIN},${allowed}" ;;
        esac
    fi
    if [ "${PUBLIC_BIND}" -eq 1 ]; then
        local detected_ips
        detected_ips="$(detect_host_ips || true)"
        if [ -n "${detected_ips}" ]; then
            allowed="${allowed},${detected_ips}"
        fi
    fi
    if [ "${allowed}" != "*" ]; then
        case ",${allowed}," in
            *",127.0.0.1,"*) ;;
            *) allowed="${allowed},127.0.0.1,localhost" ;;
        esac
    fi

    if [ -f "${ENV_FILE}" ]; then
        ${SUDO} cp -p "${ENV_FILE}" "${ENV_FILE}.bak-${STAMP}"
        ${SUDO} chmod 600 "${ENV_FILE}.bak-${STAMP}"
        merge_missing_env_defaults

        if [ -z "${CUSTOM_BIND}" ] && [ "${PUBLIC_BIND}" -eq 0 ]; then
            local saved_bind
            saved_bind="$(sed -n 's/^WAGGLE_HTTP_PORT=//p' "${ENV_FILE}" | tail -n 1)"
            HTTP_BIND="${saved_bind:-${HTTP_BIND}}"
        else
            set_env_value WAGGLE_HTTP_PORT "${HTTP_BIND}"
        fi
        [ -z "${IMAGE}" ] || set_env_value WAGGLE_IMAGE "${IMAGE}"
        [ -z "${WAGGLE_SWARM_FIREWALL_CIDRS:-}" ] ||
            set_env_value WAGGLE_SWARM_FIREWALL_CIDRS "${WAGGLE_SWARM_FIREWALL_CIDRS}"
        if [ -n "${DOMAIN}" ]; then
            set_env_value WAGGLE_ALLOWED_HOSTS "${allowed}"
            set_env_value WAGGLE_CSRF_TRUSTED_ORIGINS "https://${DOMAIN}"
            set_env_value WAGGLE_SECURE_COOKIES "1"
            if [ "${INSTALL_CADDY}" -eq 1 ]; then
                set_env_value WAGGLE_CADDY_EDGE "1"
            fi
        elif [ "${PUBLIC_BIND}" -eq 1 ]; then
            set_env_value WAGGLE_ALLOWED_HOSTS "${allowed}"
        fi
        step_done "preserved & updated"
        return
    fi

    local secret secure_cookies csrf_origins=""
    secret="$(generate_secret)"
    secure_cookies="${WAGGLE_SECURE_COOKIES:-0}"
    if [ -n "${DOMAIN}" ]; then
        secure_cookies="1"
        csrf_origins="WAGGLE_CSRF_TRUSTED_ORIGINS=https://${DOMAIN}"
    fi

    if [ "${WEB_SETUP}" -eq 1 ]; then
        SETUP_TOKEN="$(openssl rand -hex 24 2>/dev/null || generate_secret)"
    fi

    (umask 077; cat >"${ENV_FILE}") <<EOF
# Generated by deploy/install.sh on ${STAMP}. Keep this file out of git and back it up safely.
WAGGLE_SECRET_KEY=${secret}
WAGGLE_SECRET_KEYS=${secret}
WAGGLE_DEBUG=0
WAGGLE_ALLOWED_HOSTS=${allowed}
${csrf_origins}
WAGGLE_HTTP_PORT=${HTTP_BIND}
${WAGGLE_SWARM_FIREWALL_CIDRS:+WAGGLE_SWARM_FIREWALL_CIDRS="${WAGGLE_SWARM_FIREWALL_CIDRS}"}
WAGGLE_PROXY_NETWORK=${PROXY_NETWORK}
${IMAGE:+WAGGLE_IMAGE=${IMAGE}}
# Set to 1 once TLS is in front. Cookies are marked Secure while this is 1.
WAGGLE_SECURE_COOKIES=${secure_cookies}
WAGGLE_CADDY_EDGE=${INSTALL_CADDY}
WAGGLE_SSL_REDIRECT=${WAGGLE_SSL_REDIRECT:-0}
WAGGLE_WEB_SETUP=${WEB_SETUP}
${SETUP_TOKEN:+WAGGLE_SETUP_TOKEN=${SETUP_TOKEN}}
# Optional Prometheus scrape token (leave empty to disable /metrics).
WAGGLE_METRICS_TOKEN=${WAGGLE_METRICS_TOKEN:-}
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
    step_start "Starting Waggle control plane"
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
    [ -n "${DOMAIN}" ] && [ "${INSTALL_CADDY}" -eq 1 ] || return 0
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
        sed -e "s/waggle\.example\.org/${DOMAIN}/g" \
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

create_admin() {
    if [ "${WEB_SETUP}" -eq 1 ]; then
        return 0
    fi
    local user="${WAGGLE_ADMIN_USER:-admin}"
    local password="${WAGGLE_ADMIN_PASSWORD:-}"

    if [ -z "${password}" ]; then
        if [ -t 0 ] && [ "${ASSUME_YES}" -eq 0 ]; then
            printf 'Admin username [%s]: ' "${user}"
            read -r answer
            user="${answer:-$user}"
            printf 'Admin password: '
            read -rs password
            printf '\n'
        else
            compose exec -T web python manage.py create_admin --generate --username "${user}"
            return
        fi
    fi

    [ -n "${password}" ] || die "an empty admin password is not allowed."

    compose exec -T -e "WAGGLE_ADMIN_USER=${user}" -e "WAGGLE_ADMIN_PASSWORD=${password}" \
        web python manage.py create_admin
}

# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #

if [ -n "${DOMAIN}" ] && [ "${INSTALL_CADDY}" -eq 1 ]; then
    STEP_TOTAL=9
fi

printf '\n  %sWaggle Installer%s\n' "${C_BOLD}" "${C_RESET}"
printf '  %sLog: %s%s\n\n' "${C_DIM}" "${LOG_FILE}" "${C_RESET}"

preflight_checks
install_docker
configure_docker_daemon
if [ -z "${WAGGLE_SWARM_FIREWALL_CIDRS:-}" ] && [ -f "${ENV_FILE}" ]; then
    WAGGLE_SWARM_FIREWALL_CIDRS="$(sed -n 's/^WAGGLE_SWARM_FIREWALL_CIDRS=//p' "${ENV_FILE}" | tail -n 1 | tr -d '"')"
fi
ensure_swarm
write_env
PROXY_NETWORK="$(sed -n 's/^WAGGLE_PROXY_NETWORK=//p' "${ENV_FILE}" | tail -n 1)"
PROXY_NETWORK="${WAGGLE_PROXY_NETWORK:-${PROXY_NETWORK:-paas_proxy}}"
if command -v systemctl >/dev/null 2>&1; then
    run_logged ${SUDO} bash "${DEPLOY_DIR}/upgrade-agent.sh" install ||
        warn "Could not enable one-click upgrades. See ${LOG_FILE}."
fi
start_control_plane
wait_for_health
configure_caddy

step_start "Finalising administrator & cluster sync"
create_admin
run_logged compose exec -T web python manage.py sync_cluster || warn "sync_cluster failed; run it again once the UI is reachable."
step_done

# --------------------------------------------------------------------------- #
# Summary
# --------------------------------------------------------------------------- #

PORT="${HTTP_BIND##*:}"
PRIVATE_IP="$(detect_advertise_addr || true)"
PUBLIC_IP="$(curl -4fsS --max-time 3 https://ifconfig.io 2>/dev/null || true)"

printf '\n  %sWaggle is running.%s\n\n' "${C_GREEN}${C_BOLD}" "${C_RESET}"
if [ -n "${DOMAIN}" ]; then
    if [ "${INSTALL_CADDY}" -eq 1 ] && [ "${CADDY_HTTPS_READY}" -eq 0 ]; then
        printf '  Pending  https://%s/ (HTTPS readiness unverified)\n' "${DOMAIN}"
    else
        printf '  URL      https://%s/\n' "${DOMAIN}"
    fi
elif [ "${PUBLIC_BIND}" -eq 1 ] && [ -n "${PUBLIC_IP}" ]; then
    printf '  Public   http://%s:%s/\n' "${PUBLIC_IP}" "${PORT}"
    [ -z "${PRIVATE_IP}" ] || printf '  Private  http://%s:%s/\n' "${PRIVATE_IP}" "${PORT}"
else
    printf '  Local    http://127.0.0.1:%s/\n' "${PORT}"
    if [ -n "${PUBLIC_IP}" ]; then
        printf '  Tunnel   ssh -L %s:127.0.0.1:%s root@%s\n' "${PORT}" "${PORT}" "${PUBLIC_IP}"
    fi
fi

if [ "${WEB_SETUP}" -eq 1 ]; then
    local_token="${SETUP_TOKEN:-$(sed -n 's/^WAGGLE_SETUP_TOKEN=//p' "${ENV_FILE}" | tail -n 1)}"
    if [ -n "${DOMAIN}" ]; then
        printf '  Setup    https://%s/setup/%s\n' "${DOMAIN}" "${local_token:+?token=${local_token}}"
    elif [ "${PUBLIC_BIND}" -eq 1 ] && [ -n "${PUBLIC_IP}" ]; then
        printf '  Setup    http://%s:%s/setup/%s\n' "${PUBLIC_IP}" "${PORT}" "${local_token:+?token=${local_token}}"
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

Back up ${ENV_FILE} (especially WAGGLE_SECRET_KEY) to a safe location outside this host.
EOF

if [ "${#UI_WARNINGS[@]}" -gt 0 ]; then
    printf '\nWarnings:\n'
    for w in "${UI_WARNINGS[@]}"; do
        printf '  ! %s\n' "${w}"
    done
fi
