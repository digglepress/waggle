# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS buildx

ARG TARGETARCH
WORKDIR /src

# Override vulnerable go-archive and x/net versions in Buildx v0.39.1.
RUN git init \
    && git fetch --depth=1 https://github.com/docker/buildx.git 334b63fe2bb0f0e89a8fd067704a0d113f57ec25 \
    && git checkout --detach FETCH_HEAD \
    && go get github.com/moby/go-archive@v0.3.0 golang.org/x/net@v0.64.0 \
    && CGO_ENABLED=0 GOOS=linux GOARCH="${TARGETARCH}" go build -mod=mod -trimpath \
        -ldflags="-s -w -X github.com/docker/buildx/version.Version=v0.39.1 -X github.com/docker/buildx/version.Package=github.com/docker/buildx -X github.com/docker/buildx/version.Revision=334b63fe2bb0f0e89a8fd067704a0d113f57ec25" \
        -o /out/docker-buildx ./cmd/buildx

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    DJANGO_SETTINGS_MODULE=config.settings.prod

ARG TARGETARCH=amd64
ARG DOCKER_VERSION=29.10.2

RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends ca-certificates curl git postgresql-client tini \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge 2.41-12+deb13u6 \
    && rm -rf /var/lib/apt/lists/*

# Docker CLI + buildx. The control plane talks to the host daemon through the
# mounted socket; it never runs a daemon of its own.
RUN set -eux; \
    case "${TARGETARCH}" in \
        amd64) DOCKER_ARCH=x86_64 ;; \
        arm64) DOCKER_ARCH=aarch64 ;; \
        *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://download.docker.com/linux/static/stable/${DOCKER_ARCH}/docker-${DOCKER_VERSION}.tgz" -o /tmp/docker.tgz; \
    tar -xzf /tmp/docker.tgz -C /tmp; \
    install -m 0755 /tmp/docker/docker /usr/local/bin/docker; \
    rm -rf /tmp/docker /tmp/docker.tgz
COPY --from=buildx /out/docker-buildx /usr/libexec/docker/cli-plugins/docker-buildx

WORKDIR /app

COPY requirements.lock ./
RUN python -m pip install --no-cache-dir -r requirements.lock \
    && python -m pip check \
    && python -m pip uninstall -y pip

COPY . .
COPY --from=frontend /app/static/bumblecd-ui ./static/bumblecd-ui
RUN chmod +x deploy/entrypoint.sh

ARG BUMBLECD_VERSION=dev
ENV BUMBLECD_BUILD_VERSION=${BUMBLECD_VERSION}
LABEL org.opencontainers.image.title="BumbleCD" \
      org.opencontainers.image.description="Swarm-native deployment control plane" \
      org.opencontainers.image.version="${BUMBLECD_VERSION}" \
      org.opencontainers.image.licenses="Apache-2.0"

EXPOSE 8000

ENTRYPOINT ["/usr/bin/tini", "--", "/app/deploy/entrypoint.sh"]
CMD ["gunicorn", "config.wsgi:application", \
     "--bind", "0.0.0.0:8000", \
     "--workers", "2", \
     "--threads", "4", \
     "--worker-class", "gthread", \
     "--timeout", "120", \
     "--access-logfile", "-", \
     "--error-logfile", "-"]
