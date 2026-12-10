# Waggle Installation Guide

This guide covers self-hosting Waggle on a Linux Docker Swarm manager, upgrading an existing installation, running an air-gapped install, and starting the local three-node development lab.

For threat model and production hardening details, also read [SECURITY.md](SECURITY.md).

---

## 1. Prerequisites & System Requirements

### Hardware
- **Minimum (control plane only):** 1 vCPU, 1 GiB RAM, 10 GiB free disk space on `/`.
- **Recommended (with builds and workloads):** 2+ vCPU, 2–4 GiB RAM, 20+ GiB free disk space.

### Supported Operating Systems
The installer (`deploy/install.sh`) supports:
- **Debian / Ubuntu:** Ubuntu, Debian, Raspberry Pi OS, Pop!_OS, Linux Mint, Zorin (`apt-get`)
- **RHEL family:** Fedora, RHEL, CentOS, Rocky Linux, AlmaLinux, Oracle Linux, Amazon Linux 2023 (`dnf` / `yum`)
- **Arch family:** Arch Linux, Manjaro, EndeavourOS, CachyOS (`pacman`)
- **Others:** Alpine Linux (`apk`), SLES / openSUSE (`zypper`)

> [!WARNING]
> **Snap-packaged Docker is not supported.** If Docker was installed via `snap`, remove it (`sudo snap remove docker`) before running the installer. `install.sh` checks for snap Docker and aborts if present.

### Firewall & Ports
- **Control plane UI:** `127.0.0.1:8000` by default (accessed via SSH tunnel or a TLS reverse proxy such as Caddy).
- **Public web traffic (when using Caddy or Traefik):** `80/tcp`, `443/tcp`.
- **Docker Swarm (between manager and worker nodes only — restrict to your private network or node IPs):**
  - `2377/tcp` — Swarm cluster management
  - `7946/tcp` and `7946/udp` — node communication
  - `4789/udp` — VXLAN overlay network (`paas_proxy`)

---

## 2. One-Click Install (Linux Manager)

Run all commands below as `root` or a user with `sudo`.

### Standard Install (Localhost-Bound, SSH Tunnel Access)

```bash
curl -fsSL https://github.com/digglepress/waggle/releases/latest/download/install.sh | sudo bash
```

The installer verifies the release assets, prepares Docker Swarm, and starts Waggle and Caddy. It prompts for the dashboard hostname and offers the detected server public IPv4 address as the default. If a public address cannot be detected, it offers the manager address. On an existing install it offers the saved dashboard hostname. Use `--yes` to accept the default without a prompt.

On a fresh install, leave the database prompt blank to use the local SQLite database. To use an external PostgreSQL database, enter a URL such as `postgresql://waggle:password@db.example.org:5432/waggle?sslmode=require`. Use a dedicated database and an account that can run Django migrations. Percent-encode reserved characters in the credentials. With `--yes`, pass `WAGGLE_DATABASE_URL` in the installer's environment to select PostgreSQL. Existing installs keep their configured database. Switching databases requires a separate data migration. The background job queue stays in the local data volume.

For a public certificate, point a DNS name at the manager and allow inbound TCP ports 80 and 443. Caddy may serve IP addresses with a locally issued certificate, which requires clients to trust Caddy's local CA.

Open the HTTPS dashboard address printed by the installer. Waggle redirects to **Initial setup** until the first administrator is created. Enter the setup token printed by the installer and choose the username and password in the browser. `WAGGLE_WEB_SETUP=1` enables this flow.

Change the dashboard hostname, Docker port exposure, or web container memory under **Management → Control plane**. Applying settings briefly restarts the web container. Caddy remains the public HTTPS entrypoint, and the Docker port defaults to loopback. Direct port exposure is intended for networks protected by a firewall or external proxy. Set deployment timeouts, progress logging, and automatic rollback on the same page. These deployment policy changes take effect without restarting the control plane.

Set or clear a node’s combined Docker container memory limit under **Servers → server → Docker memory limit**. This uses a systemd slice on Linux hosts with Docker and cgroup v2. A remote node needs a pinned provisioning SSH key. Drain an existing remote node before setting its first limit if it has not been prepared for memory limits. Preparing it can restart Docker. For an existing manager, refresh the installer during a maintenance window so it can prepare Docker before you set the limit. The limit applies to Docker containers on the node, including the control plane on the manager. Lowering a limit reduces the memory available for all those containers.

---

## 3. Verifying Release Signatures (Optional / Recommended)

