# Roots of The Valley — single-stage build
# FROM crunchtools/rotv-base at its moving tag: the infrastructure layers are
# pre-baked there, and sdlc's parent poll rebuilds this image when it moves.

FROM quay.io/crunchtools/rotv-base:latest

LABEL maintainer="fatherlinux <scott.mccarty@crunchtools.com>"
LABEL description="Roots of The Valley - Cuyahoga Valley National Park destination explorer"

# Install Node.js and Playwright/Chromium system dependencies
# No RHSM needed — all packages in UBI + pgdg repos
# When using rotv-base, these are already installed (cache hit / no-op).
# npm is rotv-base's npm 11 in /usr/local, never RHEL's nodejs-npm, which bundles
# cross-spawn 7.0.6 (GHSA-ghv9-86vm-4v8m): the build stops if either is not so.
ENV NPM_CONFIG_PREFIX=/usr/local
RUN dnf install -y --setopt=install_weak_deps=False nodejs rsyslog \
    nspr nss alsa-lib atk cups-libs gtk3 \
    libXcomposite libXdamage libXrandr libxkbcommon \
    mesa-libgbm pango libdrm \
    libxshmfence libX11 libXext libXfixes \
    && dnf clean all \
    && test -x /usr/local/bin/npm \
    && test ! -e /usr/lib/node_modules_22/npm

# Install Playwright globally with Chromium (pinned to match backend/package.json)
RUN npm install -g playwright@1.65.1 && npx playwright install chromium

# Add PostgreSQL 17 + PostGIS from official pgdg repository
# RHSM registration provides RHEL BaseOS/AppStream (required for boost-serialization → SFCGAL → postgis35_17)
# EPEL provides additional PostGIS dependencies (hdf5, xerces-c)
# The same entitlement provides the virtual display for the headed Facebook
# browser: RHEL 10 has no Xvfb, so headless Weston (EPEL, needs CRB's turbojpeg)
# runs Xwayland (AppStream). See rootfs/etc/systemd/system/rotv-display.service.
# Register, install and unregister in one RUN with a trap so unregister+clean
# run on any exit (constitution II) — a failed dnf no longer skips unregister,
# and the test -x asserts PostgreSQL actually landed.
# PGDG publishes per RHEL minor and lags the base: UBI 10 is 10.3, PGDG stops
# at rhel-10.2 (404). The sed pins its repos to 10.2 until it catches up.
RUN --mount=type=secret,id=activation_key \
    --mount=type=secret,id=org_id <<'EOF'
set -euo pipefail
if [ -s /run/secrets/activation_key ] && [ -s /run/secrets/org_id ]; then
    subscription-manager register \
        --activationkey="$(cat /run/secrets/activation_key)" \
        --org="$(cat /run/secrets/org_id)"
    trap 'subscription-manager unregister || true; subscription-manager clean || true' EXIT
fi
dnf install -y https://dl.fedoraproject.org/pub/epel/epel-release-latest-10.noarch.rpm
dnf install -y https://download.postgresql.org/pub/repos/yum/reporpms/EL-10-x86_64/pgdg-redhat-repo-latest.noarch.rpm
sed -i 's/\$releasever_major\.\$releasever_minor/10.2/g' /etc/yum.repos.d/pgdg-redhat-all.repo
dnf install -y postgresql17-server postgresql17 postgis35_17
if [ -s /run/secrets/activation_key ] && [ -s /run/secrets/org_id ]; then
    dnf install -y --setopt=install_weak_deps=False \
        --enablerepo=codeready-builder-for-rhel-10-x86_64-rpms \
        weston xorg-x11-server-Xwayland
fi
test -x /usr/pgsql-17/bin/pg_ctl
dnf clean all
EOF

# Create symlinks for PostgreSQL commands
RUN ln -sf /usr/pgsql-17/bin/initdb /usr/local/bin/initdb && \
    ln -sf /usr/pgsql-17/bin/pg_ctl /usr/local/bin/pg_ctl && \
    ln -sf /usr/pgsql-17/bin/postgres /usr/local/bin/postgres && \
    ln -sf /usr/pgsql-17/bin/psql /usr/local/bin/psql && \
    ln -sf /usr/pgsql-17/bin/pg_isready /usr/local/bin/pg_isready

# PostgreSQL user (runs as uid 70 for pgdg compatibility)
RUN useradd -u 70 -m -s /bin/bash postgres || true

# PostgreSQL data directory (bind-mounted at runtime)
ENV PGDATA=/data/pgdata
RUN mkdir -p /data/pgdata && chown postgres:postgres /data/pgdata

# Environment
ENV NODE_ENV=development PORT=8080 STATIC_PATH=/app/public
# What `podman exec ... psql` and the in-image tests get: postgres over the unix
# socket, by peer as root. The services set their own PG*: the app connects as
# its own role over TCP with the password from /etc/rotv/environment (a2180).
ENV PGHOST=/run/postgresql PGPORT=5432 PGDATABASE=rotv PGUSER=postgres

WORKDIR /app

# Build frontend
# Fix: force NODE_ENV=production for the Vite build only — the global
# ENV NODE_ENV=development (set above, required by the backend at runtime)
# otherwise makes Vite emit a dev React bundle (jsxDEV + StrictMode
# double-mount, larger/slower). Scoped to this RUN so runtime env is unchanged. (#556)
COPY frontend/package*.json ./frontend/
RUN cd frontend && npm install
COPY frontend/ ./frontend/
RUN cd frontend && NODE_ENV=production npm run build

# Install backend dependencies
# BUILD_ENV=test includes devDependencies (vitest) for CI
ARG BUILD_ENV=production
COPY backend/package*.json ./
RUN if [ "$BUILD_ENV" = "test" ]; then npm install; else npm install --omit=dev; fi

# Copy backend code
COPY backend/ ./

# Move built frontend to public directory. Test builds keep the frontend
# source at /frontend so backend unit tests can import pure frontend utils
# (tests/*.unit.test.js -> ../../frontend/src/... matches the host layout).
RUN mv frontend/dist public && \
    if [ "$BUILD_ENV" = "test" ]; then mkdir -p /frontend && mv frontend/src /frontend/src; fi && \
    rm -rf frontend

# Copy systemd units and scripts
COPY rootfs/ /

# Make scripts executable and enable services
# rsyslog is installed and enabled explicitly rather than inherited. CI builds
# this image FROM quay.io/crunchtools/rotv-base, not directly from ubi10-core,
# so the enable symlink ubi10-core creates does not reliably reach the final
# image -- rotv shipped with the forwarding config present but rsyslog.service
# disabled, and so sent nothing to syslog.crunchtools.com (constitution XIII).
# The package must be installed above too: local dev builds default to
# ubi10-core, which does not ship rsyslog, so enabling alone broke ./run.sh build.
RUN chmod +x /usr/local/bin/rotv-init.sh /usr/local/bin/rotv-pg-auth.sh /usr/local/bin/rotv-db-roles.sh && \
    systemctl enable postgresql rotv-init rotv-backend rotv-display rsyslog umami

# Create directory for environment file
RUN mkdir -p /etc/rotv

EXPOSE 8080
EXPOSE 25

STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
