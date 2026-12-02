#!/bin/bash
# Postgres client authentication for the bundled database (a2180), run by
# postgresql.service before every start, so it holds from the first connection
# and also replaces what an existing data directory carries (initdb's default
# trusts every local and loopback connection, so no password was ever checked).
#
#   TCP (127.0.0.1, ::1): scram-sha-256 for every role. The app's role has a
#                         password (rotv-db-roles.sh); postgres has none, so it
#                         cannot log in over TCP at all.
#   unix socket:          postgres only, by peer, for root and postgres. That
#                         is the admin path: rotv-init, CI and `podman exec psql`.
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
# Written by /usr/local/bin/rotv-pg-auth.sh on every start; edits here are lost.
# TYPE  DATABASE  USER      ADDRESS        METHOD
local   all       postgres                 peer map=rotv-admin
host    all       all       127.0.0.1/32   scram-sha-256
host    all       all       ::1/128        scram-sha-256
HBA

write "$pgdata/pg_ident.conf" <<'IDENT'
# Written by /usr/local/bin/rotv-pg-auth.sh on every start; edits here are lost.
# MAPNAME     SYSTEM-USERNAME  PG-USERNAME
rotv-admin    root             postgres
rotv-admin    postgres         postgres
IDENT
