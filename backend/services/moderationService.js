import { generateTextWithCustomPrompt } from './llmService.js';
import { renderPage } from './renderPage.js';
import { logInfo, logError, flush as flushJobLogs } from './jobLogger.js';
import { parseDateTime, localToUTC, scoreDateConsensus, extractUrlDate, easternDay, publicationJsonLdDates } from './dateExtractor.js';
import { AUTO_PUBLISHER_USER_ID } from '../utils/systemUsers.js';
import { invalidateMosaicCache } from '../utils/mosaicCache.js';
import { scoreDate, normalizeRenderUrl } from './newsService.js';
import { bestNewsMatch, bestEventMatch, newsPairMatch, eventPairMatch, withThresholds, MODERATION_NEWS_THRESHOLDS } from './dedup/index.js';
import { loadMatchContext, findNewsCandidates, findEventCandidates } from './dedup/candidates.js';
import { denyReason, sweepDenyLists, loadListSetting } from './filterLists.js';
import { getReassignmentCandidates } from './geoService.js';
import { getNamedPoiCandidates } from './poiNameMatch.js';
import { newsRelevanceCriteria } from './newsPipelines.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('Moderation');

const TABLE_MAP = {
  news: 'poi_news',
  event: 'poi_events',
  photo: 'poi_media'
};

// Content type arrives from admin requests and MCP tool calls; only a TABLE_MAP key
// may select a table name.
function tableFor(contentType) {
  if (!Object.hasOwn(TABLE_MAP, contentType)) {
    throw new Error(`Unknown content type: ${contentType}`);
  }
  return TABLE_MAP[contentType];
}

