# Changelog

All notable changes to Roots of The Valley will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.74.2] - 2027-01-02

### Changed

- CI matches the sdlc template again: the image build sees the check result, a promote_tag dispatch republishes an existing release, and check can look up the PR a push merged.

### Fixed

- Morning events keep their real start time. A time the source wrote with a single-digit hour, such as 8:00, was read as UTC instead of Eastern and stored four or five hours early. `backend/scripts/recollect-misread-event-times.js` corrects the cmnh.org events already saved that way.
- Media admins can now manage every photo, video and YouTube video on any place: buttons beside the photos add, caption and remove them, and a Moderation tab in Settings (also "Review Photos" in the account menu) holds the photo and video queue. The role still cannot change anything else, and the server enforces that. The queue now names each photo's place and opens the photo waiting for review instead of another one from the same place.
  Also updates the WebSocket library behind the water taxi tracker, closing its published high-severity advisories.
  Approving, rejecting or requeueing a photo or video in the moderation queue works again; since November every such decision had failed, for full admins too.
- Event times written with an offset that has no colon, such as `2026-07-11T08:00-0400`, are read instead of dropped. They now mean the same as `-04:00`.
- Approving, rejecting, requeueing or editing a photo or video in the moderation queue now shows to visitors at once; signed-out visitors could keep seeing the old state for up to five minutes. The queue's Create form no longer offers Photo, which could only fail: photos are added on the place itself.

### Security

- Update the backend web framework (hono) to 4.13.28 to pick up upstream fixes.
- Updates the image library behind uploaded photos (Pillow 13.1.0), closing its published advisories, and drops the audit exception that stood in for one of them.

## [1.74.1] - 2026-12-24

### Changed

- ci.yml's `gate` job gains `id-token: write`, so sdlc's scott-rules check can ask the Ashigaru Desk whether Scott approved a fenced rule change (a2271).
- Updated a pattern-matching library used only by the code linter to its latest patch release.
- CI now pins the 0.35.2 sdlc-bootstrap image, which carries the Hummingbird mirror-lag fix.

### Security

- Updated the HTML sanitizer used by the website to its latest release, and updated a file-locking library in the image server to close a batch of published security advisories.
- Raised locked versions to clear high-severity audit findings: es-toolkit 1.54.0 in the frontend, parse5 8.1.1 and htmlparser2 12 (bringing domutils 4.1.2) under the backend's mail parser. Pillow GHSA-rr9w-vmjp-9cg9 has no fixed release yet, so it carries a temporary audit exception until 2027-03-22.

## [1.74.0] - 2026-12-02

### Security

