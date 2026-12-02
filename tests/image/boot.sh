#!/usr/bin/env bash
# Boot test: start an image under systemd and assert what production
# monitoring asserts (the Nagios checks on ctr-rootsofthevalley.org).
#
#   tests/image/boot.sh <image-ref> <profile>     profile: app | images
#   tests/image/boot.sh --here <profile>          inside the booted image: an
#                                                 sdlc systemd command check
#                                                 runs it so, after its setup
#                                                 wrote /etc/rotv/environment
#
# Ephemeral storage only; no secrets needed. CONTAINER_ENGINE as contract.sh.
set -euo pipefail

image=${1:?usage: boot.sh <image-ref> <profile>}
profile=${2:?usage: boot.sh <image-ref> <profile>}
engine=${CONTAINER_ENGINE:-podman}
name=boot-test-$$

case "$profile" in
  app)
    port=8080
    # rsyslog is left out: it exits 1 under Docker on GitHub's runners (fine
    # under podman), and the contract test already asserts it is enabled
    units="postgresql rotv-init rotv-backend rotv-display umami"
    pg_check="pg_isready -h localhost -p 5432"
    procs="weston"
    # The tracker endpoints are what the Nagios tracker checks hit; with no
    # network they answer 200 as disabled or starting, and must not 404/500
    urls="/api/health / /api/health/trackers/train /api/health/trackers/water-taxi"
    # The production unit mounts the same tmpfs for rsyslog's state
    mounts=(--tmpfs /data/pgdata:rw,size=1G,mode=0700 --tmpfs /var/lib/rsyslog:rw,size=8m)
    runflags=(--privileged --cgroupns=host)
    ;;
  images)
    port=8000
    units="postgresql imageserver-db-init image-server"
    pg_check="pg_isready -h localhost -p 5432"
    procs=""
    urls="/api/health"
    mounts=(--tmpfs /var/lib/pgsql/data:rw,size=1G --tmpfs /data/media:rw,size=256m)
    # As production runs it (images.rootsofthevalley.org.service). Under
    # --privileged, systemd here tries the kernel config/debug/tracing mounts,
    # they fail, and the failed-unit check stops the boot at second one.
    runflags=(--systemd=always)
    # Production hands its secrets to the container's environment
    # (--env-file); imageserver-db-init takes PGPASSWORD from there (a2200)
    envflags=(--env-file)
    ;;
  *) echo "boot: no boot profile '$profile'" >&2; exit 2 ;;
esac

if [ "$image" = --here ]; then
  in_ctr() { "$@"; }
else
  envfile=$(mktemp)
  # umami's setup waits for a PGPASSWORD (prod sets one in rotv.env). rotv-init
  # makes it the app role's password, so any per-run value will do.
  printf '%s\n' "DISABLE_LIVE_BOAT_TRACKER=true" \
    "PGPASSWORD=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')" > "$envfile"
  trap '"$engine" rm -f "$name" >/dev/null 2>&1 || true; rm -f "$envfile"' EXIT

  # systemd as PID 1, with the profile's flags.
  # No network: the image must come up on its own, and nothing it schedules
  # at boot can reach a real API or mail server.
  "$engine" run -d --name "$name" "${runflags[@]}" --network none \
    --memory 3g \
    --tmpfs /run --tmpfs /run/lock "${mounts[@]}" \
    -v "$envfile:/etc/rotv/environment:ro" ${envflags:+"${envflags[@]}" "$envfile"} \
    "$image" >/dev/null

  in_ctr() { "$engine" exec "$name" "$@"; }
fi
# A build without the RHSM entitlement has no Weston (CRB), so no display to
# judge: sdlc's check job builds that way. display.expect covers a published one.
if [ "$profile" = app ] && ! in_ctr test -x /usr/bin/weston; then
  echo "boot: no /usr/bin/weston (built without the entitlement): rotv-display not judged"
  units=${units/ rotv-display/}
  procs=""
fi

fail=0
check() { local d=$1; shift; if "$@" >/dev/null 2>&1; then echo "ok   $d"; else echo "FAIL $d"; fail=1; fi; }
not() { ! "$@"; }

# One deadline for the whole boot: a broken image fails in minutes, not
# one timeout per unit. Stop early once every unit is up or any has failed.
deadline=$((SECONDS + ${BOOT_TIMEOUT:-300}))
while [ $SECONDS -lt $deadline ]; do
  # is-active with several units succeeds if any one is active, so count
  [ "$(in_ctr systemctl is-active $units 2>/dev/null | grep -cx active)" = "$(wc -w <<<"$units")" ] && break
  [ -n "$(in_ctr systemctl list-units --state=failed --no-legend 2>/dev/null)" ] && break
  sleep 3
done
echo "boot: settled after ${SECONDS}s"

for u in $units; do
  check "unit $u active" in_ctr systemctl is-active --quiet "$u"
done

check "no failed units" in_ctr sh -c '[ -z "$(systemctl list-units --state=failed --no-legend)" ]'