Release images are signed with [Sigstore cosign](https://docs.sigstore.dev/). To verify an image manually:

```bash
cosign verify \
  --certificate-identity https://github.com/digglepress/waggle/.github/workflows/release.yml@refs/tags/v0.2.0 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/digglepress/waggle@sha256:REPLACE_WITH_DIGEST
```

To make `install.sh` and `upgrade.sh` enforce signature verification automatically, install `cosign` on the manager and set `WAGGLE_REQUIRE_SIGNATURE=1` (and `WAGGLE_COSIGN_IDENTITY` if invoking manually).

---

## 4. Source Checkout & Air-Gapped Installs

### From a Git Checkout (Builds Locally)

```bash
git clone https://github.com/digglepress/waggle.git /opt/waggle
cd /opt/waggle
sudo bash deploy/install.sh
```

Or via `--source` and `--ref` over HTTPS:

```bash
curl -fsSL https://raw.githubusercontent.com/digglepress/waggle/v0.2.0/deploy/install.sh \
  | sudo bash -s -- --source https://github.com/digglepress/waggle.git --ref v0.2.0
```

### Air-Gapped / Offline Manager

On a connected host:

```bash
docker pull ghcr.io/digglepress/waggle@sha256:REPLACE_WITH_DIGEST
docker save -o waggle-image.tar ghcr.io/digglepress/waggle@sha256:REPLACE_WITH_DIGEST
sha256sum waggle-image.tar > waggle-image.tar.sha256
```

Transfer `waggle-image.tar`, `waggle-image.tar.sha256`, and the repository (or `waggle-deploy.tar.gz`) to the manager, then run:

```bash
sudo bash deploy/install.sh \
  --image ghcr.io/digglepress/waggle@sha256:REPLACE_WITH_DIGEST \
  --offline ./waggle-image.tar
```

---

## 5. Local 3-Node Development Lab

To test Waggle locally without a Linux VPS (uses three nested privileged Docker-in-Docker containers: one 1 GiB manager + two workers):

- **Linux / macOS:**

  ```bash
  bash deploy/lab.sh
  ```

- **Windows (PowerShell with Docker Desktop in Linux-container mode):**

  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File deploy/lab.ps1
  ```

Open <http://127.0.0.1:8088/login/> as `admin` and retrieve the generated password with:

```bash
docker exec waggle-lab-manager cat /var/lib/waggle-lab/admin-password
```

---

## 6. Post-Install Checklist

### 1. Back up `/opt/waggle/deploy/.env`
`deploy/.env` contains `WAGGLE_SECRET_KEY` (and `WAGGLE_SECRET_KEYS`), which encrypts stored SSH private keys, Git credentials, and service environment variables. Back it up outside the server.

### 2. Enable Automated Database Backups
Run an on-demand database backup:

```bash
sudo bash /opt/waggle/deploy/backup.sh
```

SQLite backups are snapshots. PostgreSQL backups are custom-format archives for `pg_restore`. The bundled `pg_dump` must be at least as new as your PostgreSQL server for manual backups and the automatic pre-upgrade backup to succeed.

Or enable the systemd timer (adjust paths in [waggle-backup.service](deploy/waggle-backup.service) if your install directory differs from `/opt/waggle`):

```bash
sudo install -m 0644 /opt/waggle/deploy/waggle-backup.service /opt/waggle/deploy/waggle-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now waggle-backup.timer
```

### 3. Add Worker Nodes
1. Ensure each worker is reachable over SSH with a key in `authorized_keys` and passwordless `sudo`.
2. In Waggle, open **SSH keys → Add key** and paste the private key.
3. Open **Servers → Add server**, enter the node address, SSH user, and role (`worker`).

### 4. Deploy Application Edge Routing (Traefik)
The installer starts Traefik on a loopback port and configures Caddy to serve application domains. Point each application's DNS at the manager, add its hostname in the service's **Domains** tab, and deploy. Traefik discovers the route from Swarm labels and Caddy obtains a certificate on the first HTTPS request. Public TCP ports 80 and 443 must reach Caddy.

For an existing Caddy installation, rerun the current release installer and accept the saved dashboard hostname to enable this integration. Redeploy service routes that previously used Traefik's TLS entrypoint so they use the HTTP entrypoint behind Caddy.

For installations that use Traefik as the public edge:

```bash
# HTTP only:
docker stack deploy -c /opt/waggle/deploy/edge.yml waggle-edge

# Or with Let's Encrypt ACME TLS:
export WAGGLE_ACME_EMAIL=operator@example.org
docker stack deploy -c /opt/waggle/deploy/edge.yml -c /opt/waggle/deploy/edge-acme.yml waggle-edge
```

Then set `WAGGLE_ROUTE_TLS=1` and `WAGGLE_TRAEFIK_CERT_RESOLVER=letsencrypt` in `/opt/waggle/deploy/.env` and recreate the control plane (`docker compose --env-file /opt/waggle/deploy/.env -f /opt/waggle/deploy/docker-compose.yml up -d --no-build`).

> [!NOTE]
> If Caddy is already listening on ports `80`/`443` on the same manager host, set `WAGGLE_EDGE_HTTP_PORT` / `WAGGLE_EDGE_HTTPS_PORT` to alternate ports for Traefik or proxy app domains through Caddy.

---

## 7. Upgrading & Automatic Rollback

Owners can open **Management → Control plane** and choose **Upgrade** when a newer, published image is available. The Linux installer enables the systemd upgrade service on supported hosts. Upgrades run on the manager and continue while the web container restarts.

If you installed Waggle before this feature shipped, run the release installer once with your existing install options, including your domain and proxy options. This refreshes the deployment bundle and enables the host service for later one-click upgrades. The image-only command below does not refresh an older Compose file or install the service.

For a CLI upgrade to the latest release:

```bash
sudo bash /opt/waggle/deploy/upgrade.sh --latest
```

Or upgrade to a specific tag or pinned image digest:

```bash
sudo bash /opt/waggle/deploy/upgrade.sh --version v0.2.0
sudo bash /opt/waggle/deploy/upgrade.sh --image ghcr.io/digglepress/waggle@sha256:REPLACE_WITH_DIGEST
```

`upgrade.sh` pulls the new images with retries, backs up the configured database and `.env`, merges defaults, and recreates `web` and `worker`. If startup or readiness fails, it rolls back to the previous image and environment. The database backup is retained for recovery. For the results of a browser-triggered upgrade, run `sudo journalctl -u waggle-upgrade.service -n 80` on the manager.

---

## 8. CLI Flags & Environment Reference

### Git OAuth connections

Open **Resources → Git Integrations** and choose **Add GitHub**, **Add GitLab**, or **Add Bitbucket**. On first use, a Waggle owner registers an OAuth app on GitHub or GitLab, or an OAuth consumer on Bitbucket Cloud, with the callback URL shown on the page. Enter the client ID and secret there, then select **Save and connect** to authorize the account. Later additions use the saved client and go directly to authorization.

GitHub OAuth apps request the `repo` scope for private repositories, which also grants write access on GitHub. GitLab requests `read_api` and `read_repository`. On Bitbucket, enable **Account: Read** and **Repositories: Read** on the consumer. Use a provider account with access limited to the repositories your Waggle operators should deploy.

Client secrets, access tokens, and refresh tokens are encrypted in the database. In **Connected accounts**, **Remove** clears that account's saved tokens from Waggle. Reconnect the same provider account to restore access for services that reference it. Existing environment-configured clients still work until an owner saves credentials for that provider on the page.

In **Resources → Registry Connections**, add a registry and its optional credentials and image namespace. In **New service → Git provider**, pick a connected account, a repository, a branch, and a **Build registry**. Each deploy resolves the branch to an immutable commit, pushes to the saved registry, and gives Swarm the credentials it needs to pull. Manual HTTPS connections with pinned commits remain available under Git Integrations.

Open **Docker settings** when creating or editing a service. Git services build from the repository root using `Dockerfile` by default. Set **Build directory** to build from a subdirectory, or **Dockerfile path** to use a different file relative to that directory. Both Git and registry services can override the command, entrypoint, container working directory, user, and init setting. Command and entrypoint accept quoted arguments or a JSON array. To run shell syntax explicitly, use an array such as `["sh", "-c", "echo ready && exec ./app"]`.

Set the service’s initial health check in the **Health checks** section during creation. After saving, use the service’s **Health checks** tab. Deploy the service to apply changes.

Add mounts in the **Volumes** section during creation or the service’s **Volumes** tab afterward. Named volumes retain their service-scoped names and can use a Docker volume driver. Bind mount paths must exist on every eligible Swarm node. Temporary memory mounts can have a size limit. Removing a mount edits the service configuration and leaves stored data intact.

Set runtime environment variables and attach existing Swarm secrets during creation or from **Environment Variables**. Waggle stores variable values encrypted. Swarm secrets are mounted as files in `/run/secrets`. Deploy the service after changing either setting.

### `deploy/install.sh` Flags

| Flag | Description |
| --- | --- |
| `--version TAG` | Installs a specific GitHub release tag (e.g. `v0.2.0`) instead of `latest`. |
| `--repo OWNER/REPO` | GitHub repository for release downloads (default `digglepress/waggle`). |
| `--image REF` | Digest-pinned container image (`repo@sha256:...`). |
| `--offline TARBALL` | Loads image from an offline `.tar` archive (requires `--image`). |
| `--source URL` | Clones a trusted HTTPS Git repository instead of downloading a release bundle. |
| `--ref REF` | Git tag or branch to clone (requires `--source`). |

### Key Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `WAGGLE_INSTALL_DIR` | `/opt/waggle` | Target directory for piped/source installs |
| `WAGGLE_REPO` | `digglepress/waggle` | GitHub repository for release assets |
| `WAGGLE_HTTP_PORT` | `127.0.0.1:8000` | Published host address/port for the control plane |
| `WAGGLE_ALLOWED_HOSTS` | `localhost,127.0.0.1` | Comma-separated allowed HTTP `Host` headers (`*` is rejected in prod) |
| `WAGGLE_SECURE_COOKIES` | `1` for installer-managed Caddy | Sets `Secure` on session and CSRF cookies |
| `WAGGLE_WEB_SETUP` | `1` | Enable `/setup/` while zero users exist |
| `WAGGLE_SWARM_ADVERTISE_ADDR` | auto-detected default route | IP address advertised to joining Swarm workers |
| `WAGGLE_DOCKER_POOL_BASE` | unset | Optional Docker `default-address-pools` CIDR base |
| `WAGGLE_DOCKER_POOL_SIZE` | `24` | Optional Docker `default-address-pools` prefix length (`16`–`28`) |
| `WAGGLE_FORCE_DOCKER_RESTART` | `0` | Set `1` to apply `daemon.json` changes even while containers run |
| `WAGGLE_SWARM_FIREWALL_CIDRS` | Private IPv4 ranges | Space-separated IPv4 CIDRs allowed to reach Swarm ports on the manager and added nodes |

The installer allows inbound TCP 80 and 443 in supported host firewalls and checks the HTTPS readiness endpoint. Point the domain at the manager and allow those ports in the cloud firewall. For node joins, allow TCP 2377, TCP/UDP 7946, and UDP 4789 between Swarm hosts in the cloud firewall.
| `WAGGLE_REQUIRE_SIGNATURE` | `0` | Set `1` to require `cosign` verification during install/upgrade |

---

## 9. Troubleshooting

- **Installer fails mid-run:** Check the timestamped log file under `/opt/waggle/logs/install-*.log` (the last 20 lines are printed automatically on failure).
- **Control plane logs:**
  ```bash
  docker compose --env-file /opt/waggle/deploy/.env -f /opt/waggle/deploy/docker-compose.yml logs -f web worker
  ```
- **Health / readiness check:**
  ```bash
  curl -fsS -H 'Host: localhost' -H 'X-Forwarded-Proto: https' http://127.0.0.1:8000/readyz
  ```
- **`DisallowedHost` error when opening by IP or hostname:** Add the exact hostname or IP to `WAGGLE_ALLOWED_HOSTS` in `/opt/waggle/deploy/.env` and recreate the containers:
  ```bash
  docker compose --env-file /opt/waggle/deploy/.env -f /opt/waggle/deploy/docker-compose.yml up -d --no-build
  ```
- **Local Swarm node missing from Servers UI:** Re-run cluster reconciliation:
  ```bash
  docker compose --env-file /opt/waggle/deploy/.env -f /opt/waggle/deploy/docker-compose.yml exec -T web python manage.py sync_cluster
  ```

### React dashboard

Release images include the React dashboard and use it by default. For local
development, run `npm ci` and `npm run build` in `frontend/` before starting
Django. Django serves the Vite bundle through staticfiles. Set
`WAGGLE_REACT_DASHBOARD=0` in the control-plane environment to use the Django
dashboard.

React covers database backups, runtime
variables and volumes, Git and registry integrations, server onboarding,
terminal and file access, deployment history, health checks, logs, service
creation and configuration, domain routing, and administrative screens.
Django keeps the OAuth browser handoff, authentication pages, streams,
and downloads.

Feature code imports branded components from `@/ui`, keeps Zod contracts near
the relevant feature or shared API client, and uses Zustand for shared UI
preferences. Browser API requests use the Django session and masked CSRF token.
Automation continues to use bearer tokens on `/api/v1/`.

Use `npm run lint`, `npm test`, and `npm run build` for frontend checks.
Run `npx playwright install chromium` and `npm run test:e2e` with the Django
virtual environment active for the browser smoke test. It uses a temporary
database and the fake orchestrator.
