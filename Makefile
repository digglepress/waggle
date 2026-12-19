# BumbleCD Makefile
# ===============
# Django control plane + Huey worker for Docker Swarm.
# Run `make` or `make help` to list every target.
#
# Override the interpreter when needed, e.g.:
#   make PYTHON=.venv/Scripts/python.exe migrate
#   make PYTHON=.venv/bin/python migrate

PYTHON ?= python
PIP ?= $(PYTHON) -m pip
MANAGE ?= $(PYTHON) manage.py
RUFF ?= $(PYTHON) -m ruff
HUEY_CONSUMER ?= $(PYTHON) -m huey.bin.huey_consumer
DJANGO_SETTINGS_MODULE ?= config.settings.dev
export DJANGO_SETTINGS_MODULE

TEST_APP ?= tests
LINT_PATHS ?= apps config orchestrator provisioning tests manage.py
ARGS ?=
IMAGE ?= bumblecd:dev
COMPOSE ?= docker compose -f deploy/docker-compose.yml
BACKUP_FILE ?= backup/bumblecd-$(shell date +%Y%m%d-%H%M%S).sqlite3
RESTORE_FROM ?=
RESTORE_DIR ?=

.DEFAULT_GOAL := help

.PHONY: help env venv install install-dev install-lock \
	run run-inline worker manage shell check collectstatic sync-cluster adopt-workers \
	migrate migrations check-migrations superuser create-admin create-api-token exec-app \
	backup restore \
	lint lint-fix scripts-check scripts-lint audit check-prod check-deploy test ci \
	image up down ps logs compose-config lab upgrade volume-backup clean

help: ## Show this help
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z0-9_-]+:.*?## / {printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

# ==============================================================================
# Setup
# ==============================================================================

env: ## Create .env from .env.example if it does not exist
	@test -f .env || cp .env.example .env
	@echo "Environment file ready: .env"

venv: ## Create a local virtual environment in .venv
	$(PYTHON) -m venv .venv

install: ## Install runtime dependencies
	$(PIP) install -r requirements.txt

install-dev: ## Install development dependencies (includes runtime)
	$(PIP) install -r requirements-dev.txt

install-lock: ## Install the pinned runtime dependencies used by the container image
	$(PIP) install -r requirements.lock

# ==============================================================================
# Development
# ==============================================================================

run: ## Start the Django development server on 127.0.0.1:8000
	$(MANAGE) runserver

run-inline: ## Start Django with Huey tasks running inline (no worker process)
	BUMBLECD_HUEY_IMMEDIATE=1 $(MANAGE) runserver

worker: ## Start the Huey consumer (bootstrap and deployment tasks)
	$(HUEY_CONSUMER) config.worker.huey -w 2 -k thread

manage: ## Run an arbitrary manage.py command: make manage ARGS="showmigrations"
	$(MANAGE) $(ARGS)

shell: ## Open the Django shell
	$(MANAGE) shell

check: ## Run Django system checks with development settings
	$(MANAGE) check

collectstatic: ## Collect static files for production
	$(MANAGE) collectstatic --noinput

sync-cluster: ## Reconcile servers in the database with the Docker Swarm
	$(MANAGE) sync_cluster

adopt-workers: ## Adopt existing Swarm worker nodes into BumbleCD
	$(MANAGE) adopt_workers

# ==============================================================================
# Database and administration
# ==============================================================================

migrate: ## Apply database migrations
	$(MANAGE) migrate

migrations: ## Generate new migrations for BumbleCD apps
	$(MANAGE) makemigrations

check-migrations: ## Fail if model changes have no committed migration
	$(MANAGE) makemigrations --check --dry-run

superuser: ## Create a Django superuser interactively
	$(MANAGE) createsuperuser

create-admin: ## Create the BumbleCD admin with a generated one-time password
	$(MANAGE) create_admin --generate

create-api-token: ## Issue/list/revoke API tokens: make create-api-token ARGS="--name ci --scope deploy"
	$(MANAGE) create_api_token $(ARGS)

exec-app: ## Locate or exec into an app container: make exec-app ARGS="--locate my-app"
	$(MANAGE) exec_app $(ARGS)