// blocklistSet entries are URL prefixes (domain or domain+path), matched as startsWith.
// trustedSet entries are hostnames only.
export function getDomainReputation(url, trustedSet = new Set(), blocklistSet = new Set()) {
  if (!url) return 'unknown';
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const normalizedUrl = (hostname + parsed.pathname).toLowerCase().replace(/\/+$/, '');
    if (trustedSet.has(hostname)) return 'trusted';
    for (const entry of blocklistSet) {
      if (normalizedUrl.startsWith(entry.replace(/^www\./, ''))) return 'blocklisted';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * SSRF protection for URLs the server is about to fetch.
 * @param {string} urlStr the URL to check
 * @returns {boolean} false for anything unparseable, non-http(s), localhost,
 *   a private or link-local IPv4 address, or a cloud metadata endpoint
 */
export function isSafePublicUrl(urlStr) {
  if (!URL.canParse(urlStr)) return false;
  const parsed = new URL(urlStr);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return false;
  if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal') return false;
  const parts = hostname.split('.');
  if (parts.length === 4 && parts.every(p => /^\d+$/.test(p))) {
    const [a, b] = parts.map(Number);
    if (a === 10) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 0) return false;
  }
  return true;
}

// Relevance criteria for events. News uses per-pipeline criteria from newsPipelines.js
// (Current News vs Historical News, spec 044).
const EVENT_RELEVANCE_CRITERIA = `Is this content a good fit for this guide?

APPROVE if the SUBJECT relates to the Cuyahoga Valley / Northeast Ohio outdoors —
nature, trails, hiking, biking, paddling, outdoor recreation, conservation, ecology,
wildlife, park operations, land management, environmental education, local/regional
history, scenic destinations and waterfalls, or outdoor arts/music events at a park or
nature organization. This INCLUDES, equally:
- News, announcements, and press releases
- Events and scheduled excursions/tours/rides (even recurring ones)
- Evergreen and descriptive content — trail write-ups, destination and "things to do"
  guides, historical features and local legends, scenic-spot descriptions, hike recaps
- Old content — a 2021 trail-opening article or a decades-old history piece is valid

Good, on-topic regional outdoor/park/history content is valuable to this guide whether
or not it reports a specific "happening." Do NOT reject it merely for being a
description, a reference page, a list, or evergreen rather than breaking news.

REJECT only if the content is genuinely a poor fit:
- Off-topic for an outdoor/park/history guide — a religious service or worship gathering,
  a political rally or partisan event, a private party/wedding/corporate rental, a purely
  commercial product/service listing, or a general community event unrelated to nature,
  parks, or regional history (e.g. book clubs, support groups, fitness classes, galas)
- Spam, navigation chrome, an error page, or content with no discernible subject

On-topic content about the parks, trails, nature, or history of the region is relevant
even when it is purely descriptive.`;

async function runContentRelevanceVotes(pool, { title, description, poiName, contentType, criteria = EVENT_RELEVANCE_CRITERIA }, numVotes = 3) {
  const prompt = `You are evaluating content for "Roots of The Valley," a guide to Cuyahoga Valley National Park and the surrounding region including Cleveland Metroparks, Summit Metro Parks, and other nearby parks, trails, and outdoor recreation areas.

Title: "${title}"
Summary: "${description || '(none)'}"
Filed under: ${poiName || '(unknown)'} (the place whose search found this — a guess, not a fact about the content)
Type: ${contentType}

${criteria}

Judge ONLY topical fit here — do NOT reject for geography. Whether the subject is
physically in Northeast Ohio is decided by a separate region check, not this vote.

IMPORTANT: judge by SUBJECT, not venue. An off-topic event (a wedding, a political
rally) held at a park is still a reject.

Also judge "about_poi": is this content specifically about "${poiName || '(unknown)'}"
— either named directly or located there? Go only by what the title and summary say;
never assume the content happens there because it was filed there. Set about_poi false
when the content is really about a different, broader, or neighboring place, including
a similarly named one (a story about a monument is not about a house that shares the
name), or about somewhere else entirely.

Return ONLY valid JSON: {"relevant": true, "about_poi": true, "reasoning": "one sentence why"}`;

  const results = await Promise.all(
    Array.from({ length: numVotes }, () =>
      generateTextWithCustomPrompt(pool, prompt, { maxOutputTokens: 128, thinkingBudget: 0 })
        .then(r => {
          const raw = (r || '').trim().replace(/^```json\s*/, '').replace(/\s*```$/, '');
          try {
            const parsed = JSON.parse(raw);
            return { relevant: !!parsed.relevant, about_poi: !!parsed.about_poi, reasoning: parsed.reasoning || '' };
          } catch (err) {
            logger.debug(`Discarding unparseable relevance vote (${err.message}): ${raw.slice(0, 200)}`);
            return null;
          }
        })
        .catch(err => {
          logger.warn(`Relevance vote failed: ${err.message}`);
          return null;
        })
    )
  );
  return results.filter(Boolean);
}

// Region gate (spec 041): a dedicated geography check, independent of topical
// relevance. Relevance asks "is the SUBJECT on-topic"; Region asks "is the subject
// physically IN Northeast Ohio." Split out because a geographically-broad entity POI
// (e.g. "US Coast Guard") made out-of-region content pass the relevance gate via
// about_poi — the voters correctly saw it was out of region, but that judgment had
// nowhere to bind. Now it is its own gate. Mirrors the relevance voter: 3 votes,
// consensus decided by the caller.
/**
 * Build the geography-voting prompt for one queue item. Exported so the prompt's
 * guardrails can be unit-tested without an LLM call.
 *
 * @param {object} item
 * @param {string} item.title - The item's title, shown to the voter verbatim.
 * @param {string|null} [item.description] - Summary or snippet; "(none)" when absent.
 * @param {string|null} [item.poiName] - POI the item was filed under, labelled in the
 *   prompt as a search guess rather than evidence of location; "(unknown)" when absent.
 * @returns {string} Prompt instructing the voter to return {"in_region",
 *   "ambiguous_agency", "reasoning"}. ambiguous_agency marks a generically named
 *   agency with no geographic anchor, which evaluateRegionGate routes to review
 *   rather than letting it auto-reject.
 */
export function buildRegionPrompt({ title, description, poiName }) {
  return `You are checking the GEOGRAPHY of content for "Roots of The Valley," a guide to the Cuyahoga Valley region of Northeast Ohio — Cuyahoga and Summit counties and the immediately adjacent counties (Medina, Lorain, Lake, Geauga, Portage, Stark, Wayne). The core is Cuyahoga Valley National Park, Cleveland Metroparks, Summit Metro Parks, and the cities of Cleveland and Akron.

Title: "${title}"
Summary: "${description || '(none)'}"
Filed under: ${poiName || '(unknown)'} (the place whose search found this — a guess, not evidence of where the content takes place)

Is the SUBJECT of this content physically located IN that Northeast Ohio region?

Judge by WHERE the subject or events actually take place, NOT by the name of the
organization. A national or multi-state organization's activity in another place is
OUT of region even when that organization also has a local presence — e.g. a Coast
Guard change-of-command ceremony in Virginia, or a national park in another state,
is out of region even though the Coast Guard or the Park Service also operates here.

A title or summary that names another city, state, or area (e.g. "events in the
Wilmington area") places the subject there: OUT of region, whatever it was filed under.

When the location is genuinely unclear and there is no signal placing the subject
outside the region, lean IN — regional collection already scoped the source.

That lean-IN does NOT apply to a generically named public agency. Ohio has many
similarly named park districts: "MetroParks" or "Metroparks" on its own could be
Butler County, Toledo, Mahoning County, Lorain County, Lake, Cleveland or Summit,
and the same holds for a bare "Park District", "Metro Parks" or "County Parks".
When the subject is an agency of that kind and NO city, county, park, trail or
street address anywhere in the content places it inside the counties listed above,
set "in_region": false and "ambiguous_agency": true. A regional-sounding name is
not a location, but it is not proof of being elsewhere either — that combination
sends the item to a human instead of rejecting it.

Set "ambiguous_agency": true ONLY for that case: an agency name that could belong
to several Ohio regions with nothing in the content to place it. When you can see
the subject is elsewhere — another city, county or state is named, or the agency is
unmistakably out of region — set "in_region": false and leave "ambiguous_agency" false.

Return ONLY valid JSON: {"in_region": true, "ambiguous_agency": false, "reasoning": "one sentence why"}`;
}

async function runRegionVotes(pool, { title, description, poiName }, numVotes = 3) {
  const prompt = buildRegionPrompt({ title, description, poiName });

  const results = await Promise.all(
    Array.from({ length: numVotes }, () =>
      generateTextWithCustomPrompt(pool, prompt, { maxOutputTokens: 128, thinkingBudget: 0 })
        .then(r => {
          const raw = (r || '').trim().replace(/^```json\s*/, '').replace(/\s*```$/, '');
          try {
            const parsed = JSON.parse(raw);
            return {
              in_region: !!parsed.in_region,
              ambiguous_agency: !!parsed.ambiguous_agency,
              reasoning: parsed.reasoning || ''
            };
          } catch (err) {
            logger.debug(`Discarding unparseable region vote (${err.message}): ${raw.slice(0, 200)}`);
            return null;
          }
        })
        .catch(err => {
          logger.warn(`Region vote failed: ${err.message}`);
          return null;
        })
    )
  );
  return results.filter(Boolean);
}

/**
 * Reassignment options for the Tier-2 POI gate, in the order the router sees them: the
 * POIs the content names outright (issue #713), then the assigned POI's owner org and
 * containing boundary. A POI appears once, under its first role.
 *
 * @param {{owner: {id:number,name:string}|null, boundary: {id:number,name:string}|null}} candidates
 * @param {Array<{id:number,name:string}>} [named] - POIs named in the content, best first
 * @returns {Array<{key:string,id:number,name:string,label:string}>} key is the router's
 *   answer for that option: "named_1", "named_2", ..., "owner", "boundary"
 */
export function buildPoiOptions(candidates, named = []) {
  const options = [];
  const add = (key, poi, label) => {
    if (poi && !options.some(o => o.id === poi.id)) options.push({ key, id: poi.id, name: poi.name, label });
  };
  named.forEach((poi, i) => add(`named_${i + 1}`, poi, 'named in the content'));
  add('owner', candidates.owner, 'the organization that owns the assigned place');
  add('boundary', candidates.boundary, 'the park/area the assigned place sits within');
  return options;
}

// Tier-2 POI gate: ask which place the content actually belongs to — the assigned POI,
// one of the options, or none. Single call. A failed call is "none": the item goes to
// manual review rather than passing on votes the gate has reason to doubt.
async function assignBestPoi(pool, { title, description, poiName }, options) {
  const keys = ['assigned', ...options.map(o => o.key), 'none'];
  const optionText = [
    `- "assigned": the content is about "${poiName || '(unknown)'}"`,
    ...options.map(o => `- "${o.key}": the content is about "${o.name}" (${o.label})`),
    `- "none": none of the above`
  ].join('\n');

  const prompt = `You are routing a news/event item to the correct place for "Roots of The Valley."

Title: "${title}"
Summary: "${description || '(none)'}"

Which one is this content most about? Choose exactly one:
${optionText}

Pick the most specific place the content is actually about. A place the title names
beats a nearby, similarly named, or parent place it does not name. A place mentioned
only in passing (the owner of the land, the city) is not the subject.

Return ONLY valid JSON: {"choice": "${keys.join('|')}"}`;

  try {
    const r = await generateTextWithCustomPrompt(pool, prompt, { maxOutputTokens: 64, thinkingBudget: 0 });
    const raw = (r || '').trim().replace(/^```json\s*/, '').replace(/\s*```$/, '');
    const choice = JSON.parse(raw).choice;
    return keys.includes(choice) ? choice : 'none';
  } catch (err) {
    logger.warn(`POI routing failed: ${err.message}`);
    return 'none';
  }
}

// Date gate: a date passes when it is present, not in the future, plausible (year at or
// above the floor — catches hallucinated 1800s values), AND has consensus at/above the
// threshold. Age is never penalized. Source reputation carries no weight here: an official
// domain with a weak machine-readable date goes to manual review like any other source.
// JSON-LD dates for a fresh render: an event is dated by its Event startDate, news by its
// publication dates.
function jsonLdDatesFor(contentType, ogDates) {
  if (contentType === 'event') return ogDates.eventStartDate ? [ogDates.eventStartDate] : [];
  return publicationJsonLdDates(ogDates);
}

// Events store date_signals as { start, end }; news stores the signals at the top level.
// Reading events at the top level scored nothing and wiped the event's date.
export function rescoreFromSignals(contentType, dateSignals) {
  const signals = (contentType === 'event' ? dateSignals?.start : dateSignals) || {};
  return scoreDateConsensus(
    {
      jsonLd: signals.jsonLd || [], meta: signals.meta || [], timeTags: signals.timeTags || [],
      url: signals.url || null, searchDate: signals.searchDate || null, social: signals.social || []
    },
    signals.llmVotes || []
  );
}

export function evaluateDateGate(effectiveDate, dateScore, { threshold, floorYear, allowFuture = false, now = new Date() }) {
  if (!effectiveDate) {
    return { verdict: 'review', reason: 'No publication date' };
  }
  const parsed = new Date(effectiveDate);
  if (Number.isNaN(parsed.getTime())) {
    return { verdict: 'review', reason: 'Unparseable publication date' };
  }
  // Compare Eastern calendar days, not instants: date-only news is stored at noon
  // Eastern, so a same-day article swept at 7 AM used to read as "future" and stall.
  if (!allowFuture && easternDay(parsed) > easternDay(now)) {
    return { verdict: 'review', reason: `Future publication date ${effectiveDate}` };
  }
  const year = parsed.getUTCFullYear();
  if (year < floorYear) {
    return { verdict: 'review', reason: `Implausible year ${year} (below ${floorYear})` };
  }
  if (dateScore >= threshold) {
    return { verdict: 'pass', reason: `Date consensus ${dateScore}/${threshold}` };
  }
  return { verdict: 'review', reason: `Low date confidence ${dateScore}/${threshold}` };
}

// Region gate consensus (spec 041). Pure so it can be unit-tested. Requires 3 votes:
// unanimous in-region passes, unanimous out-of-region fails (→ reject), anything else
// (a split, or too few votes) goes to manual review. This is the gate that binds the
// geographic judgment the relevance voters were already making but had no place to use.
export function evaluateRegionGate(regionVotes) {
  const total = regionVotes.length;
  const inCount = regionVotes.filter(v => v.in_region).length;
  if (total < 3) {
    return { verdict: 'review', reason: `Region inconclusive (${inCount}/${total} in)` };
  }
  if (inCount === total) {
    return { verdict: 'pass', reason: `Region ${inCount}/${total} in` };
  }
  if (inCount === 0) {
    // An out-of-region verdict auto-rejects, so it needs positive evidence the subject
    // is elsewhere. When the voters only saw an agency name that could belong to several
    // Ohio regions (news #8309, a bare "MetroParks"), absence of a local anchor is not
    // that evidence: route it to a human rather than silently dropping local content
    // whose own post never named a city.
    const ambiguous = regionVotes.filter(v => v.ambiguous_agency).length;
    if (ambiguous * 2 > total) {
      return { verdict: 'review', reason: `Ambiguous agency name, no location given (${ambiguous}/${total}): ${regionVotes.map(v => v.reasoning).filter(Boolean).join('; ')}` };
    }
    return { verdict: 'fail', reason: `Unanimous out of region (${regionVotes.map(v => v.reasoning).filter(Boolean).join('; ')})` };
  }
  return { verdict: 'review', reason: `Region split ${inCount}/${total} in` };
}

// POI gate (three tiers). Returns the verdict plus newPoiId for a Tier-2 reassignment,
// applied by the caller's write. Never rejects.
// Tier 1 trusts the about_poi votes only when the content names no other POI: the voters
// wave through a similarly named neighbor (a John Brown Monument story filed under John
// Brown House), so another named POI always goes to the router, even when the assigned
// POI is named too. (issue #713)
// deniedPoiIds never become a reassignment target; that would defeat the hard-reject
// deny check, which ran once against the original poi_id. Such an item drops to Tier 3.
async function evaluatePoiGate(pool, row, votes, deniedPoiIds = new Set()) {
  const noChange = { reassigned_from: null, reassigned_to: null, newPoiId: null };
  const total = votes.length;
  const aboutCount = votes.filter(v => v.about_poi).length;
  const majorityAbout = total > 0 && aboutCount * 2 >= total;

  const item = { title: row.title, description: row.description };
  const named = await getNamedPoiCandidates(pool, item, { excludeIds: new Set([...deniedPoiIds, row.poi_id]) });

  if (majorityAbout && named.length === 0) {
    return { verdict: 'pass', tier: 1, reason: `About assigned POI (${aboutCount}/${total} votes)`, ...noChange };
  }

  const candidates = await getReassignmentCandidates(pool, row.poi_id);
  if (candidates.owner && deniedPoiIds.has(candidates.owner.id)) candidates.owner = null;
  if (candidates.boundary && deniedPoiIds.has(candidates.boundary.id)) candidates.boundary = null;
  const options = buildPoiOptions(candidates, named);
  if (options.length === 0) {
    return { verdict: 'review', tier: 3, reason: 'Not about assigned POI; no named, owner, or boundary candidate', ...noChange };
  }

  const choice = await assignBestPoi(pool, { ...item, poiName: row.poi_name }, options);
  if (choice === 'assigned') {
    return { verdict: 'pass', tier: 1, reason: 'Confirmed about assigned POI', ...noChange };
  }
  const target = options.find(o => o.key === choice);
  if (target) {
    return {
      verdict: 'pass', tier: 2,
      reason: `Reassigned to ${target.name} (${target.label})`,
      reassigned_from: row.poi_id, reassigned_to: target.id, newPoiId: target.id
    };
  }
  return { verdict: 'review', tier: 3, reason: 'Not confidently about the assigned POI or any candidate', ...noChange };
}

/**
 * The published item this one most likely duplicates, at any POI. A news match
 * under moderation's strict thresholds, or any event match, is `strict` and
 * rejects; a news match only under the digest's looser thresholds is recorded
 * on the item for the editor.
 * @param {import('pg').Pool} pool
 * @param {'news'|'event'} contentType
 * @param {object} row the item, with its summary or description in `description`
 * @returns {Promise<{strict: boolean, reason: string, score: number, of: object}|null>}
 */
async function findDuplicate(pool, contentType, row) {
  if (contentType === 'event') {
    const candidates = await findEventCandidates(pool, row);
    const match = bestEventMatch(row, candidates, await loadMatchContext(pool));
    return match && { ...match, strict: true };
  }
  const item = { ...row, summary: row.description };
  const candidates = await findNewsCandidates(pool, item);
  if (!candidates.length) return null;
  const ctx = await loadMatchContext(pool);
  const strict = bestNewsMatch(item, candidates, withThresholds(ctx, { news: MODERATION_NEWS_THRESHOLDS }));
  if (strict) return { ...strict, strict: true };
  const loose = bestNewsMatch(item, candidates, ctx);
  return loose && { ...loose, strict: false };
}

export async function processItem(pool, contentType, contentId, { forceStatus = null, runId = null } = {}) {
  const itemRunId = runId || Math.floor(Date.now() / 1000);
  logger.info(`Processing ${contentType} #${contentId}${forceStatus ? ` (forced → ${forceStatus})` : ''}`);

  const settingsRows = await pool.query(
    `SELECT key, value FROM admin_settings WHERE key IN ('moderation_news_date_threshold', 'moderation_date_floor_year')`
  );
  const settings = Object.fromEntries(settingsRows.rows.map(r => [r.key, r.value]));
  const parsedNewsThreshold = parseInt(settings.moderation_news_date_threshold);
  const newsDateThreshold = Number.isNaN(parsedNewsThreshold) ? 4 : parsedNewsThreshold;
  const parsedFloorYear = parseInt(settings.moderation_date_floor_year);
  const dateFloorYear = Number.isNaN(parsedFloorYear) ? 2010 : parsedFloorYear;
  // Deny-listed POIs must never be a reassignment target (POI gate Tier 2).
  const deniedPoiIds = new Set((await loadListSetting(pool, 'news_collection_excluded_pois')).map(Number).filter(Number.isInteger));

  if (contentType === 'news' || contentType === 'event') {
    const table = contentType === 'news' ? 'poi_news' : 'poi_events';
    const descField = contentType === 'news' ? 'summary' : 'description';
    const extraFields = contentType === 'event'
      ? ', t.start_date, t.content_source, t.location_details, t.venue_poi_id'
      : ', t.pipeline, t.from_snippet, t.collection_date, t.source_name';

    const itemQuery = await pool.query(
      `SELECT t.id, t.poi_id, t.title, t.${descField} AS description, t.source_url, t.publication_date,
              t.date_consensus_score, t.rendered_content, t.date_signals, p.name as poi_name,
              p.news_score_threshold, p.events_score_threshold, p.news_url, p.events_url${extraFields}
       FROM ${table} t
       LEFT JOIN pois p ON t.poi_id = p.id
       WHERE t.id = $1`, [contentId]
    );
    if (!itemQuery.rows.length) return;
    const row = itemQuery.rows[0];

    // Duplicate check (spec 054), before the LLM votes so a duplicate costs nothing.
    // It runs on the item's current POI; the signals that match across POIs (link,
    // headline, outlet, name) do not depend on where the POI gate puts it.
    const duplicate = await findDuplicate(pool, contentType, row);
    if (duplicate?.strict && !forceStatus) {
      const of = duplicate.of;
      await pool.query(
        `UPDATE ${table} SET moderation_processed = true, ai_reasoning = $1, moderation_status = 'rejected' WHERE id = $2`,
        [`Rejected: duplicate of approved ${contentType} #${of.id} (${duplicate.reason})`, contentId]
      );
      logger.info(`${contentType} #${contentId}: rejected (duplicate of #${of.id}, ${duplicate.reason})`);
      logInfo(itemRunId, 'moderation', null, row.title, `Rejected ${contentType} #${contentId}: duplicate of #${of.id} (${duplicate.reason})`, { completed: true });
      return;
    }

    const requiresUrl = contentType === 'news' || row.content_source !== 'human';
    if (requiresUrl && (!row.source_url || !row.source_url.trim())) {
      await pool.query(
        `UPDATE ${table} SET moderation_processed = true, ai_reasoning = $1, moderation_status = 'rejected' WHERE id = $2`,
        [`Rejected: no source URL`, contentId]
      );
      logger.info(`${contentType} #${contentId}: rejected (no source URL)`);
      logInfo(itemRunId, 'moderation', null, row.title, `Rejected ${contentType} #${contentId}: no source URL`, { completed: true });
      return;
    }

    // Hard-reject deny lists (POI deny list, content deny list) — see filterLists.js.
    const reason = await denyReason(pool, contentType, row);
    if (reason) {
      await pool.query(
        `UPDATE ${table} SET moderation_processed = true, ai_reasoning = $1, moderation_status = 'rejected' WHERE id = $2`,
        [reason, contentId]
      );
      logger.info(`${contentType} #${contentId}: ${reason}`);
      logInfo(itemRunId, 'moderation', null, row.title, `Rejected ${contentType} #${contentId}: ${reason}`, { completed: true });
      return;
    }

    // Per-POI threshold only applies when item came from the POI's configured URL
    const poiConfigUrl = contentType === 'news' ? row.news_url : row.events_url;
    const poiThreshold = contentType === 'news' ? row.news_score_threshold : row.events_score_threshold;
    // A malformed URL on either side means "not from the configured source".
    const fromConfiguredUrl = URL.canParse(row.source_url) && URL.canParse(poiConfigUrl)
      && new URL(row.source_url).origin === new URL(poiConfigUrl).origin;
    const effectiveThreshold = (fromConfiguredUrl && poiThreshold != null) ? poiThreshold : newsDateThreshold;

    let dateScore = row.date_consensus_score || 0;
    let newScore = dateScore;
    let newDate = null;
    let rescoredDate = false;

    if (dateScore < effectiveThreshold || forceStatus) {
      logger.info(`${contentType} #${contentId}: rescoring (current score=${dateScore}, threshold=${effectiveThreshold})`);
      logInfo(itemRunId, 'moderation', null, row.title, `Rescoring ${contentType} #${contentId} (score=${dateScore})`);

      try {
        let consensus;
        if (row.date_signals) {
          consensus = rescoreFromSignals(contentType, row.date_signals);
        } else {
          let pageContent = null;
          let ogDates = {};
          if (row.source_url && isSafePublicUrl(row.source_url)) {
            try {
              const renderUrl = normalizeRenderUrl(row.source_url);
              const extracted = await renderPage(pool, renderUrl, { timeout: 30000, hardTimeout: 60000 });
              if (extracted.reachable && extracted.markdown && extracted.markdown.length >= 200) {
                pageContent = extracted.rawText || extracted.markdown;
                ogDates = extracted.ogDates || {};
              }
            } catch (err) {
              logger.error(`${contentType} #${contentId}: page extraction failed: ${err.message}`);
              logError(itemRunId, 'moderation', null, row.title, `Page extraction failed: ${err.message}`);
            }
          }
          consensus = await scoreDate(pool, {
            title: row.title, description: row.description,
            pageContent,
            threshold: effectiveThreshold,
            sources: {
              jsonLd: jsonLdDatesFor(contentType, ogDates),
              meta: [ogDates.publishedTime, ogDates.parselyPubDate, ogDates.dcDate].filter(Boolean),
              timeTags: ogDates.timeDates || [],
              url: extractUrlDate(row.source_url),
              social: ogDates.socialDates || []
            }
          });
        }

        if (consensus.date) {
          // Promote date-only to noon Eastern so TIMESTAMPTZ display never shifts the calendar day
          // when viewed from any US timezone (worst case: AKST is UTC-9)
          if (/^\d{4}-\d{2}-\d{2}$/.test(consensus.date)) {
            const noon = parseDateTime(consensus.date + 'T12:00:00', 'America/New_York');
            newDate = noon ? noon + 'Z' : consensus.date;
          } else {
            newDate = consensus.date;
          }
          newScore = consensus.score;
          rescoredDate = true;
        }

        logInfo(itemRunId, 'moderation', null, row.title,
          `Rescored ${contentType} #${contentId}: ${newDate || 'none'} (score=${newScore}, sources=${JSON.stringify(consensus.sourceMap)})`);
      } catch (err) {
        logger.error(`${contentType} #${contentId}: date scoring failed: ${err.message}`);
        logError(itemRunId, 'moderation', null, row.title, `Date scoring failed: ${err.message}`);
      }
    }

    let relevanceVotes = [], regionVotes = [];
    // Fix: a vote counts as affirmative if the content is relevant to the guide's
    // mission OR specifically about this POI. Content genuinely about a mapped POI
    // belongs even when the topic isn't a classic outdoor/nature/history match —
    // otherwise a commercial POI's own news (e.g. a brewery) is wrongly rejected
    // while regional content passes. The POI gate still handles reassignment when
    // about_poi is false. (PR #483 follow-up)
    // News: the pipeline's own criteria decide (Current News rejects trip reports about a
    // POI, so about_poi alone can't carry them). Events keep the about_poi override.
    const isAffirmativeVote = contentType === 'news'
      ? v => v.relevant
      : v => v.relevant || v.about_poi;
    let yesCount = 0, noCount = 0, inRegionCount = 0;
    try {
      // Relevance and region are independent LLM votes — run concurrently so the
      // extra gate adds no wall-clock latency (spec 041).
      [relevanceVotes, regionVotes] = await Promise.all([
        runContentRelevanceVotes(pool, {
          title: row.title, description: row.description,
          poiName: row.poi_name, contentType,
          ...(contentType === 'news' ? { criteria: newsRelevanceCriteria(row.pipeline) } : {})
        }),
        runRegionVotes(pool, {
          title: row.title, description: row.description, poiName: row.poi_name
        })
      ]);

      yesCount = relevanceVotes.filter(isAffirmativeVote).length;
      noCount = relevanceVotes.filter(v => !isAffirmativeVote(v)).length;
      inRegionCount = regionVotes.filter(v => v.in_region).length;
      logger.info(`${contentType} #${contentId}: relevance ${yesCount}/${relevanceVotes.length} yes, region ${inRegionCount}/${regionVotes.length} in`);
      logInfo(itemRunId, 'moderation', null, row.title,
        `Relevance ${contentType} #${contentId}: ${yesCount}/${relevanceVotes.length} yes; region ${inRegionCount}/${regionVotes.length} in`);
    } catch (err) {
      logger.error(`${contentType} #${contentId}: relevance/region voting failed: ${err.message}`);
      logError(itemRunId, 'moderation', null, row.title, `Relevance/region voting failed: ${err.message}`);
    }

    const unanimousYes = relevanceVotes.length >= 3 && yesCount === relevanceVotes.length;
    const strongNo = relevanceVotes.length >= 3 && yesCount <= 1;

    const effectiveDate = newDate || row.publication_date;

    // Four independent gates — auto-publish only when all four pass (spec 030 + 041).
    // Events legitimately carry future dates, so the future-date check is news-only.
    // Historical News is about the story, not when a page was posted, so its date is only
    // used for ordering and never blocks publishing (spec 044).
    const isHistorical = contentType === 'news' && row.pipeline === 'historical';
    const dateGate = isHistorical
      ? { verdict: 'pass', reason: 'Historical News: date not required' }
      : evaluateDateGate(effectiveDate, newScore,
        { threshold: effectiveThreshold, floorYear: dateFloorYear, allowFuture: contentType === 'event' });

    // 3/3 → pass, 0-1/3 → fail (auto-reject), 2/3 → review (human)
    const relevanceGate = unanimousYes
      ? { verdict: 'pass', reason: `Relevance ${yesCount}/${relevanceVotes.length} yes` }
      : strongNo
        ? { verdict: 'fail', reason: `Relevance ${yesCount}/${relevanceVotes.length} yes (${relevanceVotes.filter(v => !isAffirmativeVote(v)).map(v => v.reasoning).join('; ')})` }
        : { verdict: 'review', reason: `Relevance split ${yesCount}/${relevanceVotes.length} yes` };

    // Region gate (spec 041): geography, independent of topical relevance. A unanimous
    // out-of-region verdict rejects — this is what stops a national-org POI (US Coast
    // Guard) from publishing an out-of-state story that relevance/about_poi let through.
    const regionGate = evaluateRegionGate(regionVotes);

    // Skip the POI gate's extra lookup/LLM call when relevance or region already failed (we reject regardless).
    const poiGate = (relevanceGate.verdict === 'fail' || regionGate.verdict === 'fail')
      ? { verdict: 'review', tier: 0, reason: 'Not evaluated (relevance/region failed)', reassigned_from: null, reassigned_to: null, newPoiId: null }
      : await evaluatePoiGate(pool, row, relevanceVotes, deniedPoiIds);

    let resolvedStatus;
    if (forceStatus) {
      resolvedStatus = forceStatus;
    } else if (relevanceGate.verdict === 'fail' || regionGate.verdict === 'fail') {
      resolvedStatus = 'rejected';
    } else if (dateGate.verdict === 'pass' && relevanceGate.verdict === 'pass' && regionGate.verdict === 'pass' && poiGate.verdict === 'pass') {
      // Current News built from a search snippet never read the page; a human confirms it
      resolvedStatus = (contentType === 'news' && row.pipeline === 'current' && row.from_snippet) ? 'pending' : 'published';
    } else {
      resolvedStatus = 'pending';
    }

    const gates = {
      date: { verdict: dateGate.verdict, reason: dateGate.reason },
      relevance: { verdict: relevanceGate.verdict, reason: relevanceGate.reason, yes: yesCount, total: relevanceVotes.length },
      region: { verdict: regionGate.verdict, reason: regionGate.reason, in_region: inRegionCount, total: regionVotes.length },
      poi: { verdict: poiGate.verdict, tier: poiGate.tier, reason: poiGate.reason, reassigned_from: poiGate.reassigned_from, reassigned_to: poiGate.reassigned_to },
      // A likely duplicate under the digest's looser bar: recorded for the editor, not blocking.
      // The digest folds it at send time; on the site a second outlet's take is fine.
      ...(duplicate && { duplicate: { verdict: 'review', of: duplicate.of.id, reason: duplicate.reason, score: Number(duplicate.score.toFixed(2)) } })
    };
    const snippetHold = contentType === 'news' && row.pipeline === 'current' && row.from_snippet && resolvedStatus === 'pending'
      ? ' (snippet only, needs review)' : '';
    const reasoning = forceStatus
      ? `Forced to ${forceStatus}`
      : `${resolvedStatus}${snippetHold}${duplicate ? ` (possible duplicate of #${duplicate.of.id}, ${duplicate.reason})` : ''} — date: ${dateGate.verdict}; relevance: ${relevanceGate.verdict} (${yesCount}/${relevanceVotes.length}); region: ${regionGate.verdict} (${inRegionCount}/${regionVotes.length}); poi: ${poiGate.verdict}${poiGate.reassigned_to ? ` → #${poiGate.reassigned_to}` : ''}`;

    const autoModeratedBy = resolvedStatus !== 'pending' ? AUTO_PUBLISHER_USER_ID : null;
    const newPoiId = poiGate.newPoiId; // Tier-2 reassignment target, or null to keep current poi_id
    const gatesJson = JSON.stringify(gates);
    // publication_date is only overwritten when a rescore produced a new value; otherwise
    // COALESCE keeps the existing value (writing the old value back can corrupt a good timestamp).
    const pubDateUpdate = rescoredDate ? newDate : null;
    await pool.query(
      `UPDATE ${table} SET moderation_processed = true, moderation_status = $1,
              publication_date = COALESCE($2, publication_date), date_consensus_score = $3,
              ai_reasoning = $4, relevance_signals = $5, moderation_gates = $6::jsonb,
              poi_id = COALESCE($7, poi_id), moderation_date = CURRENT_TIMESTAMP,
              moderated_by = COALESCE($8, moderated_by),
              moderated_at = CASE WHEN $8 IS NOT NULL THEN CURRENT_TIMESTAMP ELSE moderated_at END
       WHERE id = $9${forceStatus ? '' : " AND moderation_status = 'pending' AND moderated_at IS NULL"}`,
      [resolvedStatus, pubDateUpdate, newScore, reasoning,
       relevanceVotes.length > 0 ? JSON.stringify(relevanceVotes) : null,
       gatesJson, newPoiId, autoModeratedBy, contentId]
    );

  } else if (contentType === 'photo') {
    // Photos go straight to manual review — an AI scoring pass isn't worth its cost given
    // photo_submissions has effectively zero volume. forceStatus (an admin explicitly
    // approving or rejecting) is still honored.
    const resolvedStatus = forceStatus || 'pending';
    await pool.query(
      `UPDATE photo_submissions SET moderation_status = $1, moderation_processed = true WHERE id = $2`,
      [resolvedStatus, contentId]
    );
    logger.info(`photo #${contentId}: → ${resolvedStatus} (manual review)`);
  }
}

export async function processPendingItems(pool) {
  const runId = Math.floor(Date.now() / 1000);
  const enabledQuery = await pool.query(
    "SELECT value FROM admin_settings WHERE key = 'moderation_enabled'"
  );
  if (enabledQuery.rows.length && enabledQuery.rows[0].value === 'false') {
    logger.info('Moderation disabled, skipping sweep');
    return { processed: 0 };
  }

  // Retroactively reject stored items matching any deny list (POI, content), so
  // adding to a list cleans up already-approved items, not just new ones.
  try {
    await sweepDenyLists(pool, { runId, logInfo });
  } catch (e) {
    logger.error('Deny-list sweep failed:', e.message);
  }

  // Per-cycle batch size is configurable so a monthly collection dump clears in a few
  // sweep cycles instead of grinding through 20 at a time (spec 030).
  const batchRow = await pool.query(
    "SELECT value FROM admin_settings WHERE key = 'moderation_sweep_batch_size'"
  );
  const parsedBatch = parseInt(batchRow.rows[0]?.value);
  const batchSize = Number.isNaN(parsedBatch) || parsedBatch <= 0 ? 50 : parsedBatch;

  const pendingNews = await pool.query(
    `SELECT id FROM poi_news WHERE moderation_status = 'pending' AND moderation_processed = false LIMIT $1`,
    [batchSize]
  );
  const pendingEvents = await pool.query(
    `SELECT id FROM poi_events WHERE moderation_status = 'pending' AND moderation_processed = false LIMIT $1`,
    [batchSize]
  );
  const pendingPhotos = await pool.query(
    `SELECT id FROM photo_submissions WHERE moderation_status = 'pending' AND moderation_processed = false LIMIT $1`,
    [batchSize]
  );
  const totalPending = pendingNews.rows.length + pendingEvents.rows.length + pendingPhotos.rows.length;

  if (totalPending === 0) {
    logger.info('Sweep complete: 0 items processed');
    return { processed: 0 };
  }

  logInfo(runId, 'moderation', null, null, `Sweep starting: ${totalPending} unprocessed items (${pendingNews.rows.length} news, ${pendingEvents.rows.length} events, ${pendingPhotos.rows.length} photos)`);

  let processed = 0;
  for (const row of pendingNews.rows) {
    try {
      await processItem(pool, 'news', row.id, { runId });
      processed++;
    } catch (error) {
      logError(runId, 'moderation', null, null, `Failed to process news #${row.id}: ${error.message}`);
      logger.error(`Failed to process news #${row.id}:`, error.message);
    }
  }

  for (const row of pendingEvents.rows) {
    try {
      await processItem(pool, 'event', row.id, { runId });
      processed++;
    } catch (error) {
      logError(runId, 'moderation', null, null, `Failed to process event #${row.id}: ${error.message}`);
      logger.error(`Failed to process event #${row.id}:`, error.message);
    }
  }

  for (const row of pendingPhotos.rows) {
    try {
      await processItem(pool, 'photo', row.id, { runId });
      processed++;
    } catch (error) {
      logError(runId, 'moderation', null, null, `Failed to process photo #${row.id}: ${error.message}`);
      logger.error(`Failed to process photo #${row.id}:`, error.message);
    }
  }

  logInfo(runId, 'moderation', null, null, `Sweep complete: ${processed}/${totalPending} processed`, { completed: true, pending: totalPending, processed });
  await flushJobLogs();
  logger.info(`Sweep complete: ${processed} items processed`);
  return { processed };
}

/**
 * Change one moderated row, and show visitors the result at once when it is a
 * photo or video: their view of a place's media is cached.
 * @param {import('pg').Pool} pool
 * @param {'news'|'event'|'photo'} contentType
 * @param {number} contentId Bound as $1
 * @param {string} assignments The SET list; its parameters start at $2
 * @param {unknown[]} [values]
 */
async function updateModerated(pool, contentType, contentId, assignments, values = []) {
  const updated = await pool.query(
    `UPDATE ${tableFor(contentType)} SET ${assignments} WHERE id = $1 RETURNING poi_id`,
    [contentId, ...values]
  );
  if (contentType === 'photo') updated.rows.forEach(row => invalidateMosaicCache(row.poi_id));
}

async function markPublished(pool, contentType, contentId, adminUserId) {
  await updateModerated(pool, contentType, contentId,
    `moderation_status = 'published', moderation_processed = true, moderated_by = $2, moderated_at = CURRENT_TIMESTAMP`,
    [adminUserId]);
}

export async function approveItem(pool, contentType, contentId, adminUserId) {
  await markPublished(pool, contentType, contentId, adminUserId);
}

// Marks an item rejected and appends `note` to its ai_reasoning trail.
async function markRejected(pool, contentType, contentId, adminUserId, note) {
  await updateModerated(pool, contentType, contentId,
    `moderation_status = 'rejected', moderation_processed = true, moderated_by = $2, moderated_at = CURRENT_TIMESTAMP,
     ai_reasoning = COALESCE(ai_reasoning, '') || E'\n--- ' || $3`,
    [adminUserId, note]);
}

export async function rejectItem(pool, contentType, contentId, adminUserId, reason) {
  await markRejected(pool, contentType, contentId, adminUserId, `Admin rejection: ${reason || 'Rejected by admin'}`);
}

export async function bulkApprove(pool, items, adminUserId) {
  for (const { type, id } of items) {
    await markPublished(pool, type, id, adminUserId);
  }
  return { approved: items.length };
}

export async function bulkReject(pool, items, adminUserId) {
  for (const { type, id } of items) {
    await markRejected(pool, type, id, adminUserId, 'Bulk rejected by admin');
  }
  return { rejected: items.length };
}

export async function editAndPublish(pool, contentType, contentId, edits, adminUserId, { publish = true } = {}) {
  const EDITABLE_NEWS = ['title', 'summary', 'source_url', 'source_name', 'news_type', 'poi_id', 'publication_date'];
  const EDITABLE_EVENT = ['title', 'description', 'start_date', 'end_date', 'event_type', 'location_details', 'source_url', 'poi_id', 'publication_date'];
  const EDITABLE_PHOTO = ['caption', 'poi_id'];

  const table = tableFor(contentType);
  const allowedFields = contentType === 'news' ? EDITABLE_NEWS
    : contentType === 'event' ? EDITABLE_EVENT : EDITABLE_PHOTO;

  logger.debug('editAndPublish', { contentType, contentId, edits, table, allowedFields });

  const setClauses = [];
  const values = [contentId];
  let idx = 2;

  const DATE_FIELDS = ['publication_date', 'start_date', 'end_date'];
  for (const field of allowedFields) {
    if (edits[field] !== undefined) {
      setClauses.push(`${field} = $${idx}`);
      if (DATE_FIELDS.includes(field)) {
        if (!edits[field] || edits[field] === '') {
          values.push(null);
        } else if (edits[field].includes('T')) {
          const utc = localToUTC(edits[field], 'America/New_York');
          values.push(utc ? utc + 'Z' : edits[field]);
        } else {
          const utc = parseDateTime(edits[field] + 'T12:00:00', 'America/New_York');
          values.push(utc ? utc + 'Z' : edits[field]);
        }
      } else {
        values.push(edits[field]);
      }
      idx++;
    }
  }

  if (edits.publication_date && contentType !== 'photo') {
    setClauses.push(`date_consensus_score = 6`);
  }

  if (publish) {
    setClauses.push(`moderation_status = 'published'`, `moderated_by = $${idx}`, `moderated_at = CURRENT_TIMESTAMP`);
    values.push(adminUserId);
  }

  if (setClauses.length === 0) return;
  logger.debug('editAndPublish SQL:', `UPDATE ${table} SET ${setClauses.join(', ')} WHERE id = $1`, values);
  // An edit can move a photo to another place, so the one it leaves is refreshed too.
  const left = contentType === 'photo'
    ? (await pool.query('SELECT poi_id FROM poi_media WHERE id = $1', [contentId])).rows
    : [];
  await updateModerated(pool, contentType, contentId, setClauses.join(', '), values.slice(1));
  left.forEach(row => invalidateMosaicCache(row.poi_id));
}

/**
 * Publish a news item or event written by hand. Photos and videos are added on
 * the place itself, where there is a file to upload.
 * @param {import('pg').Pool} pool
 * @param {'news'|'event'} contentType
 * @param {object} fields
 * @param {number} adminUserId
 * @returns {Promise<number>} The new row's id
 */
export async function createItem(pool, contentType, fields, adminUserId) {
  if (contentType === 'news') {
    const inserted = await pool.query(
      `INSERT INTO poi_news (poi_id, title, summary, source_url, source_name, news_type, moderation_status, submitted_by, moderated_by, moderated_at, content_source)
       VALUES ($1, $2, $3, $4, $5, $6, 'published', $7, $7, CURRENT_TIMESTAMP, 'human') RETURNING id`,
      [fields.poi_id, fields.title, fields.summary || null, fields.source_url || null,
       fields.source_name || null, fields.news_type || 'general', adminUserId]
    );
    return inserted.rows[0].id;
  } else if (contentType === 'event') {
    const inserted = await pool.query(
      `INSERT INTO poi_events (poi_id, title, description, start_date, end_date, event_type, location_details, source_url, moderation_status, submitted_by, moderated_by, moderated_at, content_source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'published', $9, $9, CURRENT_TIMESTAMP, 'human') RETURNING id`,
      [fields.poi_id, fields.title, fields.description || null, fields.start_date,
       fields.end_date || null, fields.event_type || null, fields.location_details || null,
       fields.source_url || null, adminUserId]
    );
    return inserted.rows[0].id;
  }
  throw new Error(`Cannot create content of type: ${contentType}`);
}

export async function requeueItem(pool, contentType, contentId) {
  await updateModerated(pool, contentType, contentId,
    `moderation_status = 'pending', moderation_processed = false, moderated_by = NULL, moderated_at = NULL`);
}


export async function fixDate(pool, contentType, contentId) {
  if (contentType !== 'news' && contentType !== 'event') {
    throw new Error('Fix Date is only available for news and event items');
  }

  const table = tableFor(contentType);
  const descField = contentType === 'news' ? 'summary' : 'description';

  const itemQuery = await pool.query(
    `SELECT t.id, t.title, t.${descField} AS description, t.source_url,
            t.rendered_content, t.date_signals
     FROM ${table} t WHERE t.id = $1`, [contentId]
  );
  if (!itemQuery.rows.length) throw new Error(`${contentType} #${contentId} not found`);
  const item = itemQuery.rows[0];

  let consensus;

  if (item.date_signals) {
    logger.info(`fixDate ${contentType} #${contentId}: rescoring from cached date_signals`);
    consensus = rescoreFromSignals(contentType, item.date_signals);
  } else {
    logger.info(`fixDate ${contentType} #${contentId}: no cached signals, running full extraction`);
    let pageContent = null;
    let ogDates = {};
    if (item.source_url && isSafePublicUrl(item.source_url)) {
      try {
        const renderUrl = normalizeRenderUrl(item.source_url);
        const extracted = await renderPage(pool, renderUrl, { timeout: 30000, hardTimeout: 60000 });
        if (extracted.reachable && extracted.markdown && extracted.markdown.length >= 200) {
          pageContent = extracted.rawText || extracted.markdown;
          ogDates = extracted.ogDates || {};
        }
      } catch (err) {
        logger.error(`fixDate ${contentType} #${contentId}: page extraction failed: ${err.message}`);
      }
    }

    consensus = await scoreDate(pool, {
      title: item.title, description: item.description,
      pageContent,
      sources: {
        jsonLd: jsonLdDatesFor(contentType, ogDates),
        meta: [ogDates.publishedTime, ogDates.parselyPubDate, ogDates.dcDate].filter(Boolean),
        timeTags: ogDates.timeDates || [],
        url: extractUrlDate(item.source_url),
        social: ogDates.socialDates || []
      }
    });
  }

  let newDate = consensus.date || null;
  if (newDate && /^\d{4}-\d{2}-\d{2}$/.test(newDate)) {
    const noon = parseDateTime(newDate + 'T12:00:00', 'America/New_York');
    newDate = noon ? noon + 'Z' : newDate;
  }
  const newScore = consensus.score || 0;
  await pool.query(
    // A failed rescore keeps the existing date instead of wiping it
    `UPDATE ${table} SET publication_date = COALESCE($1, publication_date), date_consensus_score = $2, moderation_processed = true WHERE id = $3`,
    [newDate, newScore, contentId]
  );

  return {
    date_updated: !!newDate,
    publication_date: newDate,
    date_consensus_score: newScore,
    reasoning: `Rescored via scoreDate (score=${newScore})`
  };
}

export async function getQueue(pool, { page = 1, limit = 20, contentType = null, status = 'pending', contentSource = null, search = null, id = null, sort = 'collected_desc' } = {}) {
  const offset = (page - 1) * limit;
  const statusList = status === 'all'
    ? ['pending', 'published', 'auto_approved', 'rejected']
    : status === 'approved'
      ? ['published', 'auto_approved']
      : [status];

  const baseQuery = `
    SELECT n.id, 'news' AS content_type, n.poi_id, n.title, n.summary AS description,
           n.moderation_status, n.confidence_score, n.ai_reasoning, n.ai_issues, n.moderation_gates,
           n.submitted_by, n.moderated_by, n.moderated_at, n.collection_date AS created_at, n.source_url,
           n.content_source, n.publication_date, n.date_consensus_score,
           NULL::TIMESTAMPTZ AS start_date, NULL::TIMESTAMPTZ AS end_date,
           COUNT(u.id)::int AS additional_url_count,
           NULL::VARCHAR AS media_type, NULL::VARCHAR AS image_server_asset_id, NULL::VARCHAR AS role,
           p.name AS poi_name, n.news_type, NULL::VARCHAR AS event_type,
           n.source_name, NULL::VARCHAR AS location_details
    FROM poi_news n
    LEFT JOIN poi_news_urls u ON u.news_id = n.id
    LEFT JOIN pois p ON n.poi_id = p.id
    WHERE n.moderation_status = ANY($1)
    GROUP BY n.id, p.name
    UNION ALL
    SELECT e.id, 'event' AS content_type, e.poi_id, e.title, e.description,
           e.moderation_status, e.confidence_score, e.ai_reasoning, e.ai_issues, e.moderation_gates,
           e.submitted_by, e.moderated_by, e.moderated_at, e.collection_date AS created_at, e.source_url,
           e.content_source, e.publication_date, e.date_consensus_score,
           e.start_date, e.end_date,
           COUNT(u.id)::int AS additional_url_count,
           NULL::VARCHAR AS media_type, NULL::VARCHAR AS image_server_asset_id, NULL::VARCHAR AS role,
           p.name AS poi_name, NULL::VARCHAR AS news_type, e.event_type,
           NULL::VARCHAR AS source_name, e.location_details
    FROM poi_events e
    LEFT JOIN poi_event_urls u ON u.event_id = e.id
    LEFT JOIN pois p ON e.poi_id = p.id
    WHERE e.moderation_status = ANY($1)
    GROUP BY e.id, p.name
    UNION ALL
    SELECT m.id, 'photo' AS content_type, m.poi_id,
           CASE
             WHEN m.media_type = 'youtube' THEN m.youtube_url
             ELSE CONCAT(m.media_type, ' #', m.id)
           END AS title,
           m.caption AS description,
           m.moderation_status, m.confidence_score, m.ai_reasoning, NULL AS ai_issues, NULL::jsonb AS moderation_gates,
           m.submitted_by, m.moderated_by, m.moderated_at, m.created_at, m.youtube_url AS source_url,
           NULL AS content_source, NULL::DATE AS publication_date, 0 AS date_consensus_score,
           NULL::TIMESTAMPTZ AS start_date, NULL::TIMESTAMPTZ AS end_date,
           0 AS additional_url_count,
           m.media_type, m.image_server_asset_id, m.role,
           p.name AS poi_name, NULL::VARCHAR AS news_type, NULL::VARCHAR AS event_type,
           NULL::VARCHAR AS source_name, NULL::VARCHAR AS location_details
    FROM poi_media m
    LEFT JOIN pois p ON m.poi_id = p.id
    WHERE m.moderation_status = ANY($1)`;

  const filters = [];
  const params = [statusList];
  let paramIdx = 2;

  if (contentType) {
    filters.push(`content_type = $${paramIdx}`);
    params.push(contentType);
    paramIdx++;
  }
  if (contentSource) {
    filters.push(`content_source = $${paramIdx}`);
    params.push(contentSource);
    paramIdx++;
  }
  if (search) {
    filters.push(`(title ILIKE $${paramIdx} OR description ILIKE $${paramIdx})`);
    params.push(`%${search}%`);
    paramIdx++;
  }
  if (id) {
    filters.push(`id = $${paramIdx}`);
    params.push(parseInt(id));
    paramIdx++;
  }

  const whereClause = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';

  const sortMap = {
    collected_desc: 'ORDER BY created_at DESC',
    collected_asc: 'ORDER BY created_at ASC',
    date_asc: 'ORDER BY COALESCE(start_date, publication_date, created_at) ASC',
    date_desc: 'ORDER BY COALESCE(start_date, publication_date, created_at) DESC',
    poi_asc: 'ORDER BY poi_name ASC NULLS LAST, created_at DESC',
    poi_desc: 'ORDER BY poi_name DESC NULLS LAST, created_at DESC',
  };
  const orderBy = sortMap[sort] || sortMap.collected_desc;
  const wrappedQuery = `SELECT * FROM (${baseQuery}) AS q ${whereClause} ${orderBy} LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`;
  const countQuery = `SELECT COUNT(*) FROM (${baseQuery}) AS q ${whereClause}`;

  params.push(limit, offset);
  const countParams = params.slice(0, -2);

  const typeCountQuery = `SELECT content_type, COUNT(*) AS cnt FROM (${baseQuery}) AS q ${whereClause} GROUP BY content_type`;

  const [queueItems, countRow, typeCountRows] = await Promise.all([
    pool.query(wrappedQuery, params),
    pool.query(countQuery, countParams),
    pool.query(typeCountQuery, countParams)
  ]);

  const typeCounts = { news: 0, event: 0, photo: 0 };
  for (const r of typeCountRows.rows) typeCounts[r.content_type] = parseInt(r.cnt);

  return { items: queueItems.rows, total: parseInt(countRow.rows[0].count), page, limit, typeCounts };
}

/**
 * Count the items waiting for a moderator.
 * @param {import('pg').Pool} pool
 * @param {'news'|'event'|'photo'|null} [contentType=null] Count only this type; null counts all
 * @returns {Promise<number>}
 */
export async function getPendingCount(pool, contentType = null) {
  const countRow = await pool.query(`
    SELECT COUNT(*) FROM (
      SELECT 'news' AS content_type FROM poi_news WHERE moderation_status = 'pending'
      UNION ALL
      SELECT 'event' FROM poi_events WHERE moderation_status = 'pending'
      UNION ALL
      SELECT 'photo' FROM poi_media WHERE moderation_status = 'pending'
    ) AS pending_items
    WHERE $1::text IS NULL OR content_type = $1
  `, [contentType]);
  return parseInt(countRow.rows[0].count);
}

/**
 * Count every item by type and moderation status. Photos are the media on a place, videos included,
 * as in the queue.
 * @param {import('pg').Pool} pool
 * @returns {Promise<Array<{content_type: string, moderation_status: string, count: string}>>}
 */
export async function getStatusCounts(pool) {
  const statusCounts = await pool.query(`
    SELECT content_type, moderation_status, COUNT(*) AS count
    FROM (
      SELECT 'news' AS content_type, moderation_status FROM poi_news
      UNION ALL
      SELECT 'event', moderation_status FROM poi_events
      UNION ALL
      SELECT 'photo', moderation_status FROM poi_media
    ) AS items
    GROUP BY content_type, moderation_status
    ORDER BY content_type, moderation_status
  `);
  return statusCounts.rows;
}

export async function getItemDetail(pool, contentType, contentId) {
  const queryMap = {
    news: `SELECT n.*, p.name as poi_name,
             COALESCE(json_agg(json_build_object('id', u.id, 'url', u.url, 'source_name', u.source_name)) FILTER (WHERE u.id IS NOT NULL), '[]'::json) AS additional_urls
           FROM poi_news n LEFT JOIN pois p ON n.poi_id = p.id LEFT JOIN poi_news_urls u ON u.news_id = n.id WHERE n.id = $1 GROUP BY n.id, p.name`,
    event: `SELECT e.*, p.name as poi_name,
              COALESCE(json_agg(json_build_object('id', u.id, 'url', u.url, 'source_name', u.source_name)) FILTER (WHERE u.id IS NOT NULL), '[]'::json) AS additional_urls
            FROM poi_events e LEFT JOIN pois p ON e.poi_id = p.id LEFT JOIN poi_event_urls u ON u.event_id = e.id WHERE e.id = $1 GROUP BY e.id, p.name`,
    photo: `SELECT pm.*, p.name as poi_name FROM poi_media pm LEFT JOIN pois p ON pm.poi_id = p.id WHERE pm.id = $1`
  };

  const sql = queryMap[contentType];
  if (!sql) return null;

  const detailQuery = await pool.query(sql, [contentId]);
  return detailQuery.rows[0] || null;
}

export async function mergeItems(pool, contentType, sourceId, targetId) {
  if (!['news', 'event'].includes(contentType)) {
    throw new Error('Merge is only supported for news and event items');
  }
  if (sourceId === targetId) {
    throw new Error('Cannot merge an item into itself');
  }

  const table = contentType === 'news' ? 'poi_news' : 'poi_events';
  const urlTable = contentType === 'news' ? 'poi_news_urls' : 'poi_event_urls';
  const fkColumn = contentType === 'news' ? 'news_id' : 'event_id';

  const [sourceRow, targetRow] = await Promise.all([
    pool.query(`SELECT id, source_url, source_name FROM ${table} WHERE id = $1`, [sourceId]),
    pool.query(`SELECT id, source_url FROM ${table} WHERE id = $1`, [targetId])
  ]);

  if (sourceRow.rows.length === 0) throw new Error(`Source ${contentType} #${sourceId} not found`);
  if (targetRow.rows.length === 0) throw new Error(`Target ${contentType} #${targetId} not found`);

  const source = sourceRow.rows[0];
  const target = targetRow.rows[0];
  let movedUrls = 0;

  if (source.source_url && source.source_url !== target.source_url) {
    const inserted = await pool.query(
      `INSERT INTO ${urlTable} (${fkColumn}, url, source_name)
       SELECT $1, $2, $3
       WHERE NOT EXISTS (
         SELECT 1 FROM ${urlTable} WHERE ${fkColumn} = $1 AND url = $2
       )
       RETURNING id`,
      [targetId, source.source_url, source.source_name || null]
    );
    movedUrls += inserted.rows.length;
  }

  const sourceUrls = await pool.query(
    `SELECT url, source_name FROM ${urlTable} WHERE ${fkColumn} = $1`,
    [sourceId]
  );
  for (const row of sourceUrls.rows) {
    if (row.url === target.source_url) continue;
    const ins = await pool.query(
      `INSERT INTO ${urlTable} (${fkColumn}, url, source_name)
       SELECT $1, $2, $3
       WHERE NOT EXISTS (
         SELECT 1 FROM ${urlTable} WHERE ${fkColumn} = $1 AND url = $2
       )
       RETURNING id`,
      [targetId, row.url, row.source_name]
    );
    movedUrls += ins.rows.length;
  }

  await pool.query(`DELETE FROM ${table} WHERE id = $1`, [sourceId]);

  logger.info(`Merged ${contentType} #${sourceId} into #${targetId} (${movedUrls} URLs moved)`);
  return { merged: true, sourceId, targetId, movedUrls };
}

/**
 * Items an editor might merge this one into: likely duplicates at any POI,
 * ranked by the shared matcher with its reason, then the rest of this POI's items.
 * @param {import('pg').Pool} pool
 * @param {'news'|'event'} contentType
 * @param {number} contentId
 * @returns {Promise<object[]>} candidates; match_reason is set when the matcher calls it a duplicate
 * @throws {Error} for another content type or a missing item
 */
export async function getMergeCandidates(pool, contentType, contentId) {
  if (!['news', 'event'].includes(contentType)) {
    throw new Error('Merge is only supported for news and event items');
  }

  const table = contentType === 'news' ? 'poi_news' : 'poi_events';
  const urlTable = contentType === 'news' ? 'poi_news_urls' : 'poi_event_urls';
  const fkColumn = contentType === 'news' ? 'news_id' : 'event_id';
  const fields = contentType === 'news'
    ? 't.summary, t.source_name, t.collection_date'
    : 't.description, t.start_date, t.location_details, t.venue_poi_id';

  const item = await pool.query(
    `SELECT t.id, t.poi_id, t.title, t.source_url, t.publication_date, ${fields}, p.name AS poi_name
     FROM ${table} t LEFT JOIN pois p ON p.id = t.poi_id WHERE t.id = $1`, [contentId]);
  if (item.rows.length === 0) throw new Error(`${contentType} #${contentId} not found`);
  const row = item.rows[0];

  // Likely duplicates at any POI first (spec 054), then the rest of this POI's items
  const statuses = ['published', 'auto_approved', 'pending'];
  const [similar, samePoi, ctx] = await Promise.all([
    contentType === 'news'
      ? findNewsCandidates(pool, row, { days: 60, statuses })
      : findEventCandidates(pool, row, { statuses }),
    pool.query(`
      SELECT t.id, t.title, t.source_url, t.moderation_status, t.collection_date,
             t.publication_date, t.poi_id,
             COUNT(u.id)::int AS additional_url_count
      FROM ${table} t
      LEFT JOIN ${urlTable} u ON u.${fkColumn} = t.id
      WHERE t.poi_id = $1 AND t.id != $2
      GROUP BY t.id
      ORDER BY t.collection_date DESC
      LIMIT 50
    `, [row.poi_id, contentId]),
    loadMatchContext(pool)
  ]);

  const pairMatch = contentType === 'news' ? newsPairMatch : eventPairMatch;
  const likely = similar
    .map(c => ({ candidate: c, result: pairMatch(row, c, ctx) }))
    .sort((a, b) => Number(b.result.match) - Number(a.result.match) || b.result.score - a.result.score)
    .map(({ candidate: c, result }) => ({
      id: c.id, title: c.title, source_url: c.source_url, moderation_status: c.moderation_status,
      collection_date: c.collection_date ?? null, publication_date: c.publication_date ?? null,
      poi_id: c.poi_id, poi_name: c.poi_name,
      additional_url_count: (c.alt_urls || []).length,
      match_reason: result.match ? result.reason : null
    }));
  const listed = new Set(likely.map(c => c.id));
  return [...likely, ...samePoi.rows.filter(c => !listed.has(c.id)).map(c => ({ ...c, match_reason: null }))];
}

export async function addItemUrl(pool, contentType, contentId, url, sourceName) {
  if (!['news', 'event'].includes(contentType)) {
    throw new Error('Additional URLs are only supported for news and event items');
  }
  if (!url) throw new Error('URL is required');
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('URL must use http or https protocol');
    }
  } catch (e) {
    if (e.message.includes('protocol')) throw e;
    throw new Error('Invalid URL format', { cause: e });
  }

  const table = contentType === 'news' ? 'poi_news' : 'poi_events';
  const urlTable = contentType === 'news' ? 'poi_news_urls' : 'poi_event_urls';
  const fkColumn = contentType === 'news' ? 'news_id' : 'event_id';

  const item = await pool.query(`SELECT id, source_url FROM ${table} WHERE id = $1`, [contentId]);
  if (item.rows.length === 0) throw new Error(`${contentType} #${contentId} not found`);

  if (item.rows[0].source_url === url) {
    return { added: false, reason: 'URL matches primary source_url' };
  }

  const urlInsert = await pool.query(
    `INSERT INTO ${urlTable} (${fkColumn}, url, source_name)
     SELECT $1, $2, $3
     WHERE NOT EXISTS (
       SELECT 1 FROM ${urlTable} WHERE ${fkColumn} = $1 AND url = $2
     )
     RETURNING id`,
    [contentId, url, sourceName || null]
  );

  if (urlInsert.rows.length === 0) {
    return { added: false, reason: 'URL already exists' };
  }

  logger.info(`Added URL to ${contentType} #${contentId}: ${url}`);
  return { added: true, urlId: urlInsert.rows[0].id };
}

export async function removeItemUrl(pool, contentType, contentId, urlId) {
  if (!['news', 'event'].includes(contentType)) {
    throw new Error('Additional URLs are only supported for news and event items');
  }

  const urlTable = contentType === 'news' ? 'poi_news_urls' : 'poi_event_urls';
  const fkColumn = contentType === 'news' ? 'news_id' : 'event_id';
  const deleteResult = await pool.query(`DELETE FROM ${urlTable} WHERE id = $1 AND ${fkColumn} = $2 RETURNING id`, [urlId, contentId]);

  if (deleteResult.rows.length === 0) throw new Error('URL not found');

  logger.info(`Removed URL #${urlId} from ${contentType} #${contentId}`);
  return { removed: true };
}
