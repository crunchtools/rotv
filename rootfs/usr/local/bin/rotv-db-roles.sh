#!/bin/bash
# The app's own Postgres role (a2180): it logs in with PGPASSWORD from
# /etc/rotv/environment, is never a superuser, and owns the rotv and umami
# databases and everything in them that no extension owns. rotv-init runs this
# on every boot after the migrations, which create their objects as postgres,
# so the backend and Umami can still change their own schemas. Idempotent.
#
# Without a PGPASSWORD the role keeps no password and cannot log in: nothing
# falls back to trust. rotv-init still finishes, so the image boots before the
# environment file is mounted (the publish gate boots it so).
set -euo pipefail
role=${PGUSER:-rotv_app}

# The admin path: the unix socket, where root is postgres (rotv-pg-auth.sh)
adm() { PGHOST=/run/postgresql PGUSER=postgres psql -X -q -v ON_ERROR_STOP=1 -v role="$role" "$@"; }

# No superuser logs in with a password: the admin path is the socket, by
# peer, and a password left over from the trust days would now be honored
# over TCP. This runs before the checks below, so a bad PGUSER that
# stops rotv-init still leaves no superuser reachable over TCP.
adm -d postgres <<'SQL'
SELECT format('ALTER ROLE %I PASSWORD NULL', rolname) FROM pg_authid
WHERE rolsuper AND rolpassword IS NOT NULL \gexec
SQL

if [ "$role" = postgres ]; then
  echo "rotv-db-roles: PGUSER=postgres, but the app must not connect as the superuser. Set PGUSER=rotv_app in /etc/rotv/environment." >&2
  exit 1
fi
if ! [[ $role =~ ^[a-z_][a-z0-9_]*$ ]]; then
  echo "rotv-db-roles: PGUSER='$role' is not a plain role name" >&2
  exit 1
fi

# The cluster's bootstrap superuser (initdb -U, oid 10) can never lose
# SUPERUSER, so it cannot be the app's role. Production's cluster was made
# with initdb -U rotv, hence the default rotv_app.
if [ "$(adm -d postgres -tAc "SELECT oid = 10 FROM pg_roles WHERE rolname = '$role'")" = t ]; then
  echo "rotv-db-roles: PGUSER=$role is this cluster's bootstrap superuser and cannot be demoted. Set PGUSER=rotv_app in /etc/rotv/environment." >&2
  exit 1
fi

if [ -n "${PGPASSWORD:-}" ]; then
  # \getenv keeps the password out of argv
  adm -d postgres <<'SQL'
SELECT format('CREATE ROLE %I', :'role') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'role') \gexec
ALTER ROLE :"role" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\getenv pw PGPASSWORD
ALTER ROLE :"role" PASSWORD :'pw';
SQL
else
  echo "rotv-db-roles: WARNING PGPASSWORD is not set in /etc/rotv/environment: role $role has no password and cannot log in, so the backend and Umami cannot connect" >&2
  adm -d postgres <<'SQL'
SELECT format('CREATE ROLE %I', :'role') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'role') \gexec
ALTER ROLE :"role" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL;
SQL
fi

for db in rotv umami; do
  adm -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$db'" | grep -q 1 || continue
  adm -d "$db" <<'SQL'
SET rotv.app_role = :'role';
DO $$
DECLARE
  app text := current_setting('rotv.app_role');
  r record;
BEGIN
  EXECUTE format('ALTER DATABASE %I OWNER TO %I', current_database(), app);

  -- Schemas, relations, routines and types outside the system schemas, except
  -- what an extension (PostGIS) owns. Owned sequences and indexes follow their
  -- table.
  FOR r IN
    SELECT format('ALTER SCHEMA %I OWNER TO %I', n.nspname, app) AS stmt
    FROM pg_namespace n
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND pg_get_userbyid(n.nspowner) <> app
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_namespace'::regclass AND d.objid = n.oid AND d.deptype = 'e')
    UNION ALL
    SELECT format('ALTER %s %s OWNER TO %I',
                  CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
                                 WHEN 'f' THEN 'FOREIGN TABLE' WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
                  c.oid::regclass, app)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND pg_get_userbyid(c.relowner) <> app
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                        AND (d.deptype = 'e' OR (c.relkind = 'S' AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i'))))
    UNION ALL
    SELECT format('ALTER ROUTINE %s OWNER TO %I', p.oid::regprocedure, app)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND l.lanname IN ('sql', 'plpgsql')
      AND pg_get_userbyid(p.proowner) <> app
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    UNION ALL
    SELECT format('ALTER %s %s OWNER TO %I', CASE t.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, t.oid::regtype, app)
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND (t.typtype IN ('e', 'd', 'r')
           OR (t.typtype = 'c' AND (SELECT c.relkind FROM pg_class c WHERE c.oid = t.typrelid) = 'c'))
      AND pg_get_userbyid(t.typowner) <> app
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE r.stmt;
  END LOOP;
END
$$;
SQL
done
echo "rotv-db-roles: $role is a non-superuser and owns the app's databases"
