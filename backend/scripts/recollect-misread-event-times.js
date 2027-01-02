#!/usr/bin/env node
// One-off: correct cmnh.org events whose morning start was stored as UTC instead of
// Eastern (#970). Re-renders each event's page, bypassing the forever-cache, and changes
// a row only when the page's JSON-LD start proves the stored one is that misread. Rows
// already right, edited by hand or rescheduled are left alone, so it is safe to rerun.
//
//   node scripts/recollect-misread-event-times.js --dry-run
//   node scripts/recollect-misread-event-times.js
import pg from 'pg';
import { extractPageContent } from '../services/contentExtractor.js';
import { loadEgressConfig, routePlan } from '../services/egressRoutes.js';
import { correctMisreadTimes } from '../services/misreadEventTimes.js';

const { Pool } = pg;

const DRY_RUN = process.argv.includes('--dry-run');
const PAGE_DELAY_MS = 2000;

/** Reads standard PG* env vars (PGHOST/PGUSER/PGPASSWORD/...); no hardcoded credentials. */
const pool = new Pool();

// CLI output: this script's report is its stdout
const say = (line) => process.stdout.write(`${line}\n`);
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const iso = (date) => date?.toISOString() ?? 'none';

/** Renders over the route the collector uses for the site, short of the capped residential one. */
async function render(url) {
  await loadEgressConfig(pool);
  const egress = routePlan(url).chain.find(route => route !== 'residential');
  return extractPageContent(url, { egress });
}

/** Writes the corrected times unless the row's start changed since it was read. */
async function save(event, times) {
  const { rowCount } = await pool.query(
    `UPDATE poi_events
     SET start_date = $1, end_date = $2, updated_at = NOW(),
         publication_date = CASE WHEN publication_date = start_date THEN $1 ELSE publication_date END
     WHERE id = $3 AND start_date = $4`,
    [times.start, times.end, event.id, event.start_date]
  );
  return rowCount === 1;
}

async function main() {
  const { rows } = await pool.query(`
    SELECT id, title, source_url, start_date, end_date
    FROM poi_events
    WHERE source_url ~* '^https?://([^/]+\\.)?cmnh\\.org(/|$)'
      AND start_date IS NOT NULL
    ORDER BY source_url, id
  `);

  const byUrl = new Map();
  for (const row of rows) {
    if (!byUrl.has(row.source_url)) byUrl.set(row.source_url, []);
    byUrl.get(row.source_url).push(row);
  }
  say(`${rows.length} events across ${byUrl.size} pages${DRY_RUN ? ' (dry run)' : ''}`);

  let corrected = 0;
  let unreachable = 0;
  let noStart = 0;
  for (const [url, events] of byUrl) {
    const page = await render(url);
    await sleep(PAGE_DELAY_MS);
    if (!page.reachable) {
      unreachable++;
      say(`UNREACHABLE ${url} (${page.reason || 'no content'})`);
      continue;
    }
    if (!page.ogDates?.eventStartDate) {
      noStart++;
      say(`NO JSON-LD START ${url}`);
      continue;
    }

    for (const event of events) {
      const times = correctMisreadTimes(event, page.ogDates);
      if (!times) continue;
      if (!DRY_RUN && !await save(event, times)) {
        say(`#${event.id} ${event.title}: changed since it was read, left alone`);
        continue;
      }
      corrected++;
      say(`#${event.id} ${event.title}\n  page: ${page.ogDates.eventStartDate} to ${page.ogDates.eventEndDate || 'no end'}\n  was:  ${iso(event.start_date)} to ${iso(event.end_date)}\n  now:  ${iso(times.start)} to ${iso(times.end)}`);
    }
  }

  say(`\n${corrected} events corrected, ${unreachable} unreachable pages, ${noStart} pages without a JSON-LD start`);
}

await main();
await pool.end();
// The shared Playwright browser pool keeps the event loop alive
process.exit(0);
