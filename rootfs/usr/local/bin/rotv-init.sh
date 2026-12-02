#!/bin/bash
set -e

echo "Waiting for PostgreSQL to be ready..."
for i in {1..30}; do
  if pg_isready -h localhost -p 5432 -U postgres >/dev/null 2>&1; then
    echo "PostgreSQL is ready"
    break
  fi
  if [ $i -eq 30 ]; then
    echo "PostgreSQL failed to start"
    exit 1
  fi
  sleep 1
done

# Admin work goes over the unix socket, where root is postgres; TCP takes
# passwords only, and postgres has none (rotv-pg-auth.sh, a2180)
export PGHOST=/run/postgresql
APP_PGUSER=${PGUSER:-rotv_app}

echo "Creating database..."
cd /app
psql -U postgres -d postgres -c "CREATE DATABASE rotv;" 2>/dev/null || echo "Database already exists"
# Umami analytics (#637) keeps its own database; its Prisma migrations own the schema
psql -U postgres -d postgres -c "CREATE DATABASE umami;" 2>/dev/null || echo "Umami database already exists"

if [ -f /tmp/seed-data.sql ]; then
  echo "Importing seed data (schema + data)..."
  psql -U postgres -d rotv -f /tmp/seed-data.sql
  echo "Seed data imported"
fi

# Run all numbered SQL migrations in sorted order
# Migrations are idempotent (IF NOT EXISTS, etc.) so safe to re-run. A failing
# statement does not stop the boot (no ON_ERROR_STOP), so its ERROR and any
# WARNING a migration raises go to the journal as "<file>:<line>: ..."; the
# routine "already exists, skipping" NOTICEs stay in the output file.
echo "Running database migrations..."
MIGRATION_COUNT=0
for migration in /app/migrations/[0-9]*.sql; do
  [ -f "$migration" ] || continue
  MIGRATION_NAME=$(basename "$migration")
  psql -U postgres -d rotv -f "$migration" > /tmp/migration_output.txt 2>&1
  grep -E '^psql:.*: (ERROR|WARNING):|^(DETAIL|HINT):' /tmp/migration_output.txt \
    | sed -E "s#^psql:[^:]*/([^/:]*):#\1:#; s#^(DETAIL|HINT):#$MIGRATION_NAME: &#" || true
  MIGRATION_COUNT=$((MIGRATION_COUNT + 1))
done
echo "$MIGRATION_COUNT migrations applied"

# Clean stale jobs (e.g. imported from seed data snapshots taken mid-job)
echo "Cleaning stale job state..."
psql -U postgres -d rotv <<'CLEANUP' 2>/dev/null || true
UPDATE news_job_status SET status = 'cancelled', completed_at = NOW()
WHERE status IN ('running', 'queued') AND created_at < NOW() - INTERVAL '1 hour';

UPDATE pgboss.job SET state = 'failed', completed_on = NOW(), retry_count = retry_limit
WHERE name = 'news-batch-collection' AND state IN ('active', 'retry', 'created')
AND created_on < NOW() - INTERVAL '1 hour';
CLEANUP
echo "Stale jobs cleaned"

# Last, so the role owns what the migrations just created
PGUSER=$APP_PGUSER /usr/local/bin/rotv-db-roles.sh

# Post-migration setup for auth bypass (test mode)
if [ "$BYPASS_AUTH" = "true" ] || [ "$NODE_ENV" = "test" ]; then
  echo "Setting up auth bypass for test mode..."
  psql -U postgres -d rotv <<'EOF'
-- Create test admin user for auth bypass
INSERT INTO users (id, email, name, oauth_provider, oauth_provider_id, is_admin, role)
VALUES (999, 'test-admin@rotv.local', 'Test Admin', 'test', '999', true, 'admin')
ON CONFLICT (id) DO UPDATE SET
  email = EXCLUDED.email,
  name = EXCLUDED.name,
  is_admin = EXCLUDED.is_admin,
  role = EXCLUDED.role;
EOF
  echo "Auth bypass test user created (ID 999)"
fi

echo "Database initialization complete"