check "postgresql accepting connections" in_ctr sh -c "$pg_check"

for p in $procs; do
  check "process $p running" in_ctr pgrep -x "$p"
done

# Postgres checks passwords (a2180): over TCP the app role needs its own, the
# superuser cannot log in at all, and the app role is no superuser.
if [ "$profile" = app ]; then
  # The app's role and password as its units read them (the image's own
  # PGUSER is postgres, for admin work over the socket)
  pgapp() { in_ctr sh -c "unset PGUSER; set -a; . /etc/rotv/environment; set +a; u=\${PGUSER:-rotv_app}; $1"; }
  tcp() { pgapp "PGPASSWORD=$1 psql -X -w -h $2 -U $3 -d rotv -tAc 'SELECT 1'"; }
  admin_is() { pgapp "[ \"\$(echo \"$1\" | psql -X -h /run/postgresql -U postgres -d postgres -tA -v u=\"\$u\")\" = $2 ]"; }
  check "app role logs in over 127.0.0.1 with its password" tcp '"$PGPASSWORD"' 127.0.0.1 '"$u"'
  check "app role logs in over ::1 with its password" tcp '"$PGPASSWORD"' ::1 '"$u"'
  check "app role refused over 127.0.0.1 with no password" not tcp "''" 127.0.0.1 '"$u"'
  check "app role refused over ::1 with no password" not tcp "''" ::1 '"$u"'
  check "app role refused with a wrong password" not tcp "wrong-$$" 127.0.0.1 '"$u"'
  check "postgres refused over TCP" not tcp '"$PGPASSWORD"' 127.0.0.1 postgres
  check "app role is not a superuser" admin_is "SELECT rolsuper FROM pg_roles WHERE rolname = :'u'" f
  check "no superuser keeps a password" admin_is "SELECT count(*) FROM pg_authid WHERE rolsuper AND rolpassword IS NOT NULL" 0
  check "app role owns the rotv database" admin_is "SELECT pg_get_userbyid(datdba) = :'u' FROM pg_database WHERE datname = 'rotv'" t
fi

# The image server's Postgres too (a2200): the app role's password is in
# /run/image-server/db.env, the host's PGPASSWORD when it passed one
if [ "$profile" = images ]; then
  pgapp() { in_ctr sh -c "set -a; . /etc/image-server.env; . /run/image-server/db.env; set +a; $1"; }
  tcp() { pgapp "PGPASSWORD=$1 psql -X -w -h $2 -U $3 -d imageserver -tAc 'SELECT 1'"; }
  admin_is() { pgapp "[ \"\$(echo \"$1\" | psql -X -h /run/postgresql -U postgres -d postgres -tA -v u=\"\$PGUSER\")\" = $2 ]"; }
  check "app role logs in over 127.0.0.1 with its password" tcp '"$PGPASSWORD"' 127.0.0.1 '"$PGUSER"'
  check "app role logs in over ::1 with its password" tcp '"$PGPASSWORD"' ::1 '"$PGUSER"'
  check "app role refused over 127.0.0.1 with no password" not tcp "''" 127.0.0.1 '"$PGUSER"'
  check "app role refused over ::1 with no password" not tcp "''" ::1 '"$PGUSER"'
  check "app role refused with a wrong password" not tcp "wrong-$$" 127.0.0.1 '"$PGUSER"'
  check "postgres refused over TCP" not tcp '"$PGPASSWORD"' 127.0.0.1 postgres
  check "app role is not a superuser" admin_is "SELECT rolsuper FROM pg_roles WHERE rolname = :'u'" f
  check "no superuser keeps a password" admin_is "SELECT count(*) FROM pg_authid WHERE rolsuper AND rolpassword IS NOT NULL" 0
  check "app role owns the imageserver database" admin_is "SELECT pg_get_userbyid(datdba) = :'u' FROM pg_database WHERE datname = 'imageserver'" t
  if [ "$image" != --here ]; then
    check "app role's password is the one the host passed" in_ctr grep -qx "$(grep '^PGPASSWORD=' "$envfile")" /run/image-server/db.env
  fi
fi

# The backend can lag its unit going active by a few seconds
for u in $urls; do
  check "GET $u returns 200" in_ctr sh -c "for i in \$(seq 15); do [ \"\$(curl -s -o /dev/null -w '%{http_code}' http://localhost:$port$u)\" = 200 ] && exit 0; sleep 2; done; exit 1"
done

if [ "$fail" -ne 0 ]; then
  echo "=== failed units ==="; in_ctr systemctl list-units --state=failed --no-pager || true
  for u in $units; do
    in_ctr systemctl is-active --quiet "$u" || in_ctr systemctl status "$u" --no-pager -n 20 || true
  done
  echo "=== journal (errors) ==="; in_ctr journalctl -p err --no-pager -n 60 || true
  echo "boot: FAIL"; exit 1
fi
echo "boot: PASS"