- The bundled Postgres checks passwords (a2180). Its client authentication had
  been initdb's default, trust for every local and loopback connection, and the
  app's role was a superuser, so PGPASSWORD was never checked. Now, on every
  start and over an existing data directory too, TCP takes scram-sha-256 only
  and the unix socket admits postgres alone, by peer, for root and postgres.
  rotv-init makes the app's role (`PGUSER`, default `rotv`) a non-superuser
  with PGPASSWORD as its password, owner of the rotv and umami databases and
  their objects. Without a PGPASSWORD the role cannot log in; with
  `PGUSER=postgres` rotv-init stops. The units and `run.sh` default to `rotv`,
  and the image's own `PGHOST` is the socket, so `podman exec ... psql -U
  postgres` keeps working.
- The image server's bundled Postgres checks passwords too (a2200). It also
  ran on initdb's trust default, so any local or loopback connection got in
  with no password. postgresql.service now rewrites pg_hba.conf before every
  start: scram-sha-256 over TCP, the unix socket for postgres alone by peer.
  imageserver-db-init clears every superuser's password, makes `imageserver` a
  non-superuser whose password is PGPASSWORD from the container's environment
  (a random one per boot when the host passes none), and gives it the
  database and its tables. The app reads that password from
  /run/image-server/db.env, readable by root alone.

## [1.73.0] - 2026-12-02

### Security

- cross-spawn 7.0.6 → 7.1.2 (root and backend) and ws 7.5.13 → 7.5.14 (backend), clearing a critical command-injection and a high memory-exhaustion advisory.

### Changed

- The base image moved to its own repository, crunchtools/rotv-base, which builds,
  scans and publishes `quay.io/crunchtools/rotv-base`. rotv builds FROM its
  `latest` tag, and sdlc's parent poll rebuilds rotv when it moves. rotv no
  longer builds or pushes it:
  `run.sh` drops `build-base`, `build-all`, `push-base` and `push-all` (a2158).
- The app image uses rotv-base's npm 11 in place of RHEL's nodejs-npm, which
  bundles cross-spawn 7.0.6 (GHSA-ghv9-86vm-4v8m, critical), and its build
  stops if the base is not so. `npm` is `/usr/local/bin/npm`.
- The image-server Containerfile no longer carries a hand-set `version` label (0.1.0) that never moved with releases; the constitution's R2 now holds web apps' Containerfile labels to the CHANGELOG at release.
- CI: a release dispatch takes optional `item` and `includes` inputs (sdlc 0.23.0), so a release PR carries its work-item id and lists the items it ships.

## [1.72.1] - 2026-11-25

### Fixed
- The image boots to systemd `running` without `/etc/rotv/environment`
  (a1648): Umami's setup no longer waits 180s for a heartbeat when
  `PGPASSWORD` is unset and `umami-start.sh` has already left analytics off,
  so its start job no longer holds the boot past the release's boot gate.

## [1.72.0] - 2026-11-24

### Security
- rotv-base's Umami install no longer carries High npm advisories in
  Prisma's dependencies (a1546): prisma 7.10.1 brings deepmerge-ts 8.0.2
  (GHSA-ggr8-5vv4-36mx) and mysql2 3.24.4 (GHSA-3f6p-5ww8-9rcr), and a pnpm
  override floors effect at 3.22.1 (GHSA-7589-6fvf-x4pw). `.grype.yaml`
  accepts the old versions only until the rebuilt base ships.
- Removed credentials committed to this public repository and rotated them
  (a497): the database dumps under `backup/` (which carried a Google OAuth
  grant) are deleted and `backup/` is ignored, `migrate-from-immich.sh` reads
  `IMMICH_API_KEY` from the environment and refuses to run without it, and the
  CVSR tracker spec no longer quotes a USFT sharing token. Every credential was
  revoked or confirmed dead before this change; history is not rewritten.
- The backend no longer falls back to the dev database password `rotv` when
  `PGPASSWORD` is unset; it exits at startup with a clear error instead (#920).
- No committed secret literal is left for the Gourmand secret scan to refuse
  (a525). The images and `rotv-backend.service` no longer set
  `PGPASSWORD=rotv` (the bundled Postgres trusts local connections), so the
  password comes only from `/etc/rotv/environment`; `./run.sh` dev and test and
  the Application Tests job write a throwaway one there. `SESSION_SECRET`
  falls back to a random per-start key, not `change-this-in-production`; the
  image server and `cleanup-failed-urls.js` take their database password from
  the environment with no default.

### Added
- A backend unit test starts `server.js` without `PGPASSWORD` and asserts it
  exits 1 with the FATAL message (#922).

### Changed
- CI runs on the fleet's one `ci.yml` (sdlc 0.15, a1221): `[tool.sdlc]` now
  declares the tests `tests.yml` ran (Containerfile chains, migration checks,
  frontend tests, and the backend suite inside the app image under systemd)
  and the rotv-base, rotv-dev and images-rotv images. The per-image container,
  Gatehouse, Ashigaru, dependency-scan and constitution workflows fold into
  it; the production smoke test stays a manual workflow. The image contracts
  and boot tests run as checks on the images each run builds
  (`contract.sh`/`boot.sh --here`), and each image's boot gate is `systemd`
  (rotv-dev: `none`). Weston and Xwayland move to `display.expect`: the
  check job's builds have no RHSM entitlement, so no display.
- Dropped with the old workflows: cve-lite's baseline-diff scan and its
  `.cve-lite/baseline.json` baselines (`npm audit` at high on `.`, `frontend`
  and `backend` replaces it, failing on any high finding rather than new ones),
  its SARIF upload, and Dependabot with its automerge (Renovate owns updates).
- Gatehouse triage now receives `review_result`, so a PR whose review job died before posting is held instead of passing.
- Promote signs the `rotv` and `images-rotv` images with the fleet cosign key
  (`sign: true`), because bootc hosts are moving to trust only signed
  `quay.io/crunchtools` images
  (crunchtools/rhel10-bootc-server#47). Needs the repo's `cosign-signing`
  environment to hold `COSIGN_PRIVATE_KEY` and `COSIGN_PASSWORD`.
- The container releases run constitution v1.51.0's `container-release.yml`
  (was v1.46.0) and grant it `issues: write`, so a failed scheduled rebuild
  opens an issue instead of only warning.

### Fixed
- The lists' "today in the valley" date is built from date parts, not the
  `en-CA` format: a small-ICU Node such as the sdlc gate's carries only `en`
  and printed `8/31/2026` (crunchtools/sdlc#164).

- The rotv-base image carries Weston and Xwayland (a1018). They came only from
  the app layer's subscribed install, so a Dependabot PR's app image, built
  without the RHSM subscription, failed the `runtime.expect` contract gate.

- Dependabot pull requests build their container again (a1018): the Container
  workflow pins constitution `container-release.yml` v1.60.0, which builds a
  Dependabot PR without the RHSM subscription GitHub withholds from it, gates a
  local archive and pushes nothing. v1.51.0 failed every such build with
  "rhsm: true but no RHSM_ACTIVATION_KEY".

- `/api/health/collection` is now tested against a real database. Every test it
  had mocked the connection pool, so the queries behind the Nagios check were
  never run against the schema they read: a wrong column or `job_type` filter
  would have left the check green right through an outage, which is the one
  thing it exists to prevent (#888).
- Six integration tests no longer carry a plaintext `|| 'rotv'` fallback for
  the test database password; they read `PGPASSWORD` from the environment
  only, as the test image already sets it (#918).

## [1.71.1] - 2026-11-16

### Fixed

- Collection health no longer pages on a dropped page Error from an unknown
  (non-provider) source that merely mentions "returned 403" (#904).
- The migration compatibility check now also refuses `SET GENERATED ALWAYS`,
  `DEFAULT(NULL)` written without a space, DDL inside an `AS E'…'` function
  body, and every `DROP DOMAIN` / `DROP EXTENSION`, not only those with
  `CASCADE` (#899 follow-up to #901).
- An OpenRouter credit or key failure during news and events collection now
  turns `/api/health/collection` CRITICAL. Pages that failed on the provider
  were dropped without a trace, so a run with an exhausted OpenRouter key
  ended "completed" with zero items. The first such failure in each batch is
  now logged with its `error_class`. A missing Serper or OpenRouter key counts
  as an auth failure, and an OpenRouter 403 for a moderation-flagged page does
  not page anyone (#888).

## [1.71.0] - 2026-11-15

### Added

- Migrations must keep the previous release working, so the deployer can roll
  back by image alone. A `Migration compatibility` CI job refuses drops of
  tables, views, columns, functions, types, sequences and triggers, index and
  constraint drops that the file does not re-create, renames, column type
  changes, `SET NOT NULL`, a `NOT NULL` column with no default, and new
  `UNIQUE`/`CHECK`/`FOREIGN KEY`/`PRIMARY KEY`/`EXCLUDE` constraints and
  unique indexes, in any new migration and in the
  edited statements of an old one. The deliberate contract step opts out with
  `-- contract: <reason>` above the statement, one marker per statement (#897).

## [1.70.0] - 2026-11-13

### Added

- `GET /api/health/collection` reports news and events collection health for
  Nagios: 503 (CRITICAL) when Serper or OpenRouter is out of credits or
  rejects the key, or most searches failed; 409 (WARNING) when no run in 26h.
  Provider failures are tagged `error_class` in `job_logs` (#888). The Nagios
  service on the monitoring host still needs adding.
- The admin MCP `poi_update` tool accepts `name` (trimmed, 1–200 chars, not
  nullable) and refuses a name another live POI already holds, so typos can be
  fixed without SQL (#887).

### Fixed

- A failed search (e.g. provider out of credits) no longer marks a POI as
  collected or bumps its historical dry-run count (#891).
- Editor approve/reject now marks the item moderated, and the AI moderator
  only writes to items still pending and unmoderated, so human decisions stick
  (#891).

## [1.69.3] - 2026-11-12

### Fixed

- `rotv-dev:latest` follows the gated `:main` (`cascade: true`) instead of
  staying on the last image built before build-once (RT#1550).

## [1.69.2] - 2026-11-11

### Changed
- No functional change. This release moves images-rotv's `:latest` onto a
  gated digest (RT#1550).

## [1.69.1] - 2026-11-11

### Fixed
- images-rotv builds under podman: its five config files (the postgresql,
  imageserver-db-init and image-server units, the db init script and the env
  file) were RUN heredocs, which podman 4.9 cannot parse ("Unknown instruction
  [UNIT]"); they now live in `image-server/rootfs/` and are COPYed, byte for
  byte as before. The build moved from docker buildx to container-release's
  podman in RT#1550, and the path filter meant no build had run since.
- rotv and rotv-base build again: UBI 10 moved to RHEL 10.3 and PGDG
  publishes no `rhel-10.3` repositories yet (404), so `dnf install
  postgresql17-server` failed. The PGDG repos are pinned to 10.2, its newest
  minor, until it catches up.

## [1.69.0] - 2026-11-07

Everything shipped in v1.39.0 through v1.69.0. Those releases were tagged by hand
without changelog sections, so their entries are collected here.

### Added
- **Tracker alerts without a timetable** (spec 055): `/api/health/trackers/train` and
  `/api/health/trackers/water-taxi` return 503 only when a tracker is actually broken. A parked
  train or an off-duty boat is fine at any hour. The water taxi now polls TrackMyShuttle's
  on-duty list every 2 minutes, and that list is the schedule, so nights, DST and the off-season
  need no monitoring changes. The old Nagios checks hit an always-200 endpoint and never caught a
  dead tracker.
- **Image gate before `:latest`**: every image build (app, base, image server, dev) pushes
  only an immutable sha tag. `image-gate.yml` tests that exact digest, and a promote job then
  copies it to `:latest` on Quay and GHCR without rebuilding. The gate has a contract test
  (`tests/image/*.expect`: binaries, enabled units, no dev files, no RHSM certs), and for the
  app and image server a systemd boot test that makes the production Nagios checks. Nightly
  parent-image rebuilds go through the same gate. A Containerfile lint rejects an unbraced
  `|| true` inside a RUN chain. Prompted by the 2026-10-22 outage, when an EPEL mirror failure
  was swallowed and an image with no PostgreSQL reached production.
- **Live webcam button**: POIs with a `webcam_url` show a "Live webcam" button that opens the
  stream in a new tab. The Cuyahoga River and The Foundry link to the Flats river cam. Admins
  can set the URL when editing a POI (#791).
- **Network Routes**: Settings › Data Collection has a Network Routes section with a default
  route (ExpressVPN) and per-domain routes: ExpressVPN, No proxy, or IPRoyal (residential, paid).
  When a site blocks a render, the crawler fails over cheapest first (ExpressVPN → No proxy →
  IPRoyal) and remembers the route that worked. Domains an admin pins are left alone. IPRoyal
  has a daily render cap and per-day usage, and learned IPRoyal routes expire after a week so
  the free routes get another try. Per-domain routes moved from the `egress_routes` setting into
  the `egress_domain_routes` table. New MCP tools: `egress_routes_list`, `egress_route_set`.
  This unblocks newfranklin.org (Tudor House events, #800), which resets every ExpressVPN exit.
  Direct traffic only reaches public internet addresses (a guard proxy checks every connection),
  so a crawled link can't reach lotor's own services. Every browser proxy now also covers
  localhost, which Chromium used to send around the proxy.

### Changed
- **Hosted dev runs on demand**: dev.rootsofthevalley.org no longer runs at boot. A socket on
  the proxy's port starts it on the first request, `data/control/wake` starts it for the agent,
  and an idle timer stops it after 30 minutes with no client traffic. That frees about 840MB on
  lotor while it is idle.
- **Backend dependencies**: the minor-and-patch group, including `@modelcontextprotocol/sdk`
  1.32.1, which clears this week's high-severity advisories. The container's global Playwright
  pin moves to 1.64.1 with it, so the Chromium build matches the one the tests expect.

### Security
- **MCP is admin-only**: any signed-in user could mint an MCP token from their settings, and the
  MCP server accepted it without checking for admin, which opened every admin tool (settings,
  moderation, POI edits) to them. Tokens are now issued to admins only, the MCP tab is hidden
  for everyone else, and a non-admin's existing token no longer opens a session.
- **Restore accepts only ROTV backups**: the admin restore endpoint downloaded any Drive file id
  the admin's token could read and piped it into `psql`. It now refuses anything that is not a
  `rotv-backup-*` dump in the configured backups folder, before psql starts.

### Fixed
- **admin@ forward goes through the mail relay**: mail to admin@rootsofthevalley.org was
  forwarded straight to Gmail's MX on port 25, which the new host blocks, so every forward timed
  out and the sender was told to retry. It now uses the same `SMTP_HOST` relay and DKIM signing as
  sign-in mail, and still answers 451 when the relay is unavailable (RT #1546).
- **Setting a primary photo is atomic again**: the set-primary route sent `BEGIN` and `COMMIT`
  through the pool, so its two updates could run on different connections. A failure between them
  could leave a place with no primary. It now holds one connection for the whole transaction. The
  media delete route, a single statement, drops its no-op transaction.
- **Removed a broken admin endpoint**: `GET /api/admin/linear-features` sorted by a column `pois`
  doesn't have and always returned 500. Nothing called it.
- **Image-server primaries are filed in `poi_media` (#770)**: some places' photos lived only on
  the image server and reached the map through the thumbnail route's fallback. On boot, ROTV now
  files every such primary as an auto-approved `poi_media` row, skipping places that already have
  a primary and assets poi_media already knows (a rejected photo stays rejected). Safe to re-run.
  This comes before `has_primary_image` is derived from `poi_media`.
- **`has_primary_image` can no longer drift (#770)**: 755 places were flagged with a photo and
  143 had one; the rest asked for a thumbnail, got a 404 and showed the logo. Most of the drift
  dated from migration 013, which turned every old Google Drive file id into TRUE. Migration 107
  drops the stored column and adds `poi_has_primary_image(poi_id)`, which uses the thumbnail
  route's own test: a published or auto-approved primary or gallery image or video. The API keeps
  the `has_primary_image` key, admin saves return it too, and every writer of the old flag is
  gone. So are the one-off scripts that set it (`fix-has-primary-image-flags.js`,
  `sync-mtb-images.js`, `promote-orphaned-gallery-images.js`, `restore-from-immich.js`,
  `scripts/migrate-primary-images.js`) and the boot backfill above, whose work is done. The
  PR #182 diagnostics lose their primary-image checks, and `scripts/fix-production.sh`, which only
  ran that migration, is gone.
- **Gourmand exceptions that weren't true**: the EV001 override claimed every
  `react-hooks/exhaustive-deps` suppression carried a WHY comment; 5 of 8 didn't. They do now. The
  EV004 entry for `AccountBanner.jsx`, a file that no longer exists, is gone.

### Added
- **One POI per park (#712)**: production had a content-less boundary and a separate point for the
  same park, so a search returned look-alike rows. Admin MCP tools `poi_merge_candidates` and
  `poi_merge` fold the point into the boundary (content, news, events, photos, favorites, visits),
  with a dry run. Saved places, visited lists and old permalinks follow the merge. A park boundary
  is now collected for news and events, counted in visited totals, and drawn with a pin.
- **Duplicate names are refused (#712)**: creating or renaming a POI onto a name another place
  already answers to returns 409. Case, apostrophe style and a trailing county are ignored.
- **Editor's draft of the weekly digest (#734)**: two MCP tools for the Thursday edit. `digest_draft`
  returns the news and events the next send will contain, in send order, with the runners-up that
  backfill when an item is cut; it is built by the same call the email renders from.
  `digest_exclude` holds a published item out of the digest without unpublishing it, through a new
  `digest_excluded` flag on news and events (migration 096).

### Changed
- **The hosted dev container holds no agent (#779)**: Claude Code, gh, git, the ssh client and
  the Remote Control unit are gone from `rotv-dev`. The agent runs in a container of its own
  with the site's directory mounted, and drives the dev site through files: the backend runs
  under `node --watch`, touching `data/control/{ui,backend,init,deps}` restarts the matching
  units, a changed lockfile or migration triggers `deps` or `init` on its own, and each dev
  unit's journal is mirrored to `data/logs/`. `node_modules` live in the checkout, so unit
  tests run from outside the container. Production deploys from that session restart the
  production unit through the MCP gateway's systemd tool; the forced-command SSH key and
  `scripts/rotv-deploy.sh` are removed.
- **The trip in progress is always in view**: on a phone the trip builder floated behind the
  full-height place card, so tapping Add to Trip there showed nothing, and at half height it covered
  the card's buttons. It is now a bar docked on the tab bar, visible on every tab and over the full
  card, and the page ends above it. Tapping it opens the stops. It uses the place card's buttons and
  greens, icon buttons for reordering, and Discard trip moved inside the sheet. My Trips matches.
- **Labels and actions on a place are told apart**: the Info tab mixed labels (MTB Trailhead, Modern
  Era) and buttons (Share, Navigate) in one row of look-alike pills. Labels are now small grey tags,
  with colour kept for live status; actions are a separate row of bordered buttons with Navigate
  the one filled button, 44px tall on a phone. More info and Live tracker join that row, so they
  are reachable from the half-height card, which leaves Add to trip and Mark visited for the full
  card. A trail status Source is a text link beside its updated time.
- **The place card on a phone**: at half height the card is now a summary. The photo is a thumbnail
  in the header that opens the gallery, and the Info, News and History tabs sit directly under it.
  The half card no longer scrolls: dragging it up opens it in full, and dragging the full card down
  brings it back to half, and one more drag down closes it.
- **`./run.sh dev-ui`**: a Vite dev server with hot reload on port 5173, proxying to the running dev
  container. The dev proxy had pointed at a port the backend no longer uses.
- **Three tabs: Map, Find, Happening (#712)**: the five icon tabs are now three with words on them,
  in a bar along the bottom of a phone. News and Events share Happening; About moved to the account
  menu. Old `/results`, `/news` and `/events` links redirect.
- **Find lists every place (#712)**: the list no longer shrinks to whatever the map shows. A search
  puts the park ahead of the trails and restrooms that share its name, each row says which park it
  is in, and the search box is the same one as the map's. MTB Trail Status and Organizations are
  entries in a list picker.
- **Filters are one button (#712)**: type chips in Find, News and Events sit behind `Filters`
  instead of filling the top of the page. The mini maps on those tabs are gone.
- **The place card opens at half height on a phone (#712)**: the map stays visible above it and the
  tabs below it; a chevron expands it. Whatever is selected stays selected while you visit another
  tab, and is framed in the visible part of the map when you come back.
- **The map follows what you pick (#712)**: choosing a place from the list no longer leaves the map
  where it was. A selected trail, river or park is brought fully into view, and returning to the Map
  tab re-frames the selection. With nothing selected the map keeps its position.
- **AI research reads the web before it writes (#724)**: research drafted from the model's memory,
  so well-known places came back with unverified detail and URLs nobody had opened. It now runs one
  Serper search, renders the POI's reference page and the top four results, and may state only what
  those pages say. Sources are cited by number and resolved to the fetched URLs; the draft lists the
  pages read and the ones that could not be read, and says so when nothing was drafted. Both passes
  run concurrently.

### Fixed
- **White band in the expanded place card on mobile (#765)**: the Info tab kept an 80px bottom
  reserve, so content was clipped about 80px above the tab bar. The reserve is gone on mobile.
- **Park name matching on the production database encoding (#712)**: `poi_name_key()` used
  `translate()`, which on a SQL_ASCII database turned one curly apostrophe into two straight ones,
  so "O’Neil Woods" never matched "O'Neil Woods". It now uses `replace()`.
- **Digest previews use the real send window (#734)**: a preview was built as of "now plus N days"
  at the current clock time, so one generated Thursday night covered a news window ending Friday
  night instead of at the 08:00 send. Previews are now built as of Friday 08:00 Eastern.
- **AI research is three times faster and stops failing on the history pass (#727)**: measured in
  prod, the research calls took 35-38s with model reasoning on and the history reply was unparseable
  twice in a row; with reasoning off they take about 10s. A timeout while reading the model's reply
  is now reported as a failed request instead of a raw TimeoutError, and a POI that is itself a
  boundary no longer repeats its own name in the search query.
- **AI research describes the POI, not its parent park (#721)**: the research prompts framed every
  POI as part of Cuyahoga Valley National Park and never said what kind of place it was, so trails
  came back with their parent park's write-up. Both passes now name the POI's type, owner and parent
  park as context only, and return null rather than borrow a description. The history pass is skipped
  when the first pass knows nothing specific to the place.

### Removed
- The "POI Research" prompt settings in the Jobs tab and `POST /api/admin/ai/prompt-preview`: research
  never read them (#728).
- The single-pass `POST /api/admin/ai/research` endpoint and its prompt, unused since the editor moved
  to `research-v2`.

### Changed
- Relicensed from GPL-3.0 to AGPL-3.0-or-later, matching Constitution I and
  what this repo's constitution already declared.

### Added
- **Connect Facebook (remote-browser login)** in Settings › Data Collection. Facebook only serves its
  Page Plugin logged-out to residential IPs, and walls lotor and every VPN exit. An admin now logs in
  through a browser running on the ROTV server (screenshots streamed into a modal, input relayed back),
  and the session is saved for Facebook trail status. The mechanism is provider-generic
  (`remoteLoginSession.js`), ready for X if cookie-paste stops working there.

### Changed
- Constitution is now a v1.18.0 manifest: fleet and profile rules apply by
  reference, and the file keeps only what is specific to this repo.
- Constitution validation is pinned to the inherited release via
  `.github/workflows/constitution.yml`.
- Dependabot auto-merges GitHub Actions minor and patch updates.
- Facebook trail status uses a dedicated non-proxied browser with the saved session, and reports
  "Facebook login required" instead of passing login-page text to the classifier.
- **Facebook trail status no longer uses Apify**: Reagan-Huffman (medinaTRAILS) status now comes
  from Facebook's Page Plugin (`facebookService.js`), with per-post dates from `[data-utime]`.
  The 30-minute cadence had exhausted Apify's free tier (403 on every fetch since 2026-09-25).

### Removed
- `apifyService.js`, the Apify API token card in Settings > Data Collection, and
  `POST /api/admin/settings/apify-api-token/test`.

## [1.38.4] - 2026-09-20

### Fixed
- **Registry drift on all three images built from this repo** (rotv, rotv-base,
  images-rotv): none of the three `build*.yml` workflows had a `tags: ['v*']`
  push trigger or emitted a semver-tagged image — only `:latest` (and, for
  rotv/images-rotv, a sha tag) — so every `vX.Y.Z` release tag from v1.31.0
  through v1.38.3 never produced a matching versioned image in either
  registry. Added `tags: ['v*']` and `type=semver` metadata tags to all three
  workflows (rotv-base now also carries a versioned tag alongside `:latest`,
  which the rotv build still consumes) so cutting this tag actually lands
  1.38.4 in both quay and ghcr for all three images.

### Changed
- **Newsletter send gate is now fail-closed**: `isSendEnabled()` requires an explicit `NEWSLETTER_SEND_ENABLED=true`
  - Previously fail-open (`!== 'false'`), so a missing variable meant sends were ENABLED — the root condition behind the duplicate [PREVIEW] emails (#440/#476)
  - A forgotten or mislocated env file now means NO send by default; only production sets the flag to `true` (added explicitly to lotor's env before this shipped). Also closes the latent risk of CI containers (which carry the prod Buttondown key via seed data) being nominally send-enabled

### Fixed
- **Duplicate events in weekly newsletter**: "Steam in the Valley!" ran twice in issue #15
  - Save-time dedup required an exact `start_date` match, so a bare-date variant (noon fallback) and a timed variant of the same event both saved
  - Title match now compares the calendar day in Eastern time; digest rendering also dedupes by POI + title + day as a safety net for rows collected before the fix
- **Duplicate news stories in weekly newsletter**: the Summit Metro Parks fishing-derby story ran twice (parks site + Spectrum News)
  - Same story from two outlets has a different URL and headline, dodging save-time dedup
  - Digest rendering now collapses same-POI stories whose significant title+summary vocabulary mostly overlaps; both digest paths overfetch so dedup does not shrink the issue below its slot count
- **Preview/digest emails sent from dev and test containers** (regression of #440)
  - `~/.rotv/environment-dev` is long-lived and only generated when missing, so files created before #440 never received `NEWSLETTER_SEND_ENABLED=false`; the test ENVFILE block never included it at all
  - run.sh now appends the kill switch to existing dev env files and includes it in the test env file; three [PREVIEW] copies on May 28 and June 11 came from prod + dev + test containers all sharing the prod Buttondown key
- **News date year corruption**: Fixed systematic 2025→2026 year shift in publication dates (#228)
  - Root cause: pg library returns `date` columns as JavaScript Date objects; `String(dateObj).slice(0,10)` produces `"Sat May 31"` (no year), which chrono-node re-parses as the next future occurrence
  - Fix: global pg type parsers (`types.setTypeParser`) for OID 1082/1114/1184 now return raw ISO strings
  - Defense-in-depth: `moderationService.js` guards with `instanceof Date` checks before slicing
  - Corrected 3 existing corrupted rows in DB (ids 8568, 8616, 8653)
- **Moderation inbox blank screen on Edit deep-link**: Fixed `ReferenceError: idFilter is not defined` crashing ModerationInbox (#227)
  - Stale `idFilter` reference left in `useCallback` dependency array after PR #226 rewrote the approach
- **Edit deep-link showing multiple results**: Fixed Edit button in Park News opening 5 related articles instead of exactly the targeted one (#229)
  - Switched from title `ILIKE` search (could match multiple) to `?id=N` exact fetch
  - Lazy state initialization (`useState(() => focusItemId)`) eliminates race condition where first fetch fired before useEffect set the filter

### Added
- **Development image proxy**: Localhost now proxies images from production when IMAGE_SERVER_URL is not configured
  - Allows viewing actual POI images during local development
  - Falls back to production asset endpoint for thumbnails
  - Only active when NODE_ENV=test or NODE_ENV=development

### Fixed
- **Image restoration**: Successfully restored 91 POI images from Immich backup (closes #200)
  - Fixed image server upload endpoint constraint violations
  - Corrected poi_media schema usage (role vs is_primary)
  - Migration checks both ROTV and image server databases for existing primaries
- **Broken image icons**: Fixed POIs showing broken image icons when has_primary_image flag was stale
  - Added onError handler to hide broken images gracefully (Sidebar destinations and linear features)
  - Added onError handler to Results tab tile thumbnails (falls back to default SVG icons)
  - Added onError handler to Map tooltip thumbnails (JSX and HTML string tooltips)
  - Added onError handler to Sidebar association item thumbnails (related POIs list)
  - Fixed HTML string tooltips for linear features using inline onerror attribute
  - Created migration to clean up 400 stale has_primary_image flags
  - Database now consistent: 60 POIs with flag match 60 POIs with actual images (53 + 7 MTB trails)
  - Fixed missing showImage prop in EditView for linear features
- **MTB trail images**: Synced 7 MTB trail images from image server to ROTV database
  - Images existed on image server but missing poi_media linking records
  - Created migration to sync East Rim, Hampton Hills, Ohio & Erie Canal, Reagan-Huffman, Bedford Reserve, Royalview, and West Creek trailheads
  - All MTB trail images now display correctly
- **Orphaned gallery images**: Promoted 37 gallery images to primary when no primary existed
  - Red Lock Trailhead, Stanford Trail, Hampton Hills locations, and 34 others were showing broken images
  - These images were incorrectly marked as 'gallery' during Immich restore migration
  - Created migration to promote sole gallery images to primary role
  - Updated has_primary_image flags for all affected POIs
  - All 37 POIs now display thumbnails correctly in Results, Map, and Sidebar

## [1.31.0] - 2026-04-09

### Changed
- **Auth bypass architecture**: Moved from container-baked to environment-file based for better separation of concerns (#199)
  - Development: `./run.sh start` enables auth bypass via `~/.rotv/environment` (localhost only)
  - Testing: `./run.sh test` uses normal authentication (tests can validate auth properly)
  - Production: Container no longer has hardcoded test configuration
  - CI: Auth bypass injected via environment variables in test workflow

### Fixed
- **POI Edit UI**: Fixed white screen crash when entering Edit mode (missing `showImage` prop in EditView component)
- **PostGIS installation**: Added fallback to handle RHEL 10 dependency regression (libboost_serialization.so.1.83.0 unavailable as of 2026-04-09)
- **Test isolation**: Properly mock node-fetch module in serperService tests to prevent real API calls during testing

### Technical
- Removed `getGeographicContext` as standalone function (inlined into `searchNewsUrls` to eliminate single-use helper)
- Created issue #200 to track POI image restoration after Immich migration failure

## [1.30.1] - 2026-04-05

### Fixed
- **Mosaic positioning**: Now renders at sidebar top (between header and tabs) instead of inside Info tab
- **POI type unification**: All POI types (destinations, linear features, virtual) now use identical media handling code
- **Mobile navigation**: Restored POI navigation chevron buttons that were accidentally removed
- **Primary image indicators**: Added grey star in mosaic, gold badge in lightbox
- **Lightbox navigation**: Now stays on same image when setting it as primary (was jumping to different index)
- **Event-driven updates**: Async badge and count updates work correctly across all components
- **Media deletion**: Wrapped in database transaction for data integrity, implements eventual consistency for image server
- **Security**: Added error handling for JSON.parse, removed internal error details from responses, removed hardcoded admin email
- **Code quality**: Re-enabled React.StrictMode, removed 4,387 lines of AI-generated summary litter

### Changed
- Caption length limit increased from 200 to 2000 characters (migration 017)
- Media deletion returns 202 Accepted when image server cleanup is pending (eventual consistency)

### Technical
- Created issue #184 to track long-term POI type architecture refactor
- Created issue #186 to track background cleanup job for orphaned image server assets

## [1.30.0] - 2026-04-04

### Added
- Multi-image POI support with mosaic display and lightbox viewer (#181)
- Support for images, videos, and YouTube embeds per POI
- Facebook-style mosaic layout (primary + 2 most liked images)
- Full-screen lightbox viewer with keyboard navigation
- User-submitted media with moderation workflow
- Admin moderation dashboard for media approval
- Like system for media (influences mosaic display)
- Rate limiting on asset proxy endpoints (100 req/15min per IP)
- In-memory mosaic caching (5min TTL with auto-invalidation)
- Database migration 015: poi_media table
- Database migration 016: Data integrity constraints
- 15 new integration tests for POI media functionality

### Fixed
- OAuth endpoints now return 501 instead of crashing when not configured
- Asset proxy returns proper HTTP status codes (404, 503) for better error handling

### Security
- SSRF protection via asset ID validation
- Path traversal prevention in filename sanitization
- Race condition prevention for primary image assignment
- Rate limiting to prevent DoS attacks on asset proxy

### Performance
- In-memory caching reduces database load for mosaic queries
- Optimized indexes for moderation queue and media retrieval
- Streaming proxy for efficient asset delivery

## [1.29.2] - 2026-03-30

### Fixed
- Pre-existing fixes and improvements (details in git history)

---

## Release Process

1. **Merge PR to master** - Ensure all tests pass
2. **Create release tag** - `git tag -a vX.Y.Z -m "Release vX.Y.Z: Description"`
3. **Push tag** - `git push origin vX.Y.Z`
4. **Update CHANGELOG.md** - Add entry under [Unreleased] → [X.Y.Z]
5. **Create GitHub Release** - `gh release create vX.Y.Z --notes-file release-notes.md`

## Versioning Guidelines

- **MAJOR** (X.0.0) - Incompatible API changes, major feature overhauls
- **MINOR** (1.X.0) - New features, backwards-compatible functionality
- **PATCH** (1.0.X) - Bug fixes, backwards-compatible improvements

[Unreleased]: https://github.com/crunchtools/rotv/compare/v1.72.1...HEAD
[1.72.1]: https://github.com/crunchtools/rotv/releases/tag/v1.72.1
[1.72.0]: https://github.com/crunchtools/rotv/releases/tag/v1.72.0
[1.71.1]: https://github.com/crunchtools/rotv/releases/tag/v1.71.1
[1.71.0]: https://github.com/crunchtools/rotv/releases/tag/v1.71.0
[1.70.0]: https://github.com/crunchtools/rotv/releases/tag/v1.70.0
[1.69.3]: https://github.com/crunchtools/rotv/releases/tag/v1.69.3
[1.69.1]: https://github.com/crunchtools/rotv/releases/tag/v1.69.1
[1.31.0]: https://github.com/crunchtools/rotv/compare/v1.30.1...v1.31.0
[1.30.1]: https://github.com/crunchtools/rotv/compare/v1.30.0...v1.30.1
[1.30.0]: https://github.com/crunchtools/rotv/compare/v1.29.2...v1.30.0
[1.29.2]: https://github.com/crunchtools/rotv/releases/tag/v1.29.2
