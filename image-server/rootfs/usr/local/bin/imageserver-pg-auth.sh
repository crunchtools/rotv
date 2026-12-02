#!/bin/bash
# Postgres client authentication for the image server's bundled database
# (a2200, as rotv-pg-auth.sh does for the app, a2180). postgresql.service runs
# it before every start, so it also replaces what an existing data directory
# carries: initdb's default trusts every local and loopback connection, so no
# password was ever checked.
#
#   TCP (127.0.0.1, ::1): scram-sha-256 for every role. imageserver has a
#                         password (init-imageserver-db.sh); postgres has none,
#                         so it cannot log in over TCP at all.
#   unix socket:          postgres only, by peer, for root and postgres. That
#                         is the admin path: init-imageserver-db.sh and
#                         `podman exec ... psql -U postgres`.
set -euo pipefail
pgdata=${PGDATA:?PGDATA is not set}

write() {
  local f=$1 tmp
  tmp=$(mktemp "$f.XXXXXX")
  cat > "$tmp"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$f"
}

write "$pgdata/pg_hba.conf" <<'HBA'
# Written by /usr/local/bin/imageserver-pg-auth.sh on every start; edits here are lost.
# TYPE  DATABASE  USER      ADDRESS        METHOD
local   all       postgres                 peer map=imageserver-admin
host    all       all       127.0.0.1/32   scram-sha-256
host    all       all       ::1/128        scram-sha-256
HBA

write "$pgdata/pg_ident.conf" <<'IDENT'
# Written by /usr/local/bin/imageserver-pg-auth.sh on every start; edits here are lost.
# MAPNAME            SYSTEM-USERNAME  PG-USERNAME
imageserver-admin    root             postgres
imageserver-admin    postgres         postgres
IDENT
