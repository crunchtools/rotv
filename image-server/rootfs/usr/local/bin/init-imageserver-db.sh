#!/bin/bash
# The image server's database and its own Postgres role (a2200). The role
# (PGUSER from /etc/image-server.env, imageserver) logs in over TCP with a
# password, is never a superuser, and owns the database and its tables. Runs
# as root on every boot, before image-server.service. Idempotent.
#
# The password is PGPASSWORD from the container's environment (the secrets
# store's env file, which the host passes with --env-file) when it is set,
# and otherwise a random one for this boot. Either way it reaches the app
# through /run/image-server/db.env, readable by root alone; systemd reads it
# for image-server.service.
set -euo pipefail
db=${PGDATABASE:-imageserver}
role=${PGUSER:-imageserver}
envdir=/run/image-server

# The admin path: the unix socket, where root is postgres (imageserver-pg-auth.sh)
adm() { PGHOST=/run/postgresql PGUSER=postgres psql -X -q -v ON_ERROR_STOP=1 -v role="$role" -v db="$db" "$@"; }

until pg_isready -h /run/postgresql > /dev/null 2>&1; do
  sleep 1
done

# No superuser logs in with a password: the admin path is the socket, by
# peer, and a password left over from the trust days would now be honored
# over TCP. First, so a bad PGUSER below still leaves none reachable.
adm -d postgres <<'SQL'
SELECT format('ALTER ROLE %I PASSWORD NULL', rolname) FROM pg_authid
WHERE rolsuper AND rolpassword IS NOT NULL \gexec
SQL

for name in "$role" "$db"; do
  if ! [[ $name =~ ^[a-z_][a-z0-9_]*$ ]]; then
    echo "init-imageserver-db: '$name' is not a plain role or database name" >&2
    exit 1
  fi
done
if [ "$role" = postgres ]; then
  echo "init-imageserver-db: PGUSER=postgres, but the app must not connect as the superuser" >&2
  exit 1
fi
# The cluster's bootstrap superuser (oid 10) can never lose SUPERUSER
if [ "$(adm -d postgres -tAc "SELECT oid = 10 FROM pg_roles WHERE rolname = '$role'")" = t ]; then
  echo "init-imageserver-db: PGUSER=$role is this cluster's bootstrap superuser and cannot be demoted" >&2
  exit 1
fi

if [ -z "${PGPASSWORD:-}" ]; then
  echo "init-imageserver-db: no PGPASSWORD in the environment; $role gets a random password for this boot"
  PGPASSWORD=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
fi
export PGPASSWORD

# \getenv keeps the password out of argv
adm -d postgres <<'SQL'
SELECT format('CREATE ROLE %I', :'role') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'role') \gexec
ALTER ROLE :"role" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\getenv pw PGPASSWORD
ALTER ROLE :"role" PASSWORD :'pw';
SELECT format('CREATE DATABASE %I', :'db') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'db') \gexec
SQL

# The extension stays postgres's; the database, its public schema and every
# table, view and sequence in it are the role's, whoever created them
adm -d "$db" <<'SQL'
CREATE EXTENSION IF NOT EXISTS vector;
ALTER DATABASE :"db" OWNER TO :"role";
ALTER SCHEMA public OWNER TO :"role";
SET imageserver.app_role = :'role';
DO $$
DECLARE
  app text := current_setting('imageserver.app_role');
  r record;
BEGIN
  FOR r IN
    SELECT format('ALTER %s %s OWNER TO %I',
                  CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
                                 WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
                  c.oid::regclass, app) AS stmt
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
      AND pg_get_userbyid(c.relowner) <> app
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                        AND (d.deptype = 'e' OR (c.relkind = 'S' AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i'))))
  LOOP
    EXECUTE r.stmt;
  END LOOP;
END
$$;
SQL

install -d -m 0700 "$envdir"
tmp=$(mktemp "$envdir/db.env.XXXXXX")
printf 'PGPASSWORD=%s\n' "$PGPASSWORD" > "$tmp"
mv -f "$tmp" "$envdir/db.env"

echo "init-imageserver-db: $role is a non-superuser with a password and owns $db"