backup: ## Back up the SQLite database (override with BACKUP_FILE=path)
	@mkdir -p $(dir $(BACKUP_FILE))
	$(MANAGE) backup_data $(BACKUP_FILE)

restore: ## Restore into a new data dir: make restore RESTORE_FROM=... RESTORE_DIR=...
	@test -n "$(RESTORE_FROM)" -a -n "$(RESTORE_DIR)" || \
		{ echo "Set RESTORE_FROM and RESTORE_DIR." >&2; exit 2; }
	$(MANAGE) restore_data "$(RESTORE_FROM)" --data-dir "$(RESTORE_DIR)"

# ==============================================================================
# Quality
# ==============================================================================

lint: ## Run Ruff over the project
	$(RUFF) check $(LINT_PATHS)

lint-fix: ## Run Ruff and apply safe fixes
	$(RUFF) check --fix $(LINT_PATHS)

scripts-check: ## Syntax-check the deployment shell scripts
	bash -n deploy/install.sh
	bash -n deploy/upgrade.sh
	bash -n deploy/backup.sh
	bash -n deploy/lab.sh
	sh -n apps/deployments/terminal-guard.sh

scripts-lint: ## ShellCheck the deployment shell scripts
	shellcheck -S error deploy/install.sh deploy/upgrade.sh deploy/backup.sh deploy/lab.sh

audit: ## Audit pinned runtime dependencies (requires pip-audit)
	$(PYTHON) -m pip_audit --requirement requirements.lock

check-prod: ## Verify production settings reject an insecure configuration
	@if env -u BUMBLECD_SECRET_KEY -u BUMBLECD_ALLOWED_HOSTS \
		DJANGO_SETTINGS_MODULE=config.settings.prod $(MANAGE) check >/dev/null 2>&1; then \
		echo "error: prod settings accepted an insecure configuration" >&2; \
		exit 1; \
	fi
	@echo "prod settings fail closed without a secret key and allowed hosts."

check-deploy: ## Run Django deployment checks with production settings
	BUMBLECD_SECRET_KEY="$${BUMBLECD_SECRET_KEY:-make-only-secret-key-that-is-at-least-32-chars}" \
	BUMBLECD_ALLOWED_HOSTS="$${BUMBLECD_ALLOWED_HOSTS:-bumblecd.example.org}" \
	DJANGO_SETTINGS_MODULE=config.settings.prod $(MANAGE) check --deploy

test: ## Run the test suite (override with TEST_APP=path.to.tests)
	$(MANAGE) test $(TEST_APP) -v 2

ci: lint scripts-check check check-prod check-deploy check-migrations test ## Run the core CI checks locally
	@echo "All CI checks complete."

# ==============================================================================
# Docker image and deployment
# ==============================================================================

image: ## Build the BumbleCD container image (override with IMAGE=repo:tag)
	docker build -f deploy/Dockerfile -t $(IMAGE) .

up: ## Start the control plane with docker compose (needs deploy/.env)
	@test -f deploy/.env || \
		{ echo "error: create deploy/.env from deploy/.env.example first" >&2; exit 2; }
	$(COMPOSE) up -d --build

down: ## Stop the control plane
	$(COMPOSE) down

ps: ## Show control plane containers
	$(COMPOSE) ps

logs: ## Follow control plane logs
	$(COMPOSE) logs -f

compose-config: ## Validate the deploy compose file
	@test -f deploy/.env || \
		{ echo "error: create deploy/.env from deploy/.env.example first" >&2; exit 2; }
	$(COMPOSE) config --quiet

lab: ## Start the three-node Docker Swarm lab (deploy/lab.sh)
	bash deploy/lab.sh

upgrade: ## Upgrade a deployed instance: make upgrade ARGS="--image repo@sha256:..."
	bash deploy/upgrade.sh $(ARGS)

volume-backup: ## Back up/restore a volume: make volume-backup ARGS="backup VOLUME DIR"
	bash deploy/volume-backup.sh $(ARGS)

# ==============================================================================
# Cleanup
# ==============================================================================

clean: ## Remove Python, test and build caches (leaves .venv and data intact)
	find . -path ./.venv -prune -o -type d -name __pycache__ -prune -exec rm -rf {} +
	rm -rf .ruff_cache .pytest_cache .mypy_cache .coverage htmlcov staticfiles build dist
