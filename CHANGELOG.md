# Changelog

This log follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Dates for published 1.x releases use GitHub's publication date in UTC.
See the [README](README.md) for installation, upgrades and usage.

## [Unreleased]

### Changed

- Waggle is now **BumbleCD**. The repository has moved to
  [digglepress/bumble-cd](https://github.com/digglepress/bumble-cd).
  New releases use the `ghcr.io/digglepress/bumblecd` image and
  `bumblecd-release.env` and `bumblecd-deploy.tar.gz` assets.

### Added

- Continuous reconciliation compares running Swarm services with their last
  successful deployment. Choose **Automatic**, **Monitor only** or **Paused**,
  inspect cluster events and retry recovery after fixing the cause of a failure.
- HTTP, HTTPS, TCP and command probes for startup, readiness and liveness.
  Readiness controls which replicas receive traffic through the BumbleCD edge.
- Private environment networks, short service DNS names, placement labels,
  reservations, replica spreading, per-node limits and environment quotas.
- Node and service monitoring with six hours of history, plus CPU and
  memory-based autoscaling for eligible stateless services.
- One-off and scheduled jobs with UTC cron schedules, timeouts, cancellation,
  run history and encrypted output. Global workloads and recreate-on-deploy
  are available for services that need different rollout behaviour.
- Owner tools for versioned shared settings and secrets, retained volumes,
  snapshots, restores and migration between nodes.
- Multi-service YAML plans with optional Git sync, plus manual canary and
  blue-green deployments with health and traffic checks.
- Optional [high-availability Compose overlay](deploy/ha.yml) for installations
  with external PostgreSQL, Redis and shared storage. An initial Kubernetes
  target supports internal image services through Stack plans.

### Upgrade notes

- Follow the [one-time installer refresh](README.md#control-plane-and-upgrades)
  on existing installations. Keep the original keys, data volumes and service
  names. New installations use `BUMBLECD_*` settings and `/opt/bumblecd`.
- Existing services start in **Monitor only**. Existing environments keep
  their shared network. Review dependencies and schedule downtime before
  moving an environment to a private overlay.
- Apply the matching migrations and refresh the web, worker and Traefik
  definitions together. The worker and edge need the shared route volume for
  startup and readiness routing. Update any separately installed SSH guard.
  See [cluster operations](README.md#cluster-operations).
- Kubernetes apply reports API acceptance. Verify pod readiness separately.
  Validate multi-manager failover and volume moves in staging before use.

## [1.0.39] - 2026-12-18

### Added

- Save a service as a versioned **Stack** with configurable fields, required
  inputs, member access and a history of revisions.
- Preview and apply a batch of up to 25 independent services across projects
  and environments. Choose whether to deploy immediately, follow each result
  and retry failed deployments from the Stack run.
- Open Stacks from the sidebar or **Add a resource**. Created services link
  back to their runs for authorized members.

## [1.0.38] - 2026-12-17

### Added

- Searchable **Add a resource** catalog with list and grid views, SILO and
  Garage object storage, plus Uptime Kuma, n8n, Grafana, Gitea and WordPress.
  Templates can use compatible databases in the same environment.
- Built-in managers for nine database engines and both object stores.
  Owners can assign individual resources to members alongside role permissions.
- Bucket-specific S3 backup connections over the private network. Logical
  databases can have separate backup schedules, destinations and restores.

### Changed

- Combined username and password on one branded sign-in form and removed
  obsolete dashboard assets.
- Updated the bundled Docker CLI and Buildx dependencies. Added disposable
  container checks for managed engines and service templates.

### Fixed

- Opening a link to a specific integration keeps that section in view while
  the other sections load.

## [1.0.37] - 2026-12-14

### Changed

- Moved dashboard navigation to React Router, expanded integration and browser
  tests, and added CI gates for feature branches, promotions and release tags.

## [1.0.36] - 2026-12-14

### Changed

- Git accounts, container registries, and S3 connections now share one
  **Integrations** page. Existing bookmarks open the corresponding section.
- The S3 connection forms use three columns on desktop, two on tablets,
  and one on phones.
- The new BumbleCD icon appears in the sidebar, on authentication screens,
  and in browser tabs.

### Fixed

- Only Owners can open or change Git OAuth client settings, including
  through direct URLs and the API.
- Git provider names remain visible on narrow screens.

## [1.0.35] - 2026-12-14

### Added

- Manage S3-compatible storage connections and choose a backup destination
  for each database. Restores can fetch a missing local archive from S3.
- Schedule hourly, daily, or weekly backups of BumbleCD's own database from
  the control plane. Keep archives on the manager and optionally copy them to S3.

### Changed

- Select a Git connection, repository, and branch in one row. Repository
  and branch lists load automatically. Select **Load more** in the repository
  list to fetch the next page.
- Service forms now have collapsible sections with Service configuration
  open by default. Docker settings are grouped separately, and submodule
  connections have their own row.

## [1.0.34] - 2026-12-14

### Changed

- Aligned Mantine controls and grouped the environment variable view selector
  and add action on the same row.

## [1.0.33] - 2026-12-13

### Fixed

- Clear stale repositories, branches, and revisions when switching Git
  connections so private repository choices cannot leak between providers.
- Prevent environment-variable editor inputs from crashing the React panel by
  capturing browser event values before asynchronous state updates.
- Keep the end-to-end management checks aligned with the React team-access
  heading and environment-variable modal workflow.

## [1.0.32] - 2026-12-13

### Added

- Granular team roles and per-member permission overrides with an owner role
  created during setup.
- Structured environment-variable management with encrypted values, bulk paste
  parsing, and build/runtime scope controls.
- Git repository and branch pickers for connected providers, with `HEAD`
  resolving to the latest commit on the selected branch at deployment time.

### Changed

- Service creation and volume forms use responsive three-column input layouts.
- Management-panel inputs now include descriptions and contextual guidance.
- Swarm secret configuration was removed from service management and deployment
  specifications.

### Fixed

- Added the migration needed to remove legacy stored Swarm secret names without
  affecting existing application data.

## [1.0.31] - 2026-12-13

### Security

- Update Django to 5.2.20 to include the upstream fix for CVE-2026-132092.

## [1.0.30] - 2026-12-13 (tag only)

### Added

- Recent projects, services, and databases on the dashboard, with direct links
  to each resource.

### Changed

- React is now the only supported management interface; legacy server-rendered
  management templates and their Cotton dependency are no longer shipped.
- Dashboard resource cards use a compact two-row layout so short sections do
  not leave large empty gaps beside longer lists.

## [1.0.29] - 2026-12-13 (tag only)

### Changed

- Extended the default React experience to account and workspace routes,
  including password changes.

## [1.0.28] - 2026-12-10

### Added

- Load repositories automatically when a Git connection is selected.

## [1.0.27] - 2026-12-10

### Changed

- Separated health checks, volumes and environment variables into sections
  during service creation and dedicated tabs for later changes.

## [1.0.26] - 2026-12-10

### Changed

- Refined dashboard layouts, management pages and interactive controls.

## [1.0.25] - 2026-12-10

### Changed

- Applied a shared visual style across the management interface.

## [1.0.24] - 2026-12-10

### Changed

- Redesigned the dashboard and authentication screens.

## [1.0.23] - 2026-12-10

### Fixed

- Fixed blank React pages caused by loading split bundles from production
  static storage.

## [1.0.22] - 2026-12-10

### Changed

- Made React the default dashboard.

## [1.0.21] - 2026-12-10

### Changed

- Updated Django REST Framework for the dashboard release.

## [1.0.20] - 2026-12-10

### Added

- Introduced an opt-in React dashboard and Django REST Framework API using
  existing Django sessions.

## [1.0.19] - 2026-12-10

### Added

- Added confirmed service deletion with optional volume cleanup.

## [1.0.18] - 2026-12-10

### Added

- Added service stop, restart, redeploy and uncached Git rebuild actions.

## [1.0.17] - 2026-12-10

### Changed

- Listed database templates directly on **Add a resource**.

## [1.0.16] - 2026-12-10

### Added

- Introduced managed database templates, persistent storage, logical backups
  and restore workflows.

## [1.0.15] - 2026-12-10

### Added

- Added an external PostgreSQL option during installation. SQLite remains
  the default for BumbleCD's own database.

## [1.0.14] - 2026-12-09

### Fixed

- Corrected multi-domain routing, supported per-domain ports and path
  prefixes, and improved verification of Swarm rollouts.

## [1.0.13] - 2026-12-09

### Changed

- Moved dashboard address, exposure and web memory settings into **Control
  plane**. Added per-server Docker memory controls and simplified onboarding.

## [1.0.12] - 2026-12-09

### Changed

- Added individual domain editing and automatic redeployment on changes.

## [1.0.11] - 2026-12-09

### Added

- Configured Caddy to route registered service domains automatically.

## [1.0.10] - 2026-12-09

### Security

- Required the Debian glibc security update in the runtime image.

## [1.0.9] - 2026-12-09

### Changed

- Replaced continuous runtime log streams with bounded snapshots.

## [1.0.8] - 2026-12-08

### Fixed

- Improved selection between Git accounts and retrieval of paginated repositories.

## [1.0.7] - 2026-12-08

### Changed

- Identified private GitHub repositories in the deployment picker.

## [1.0.6] - 2026-12-08

### Fixed

- Allowed the OAuth form redirects needed to connect Git accounts.

## [1.0.5] - 2026-12-08

### Added

- Added Docker build and runtime settings and resource controls for services.

## [1.0.4] - 2026-12-08

### Added

- Enabled Git OAuth client configuration from the dashboard.

## [1.0.3] - 2026-12-08

### Added

- Introduced OAuth connections for Git providers.

## [1.0.2] - 2026-12-08

### Added

- Added control-plane upgrades from the dashboard.

## [1.0.1] - 2026-12-08

### Changed

- Hardened host firewall and Docker configuration during Swarm setup.

## [1.0.0] - 2026-12-08

### Added

- Introduced the release installer and first-run browser setup.

### Changed

- Hardened the deployment image and bundled Buildx plugin.
- Deployment logs show node names and elapsed time during pulls and startup.
  The separate image pull timeout defaults to 1,800 seconds.
- Live domain links appear as **Open** actions on the service overview.

### Fixed

- Rollouts ignore tasks that Swarm is shutting down. After a slow image
  pull, startup receives its full convergence window.

## [0.2.0] - 2026-11-23

### Added

- Digest-pinned, cosign-signed release images and a release workflow with
  SBOM, provenance and a critical-vulnerability scan.
- `deploy/upgrade.sh`: pre-upgrade database backup, signature verification,
  health-gated rollout and automatic rollback to the previous image.
- `deploy/backup.sh`, systemd service and timer for scheduled, compressed,
  checksummed and optionally `age`-encrypted SQLite backups.
- Deployment convergence: a deployment only succeeds when the requested tasks
  are running. Existing services are rolled back automatically when a rollout
  does not converge.
- Fail-closed production settings, `manage.py check --deploy` in CI, a
  `SecurityHeadersMiddleware` with CSP, request IDs, JSON logging and
  `/readyz`.
- Audit log for deployments, rollbacks, service edits, domain and variable
  changes, team changes, server removal, SSH keys, terminal commands and file
  browsing.
- `BUMBLECD_SECRET_KEYS` key ring so encryption keys can be rotated without
  losing existing values.
- Cross-process operation locks for terminal and file-browser commands.
- Read-only control-plane containers with dropped capabilities,
  `no-new-privileges` and log rotation.
- Pinned runtime dependencies in `requirements.lock` and a digest-pinned base
  image.
- Scoped bearer-token API for listing services, reading deployment status,
  deploying and rolling back, plus a `create_api_token` management command.
- Offline installs from a checksummed image tarball and a reference Caddy
  configuration for control-plane TLS.
- `deploy/volume-backup.sh` for compressed, checksummed backup and verified
  restore of application volumes on the node that holds them.
- Core migrations for the audit log and API tokens.

### Changed

- The deployment success state is labelled **Deployed** instead of
  **Submitted to Swarm**. A new **Waiting for tasks** state covers the rollout.
- `STATIC_ROOT` moved under the data volume so the control plane can run with
  a read-only filesystem.
- `/healthz` no longer returns internal exception text.

### Fixed

- The default CSP blocked the inline theme bootstrap and toggle, the project
  view switch, and the server-removal confirmation. These are now external
  scripts, and the external font request was removed.
- The web UI is branded BumbleCD again; the theme preference uses a new storage
  key while still reading the previous one.
- The deployment page now updates its status badge when the log stream
  finishes.
- The dashboard counts running managed services instead of always showing
  zero.

### Security

- Production refuses to start with the development secret, a wildcard
  `ALLOWED_HOSTS`, or a too-short key.
- The installer writes the environment variables for secure cookies, HSTS
  and the optional SSL redirect.
- Docker and Compose installs default to verify-or-refuse for release images.

## 0.1.0 - 2026-11-22

The first milestone included Swarm orchestration, SSH provisioning, projects,
environments, services, builds, routing, logs, rollback, backups, team access,
volumes, health checks, domains, terminal and file browser.

[Unreleased]: https://github.com/digglepress/bumble-cd/compare/v1.0.39...development
[1.0.39]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.39
[1.0.38]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.38
[1.0.37]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.37
[1.0.36]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.36
[1.0.35]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.35
[1.0.34]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.34
[1.0.33]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.33
[1.0.32]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.32
[1.0.31]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.31
[1.0.30]: https://github.com/digglepress/bumble-cd/tree/v1.0.30
[1.0.29]: https://github.com/digglepress/bumble-cd/tree/v1.0.29
[1.0.28]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.28
[1.0.27]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.27
[1.0.26]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.26
[1.0.25]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.25
[1.0.24]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.24
[1.0.23]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.23
[1.0.22]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.22
[1.0.21]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.21
[1.0.20]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.20
[1.0.19]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.19
[1.0.18]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.18
[1.0.17]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.17
[1.0.16]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.16
[1.0.15]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.15
[1.0.14]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.14
[1.0.13]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.13
[1.0.12]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.12
[1.0.11]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.11
[1.0.10]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.10
[1.0.9]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.9
[1.0.8]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.8
[1.0.7]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.7
[1.0.6]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.6
[1.0.5]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.5
[1.0.4]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.4
[1.0.3]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.3
[1.0.2]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.2
[1.0.1]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.1
[1.0.0]: https://github.com/digglepress/bumble-cd/releases/tag/v1.0.0
[0.2.0]: https://github.com/digglepress/bumble-cd/tree/v0.2.0
