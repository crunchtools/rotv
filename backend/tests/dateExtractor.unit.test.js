/**
 * Date Extractor Unit Tests
 * Tests the consensus date pipeline:
 *   extractUrlDate → normalizeDateSources → scoreDateConsensus (with LLM multi-vote)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { extractUrlDate, extractWebTracDates, easternDay, publicationJsonLdDates, normalizeDateSources, parseDateTime, scoreDateConsensus } from '../services/dateExtractor.js';
import { normalizeRenderUrl } from '../services/newsService.js';

describe('extractUrlDate', () => {
  it('extracts /YYYY/MM/DD/ from a WordPress-style URL', () => {
    expect(extractUrlDate('https://example.com/news/2024/03/15/trail-reopens/')).toBe('2024-03-15');
  });

  it('extracts date from URL without trailing slash on slug', () => {
    expect(extractUrlDate('https://clevelandmagazine.com/2023/11/07/cvnp-update')).toBe('2023-11-07');
  });

  it('extracts date when URL ends with the date (no trailing slash)', () => {
    expect(extractUrlDate('https://example.com/news/2024/05/10')).toBe('2024-05-10');
  });

  it('extracts YYYYMMDD from slug (NPS pattern)', () => {
    expect(extractUrlDate('https://www.nps.gov/cuva/learn/news/20250929-nps-to-conduct-prescribed-fires.htm')).toBe('2025-09-29');
  });

  it('extracts YYYYMMDD from slug with different separator', () => {
    expect(extractUrlDate('https://www.nps.gov/cuva/learn/news/20260205-national-park-service-seeks-volunteers.htm')).toBe('2026-02-05');
  });

  it('extracts /YYYY/MMDD from ANPR-style URL', () => {
    expect(extractUrlDate('https://www.anpr.org/release/2026/0109')).toBe('2026-01-09');
  });

  it('extracts /YYYY/MMDD with trailing slash', () => {
    expect(extractUrlDate('https://www.anpr.org/release/2026/0417/')).toBe('2026-04-17');
  });

  it('returns null when no date pattern in URL', () => {
    expect(extractUrlDate('https://nps.gov/cuva/planyourvisit/')).toBeNull();
  });

  it('returns null for slug-only URLs', () => {
    expect(extractUrlDate('https://www.appalachianadv.com/ramblings/the-unicorn')).toBeNull();
  });

  it('returns null for null/empty input', () => {
    expect(extractUrlDate(null)).toBeNull();
    expect(extractUrlDate('')).toBeNull();
  });

  it('rejects implausible year values', () => {
    expect(extractUrlDate('https://example.com/1999/01/01/old')).toBeNull();
    expect(extractUrlDate('https://example.com/2101/01/01/far-future')).toBeNull();
  });

  it('rejects invalid month/day values', () => {
    expect(extractUrlDate('https://example.com/2024/13/01/bad-month')).toBeNull();
    expect(extractUrlDate('https://example.com/2024/01/99/bad-day')).toBeNull();
  });
});

/**
 * WebTrac item pages (Cleveland Metroparks, #732) show the date only as visible text.
 */
describe('extractWebTracDates', () => {
  const PAGE = 'Your browser does not support javascript. Backcountry Skills Series: Land Navigation 2 '
    + 'Learn to read a topo map. Meeting Details Date(s): 10/31/2026 -10/31/2026 Time: 9:30 am - 11:30 am Days: Sat Ages: 16 and Up';

  it('parses the date and time range into local start/end datetimes', () => {
    expect(extractWebTracDates(PAGE)).toEqual({
      start: '2026-10-31T09:30',
      end: '2026-10-31T11:30',
      text: 'Date(s): 10/31/2026 -10/31/2026 Time: 9:30 am - 11:30 am'
    });
  });

  it('spans a multi-day series from the first start to the last end', () => {
    const r = extractWebTracDates('Date(s): 10/31/2026 - 11/02/2026 Time: 9:30 am - 11:30 am');
    expect(r.start).toBe('2026-10-31T09:30');
    expect(r.end).toBe('2026-11-02T11:30');
  });

  it('handles 12-hour edge cases and single-digit parts', () => {
    expect(extractWebTracDates('Date(s): 1/5/2027 Time: 12:00 pm - 12:30 am').start).toBe('2027-01-05T12:00');
    expect(extractWebTracDates('Date(s): 1/5/2027 Time: 12:00 pm - 12:30 am').end).toBe('2027-01-05T00:30');
    expect(extractWebTracDates('Date(s): 1/5/2027 Time: 7 pm').start).toBe('2027-01-05T19:00');
  });

  it('returns a bare date when no time is shown, with no end on a single day', () => {
    expect(extractWebTracDates('Date(s): 10/31/2026 -10/31/2026 Days: Sat')).toEqual({
      start: '2026-10-31', end: null, text: 'Date(s): 10/31/2026 -10/31/2026'
    });
    expect(extractWebTracDates('Date(s): 10/31/2026 - 11/01/2026').end).toBe('2026-11-01');
  });

  it('feeds normalizeDateSources in datetime mode as Eastern local time', () => {
    const { start } = extractWebTracDates(PAGE);
    const result = normalizeDateSources({ timeTags: [start] }, 'America/New_York', 'datetime');
    expect(result.timeTags).toEqual(['2026-10-31T13:30']);
  });

  it('returns null without the label, for an implausible date, or non-string input', () => {
    expect(extractWebTracDates('Meeting 10/31/2026 at 9:30 am')).toBeNull();
    expect(extractWebTracDates('Date(s): 13/31/2026')).toBeNull();
    expect(extractWebTracDates(null)).toBeNull();
  });
});

describe('easternDay', () => {
  it('gives the calendar day in US Eastern, not UTC', () => {
    expect(easternDay(new Date('2026-10-10T03:30:00Z'))).toBe('2026-10-09');
    expect(easternDay(new Date('2026-10-10T12:00:00Z'))).toBe('2026-10-10');
  });
});

describe('normalizeDateSources', () => {
  it('converts ISO strings unchanged', () => {
    const result = normalizeDateSources({ jsonLd: ['2024-03-15'], url: '2024-06-01' });
    expect(result.jsonLd).toContain('2024-03-15');
    expect(result.url).toBe('2024-06-01');
  });

  it('parses human-readable date strings into ISO format', () => {
    const result = normalizeDateSources({ meta: ['March 15, 2024'] });
    expect(result.meta).toContain('2024-03-15');
  });

  it('discards unparseable strings', () => {
    const result = normalizeDateSources({ jsonLd: ['not-a-date', 'gibberish', '2024-04-01'] });
    expect(result.jsonLd).not.toContain('not-a-date');
    expect(result.jsonLd).toContain('2024-04-01');
  });

  it('handles null/missing sources gracefully', () => {
    const result = normalizeDateSources({ url: null });
    expect(result.url).toBeNull();
    expect(result.jsonLd).toEqual([]);
    expect(result.meta).toEqual([]);
    expect(result.timeTags).toEqual([]);
  });

  it('does not include llm field (removed — handled by multi-vote)', () => {
    const result = normalizeDateSources({});
    expect(result).not.toHaveProperty('llm');
  });

  it('keeps and parses the searchDate source (Serper publisher date)', () => {
    const result = normalizeDateSources({ searchDate: 'March 9, 2026' });
    expect(result.searchDate).toBe('2026-03-09');
  });
});

describe('scoreDateConsensus', () => {
  it('returns null and score 0 when no sources and no LLM', () => {
    const result = scoreDateConsensus({}, []);
    expect(result.date).toBeNull();
    expect(result.score).toBe(0);
  });

  it('scores JSON-LD alone at 4 pts', () => {
    const result = scoreDateConsensus({ jsonLd: ['2024-05-20'] }, []);
    expect(result.date).toBe('2024-05-20');
    expect(result.score).toBe(4);
  });

  it('scores a Facebook/Instagram social timestamp at 4 pts (clears the gate alone)', () => {
    // PR #496: a real post timestamp is authoritative, so it carries the date by itself.
    const result = scoreDateConsensus({ social: ['2025-07-11'] }, []);
    expect(result.date).toBe('2025-07-11');
    expect(result.score).toBe(4);
  });

  it('scores JSON-LD + matching URL at 5 pts', () => {
    const result = scoreDateConsensus({
      jsonLd: ['2024-03-15'],
      url: '2024-03-15'
    }, []);
    expect(result.date).toBe('2024-03-15');
    expect(result.score).toBe(5);
  });

  it('3 unanimous LLM votes score 3 pts (no penalty, but still below auto-approve threshold of 4)', () => {
    const result = scoreDateConsensus(
      {},
      ['2024-06-01', '2024-06-01', '2024-06-01']
    );
    expect(result.date).toBe('2024-06-01');
    expect(result.score).toBe(3);
  });

  it('4 unanimous LLM votes score 4 pts (meets the default threshold on their own)', () => {
    // PR #496: the date gate auto-publishes an untrusted, tag-less date only on full unanimity.
    const result = scoreDateConsensus(
      {},
      ['2024-06-01', '2024-06-01', '2024-06-01', '2024-06-01']
    );
    expect(result.date).toBe('2024-06-01');
    expect(result.score).toBe(4);
  });

  it('LLM votes + agreeing JSON-LD scores 7 pts', () => {
    const result = scoreDateConsensus(
      { jsonLd: ['2024-06-01'] },
      ['2024-06-01', '2024-06-01', '2024-06-01']
    );
    expect(result.date).toBe('2024-06-01');
    expect(result.score).toBe(7);  // 4 (json-ld) + 3 (llm votes)
  });

  it('LLM votes beat disagreeing time-tags when they have more points', () => {
    const result = scoreDateConsensus(
      { timeTags: ['2024-03-31'] },
      ['2024-04-05', '2024-04-05', '2024-04-05']
    );
    expect(result.date).toBe('2024-04-05');
    expect(result.score).toBe(3);  // 3 LLM votes > 1 time-tag
  });

  it('LLM votes add to matching deterministic source', () => {
    const result = scoreDateConsensus(
      { timeTags: ['2024-03-15'] },
      ['2024-03-15', '2024-03-15', '2024-03-16']
    );
    expect(result.date).toBe('2024-03-15');
    expect(result.score).toBe(3);  // 1 (time-tag) + 2 (llm votes)
  });

  it('includes llm-vote in sourceMap', () => {
    const result = scoreDateConsensus(
      { jsonLd: ['2024-03-15'] },
      ['2024-03-15', '2024-03-15', '2024-03-15']
    );
    expect(result.sourceMap['2024-03-15']).toContain('json-ld');
    expect(result.sourceMap['2024-03-15']).toContain('llm-vote');
  });

  it('ties return score 0 for moderation', () => {
    const result = scoreDateConsensus({
      jsonLd: ['2024-03-15', '2024-04-17']
    }, []);
    expect(result.score).toBe(0);  // 4 vs 4 — tie
  });

  it('LLM votes break JSON-LD ties', () => {
    const result = scoreDateConsensus(
      { jsonLd: ['2024-01-14', '2024-01-15', '2024-04-13', '2024-04-17'] },
      ['2024-01-14', '2024-01-14', '2024-01-14']
    );
    expect(result.date).toBe('2024-01-14');
    expect(result.score).toBe(7);  // 4 (json-ld) + 3 (llm votes)
  });

  it('handles all null LLM votes gracefully', () => {
    const result = scoreDateConsensus(
      { jsonLd: ['2024-05-20'] },
      [null, null, null]
    );
    expect(result.date).toBe('2024-05-20');
    expect(result.score).toBe(4);
  });

  it('scores searchDate (Serper publisher date) alone at 4 pts', () => {
    // Search-engine dates have proven reliable in moderation, so they are weighted on
    // par with JSON-LD (4 pts) — an SE date alone clears the date gate (spec 030).
    const result = scoreDateConsensus({ searchDate: '2026-03-09' }, []);
    expect(result.date).toBe('2026-03-09');
    expect(result.score).toBe(4);
    expect(result.sourceMap['2026-03-09']).toContain('search-date');
  });

  it('searchDate outweighs a disagreeing weak signal (the #1557 fix)', () => {
    // The Serper date is a first-class deterministic source (4 pts) and wins over a
    // single weak signal.
    const result = scoreDateConsensus({ searchDate: '2026-03-09', meta: ['2026-05-22'] }, []);
    expect(result.date).toBe('2026-03-09');
    expect(result.score).toBe(4);
  });

  it('searchDate ties on-page JSON-LD on conflict (both 4 pts) -> no consensus', () => {
    // SE dates are now on par with JSON-LD, so a disagreement is a 4-vs-4 tie and
    // yields score 0 (routed to review rather than auto-trusted).
    const result = scoreDateConsensus({ jsonLd: ['2026-03-09'], searchDate: '2026-05-22' }, []);
    expect(result.score).toBe(0);
  });
});

describe('normalizeRenderUrl', () => {
  it('is exported from newsService', () => {
    expect(normalizeRenderUrl).toBeTypeOf('function');
  });

  it('converts /reel/ to /p/', () => {
    expect(normalizeRenderUrl('https://www.instagram.com/reel/DWkModtDZNH/')).toBe('https://www.instagram.com/p/DWkModtDZNH/');
  });

  it('converts /reels/ to /p/', () => {
    expect(normalizeRenderUrl('https://www.instagram.com/reels/DWkModtDZNH/')).toBe('https://www.instagram.com/p/DWkModtDZNH/');
  });

  it('leaves /p/ URLs unchanged', () => {
    expect(normalizeRenderUrl('https://www.instagram.com/p/DWkModtDZNH/')).toBe('https://www.instagram.com/p/DWkModtDZNH/');
  });

  it('leaves non-Instagram URLs unchanged', () => {
    expect(normalizeRenderUrl('https://www.example.com/reel/123')).toBe('https://www.example.com/reel/123');
  });
});

// Production runs in UTC, where an unapplied zone stored 8 am Eastern as 08:00 UTC (#970).
describe.each(['UTC', 'America/New_York'])('parseDateTime on a server in %s', (serverZone) => {
  const originalZone = process.env.TZ;
  beforeAll(() => { process.env.TZ = serverZone; });
  afterAll(() => {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  });

  it.each([
    ['2027-07-10T8:00', '2027-07-10T12:00:00'],
    ['2027-07-10T8:30', '2027-07-10T12:30:00'],
    ['2027-01-16T8:00', '2027-01-16T13:00:00'],
    ['2027-01-16T8:30', '2027-01-16T13:30:00'],
    ['2027-07-10T08:00:00', '2027-07-10T12:00:00'],
    ['2027-01-16 08:30:00', '2027-01-16T13:30:00'],
    ['July 10, 2027 8:00 AM', '2027-07-10T12:00:00'],
    ['January 16, 2027 8:30 am', '2027-01-16T13:30:00'],
    ['January 16, 2027 4:00 PM', '2027-01-16T21:00:00'],
    ['January 16, 2027 12:00 AM', '2027-01-16T05:00:00']
  ])('reads %s as Eastern', (raw, utc) => {
    expect(parseDateTime(raw)).toBe(utc);
  });

  it('uses the offset in force on the event date, either side of a clock change', () => {
    expect(parseDateTime('2027-03-13T8:00')).toBe('2027-03-13T13:00:00');
    expect(parseDateTime('2027-03-14T8:00')).toBe('2027-03-14T12:00:00');
  });

  it('honors a zone or offset written in the text', () => {
    expect(parseDateTime('2027-07-10T8:00-04:00')).toBe('2027-07-10T12:00:00');
    expect(parseDateTime('2027-07-10T12:00:00Z')).toBe('2027-07-10T12:00:00');
    expect(parseDateTime('January 16, 2027 8:00 AM EST')).toBe('2027-01-16T13:00:00');
  });

  it.each([
    ['2027-07-10T08:00-04:00', '2027-07-10T12:00:00'],
    ['2027-07-10T08:00-0400', '2027-07-10T12:00:00'],
    ['2027-07-10T08:00:00-0400', '2027-07-10T12:00:00'],
    ['2027-07-10T08:00:00.000-0400', '2027-07-10T12:00:00'],
    ['2027-07-10T08:00-04', '2027-07-10T12:00:00'],
    ['2027-01-16T08:00-0500', '2027-01-16T13:00:00'],
    ['2027-07-10T08:00+0000', '2027-07-10T08:00:00'],
    ['2027-07-10T08:00+0530', '2027-07-10T02:30:00']
  ])('reads the offset in %s, colon or not', (raw, utc) => {
    expect(parseDateTime(raw)).toBe(utc);
  });

  it('places a bare date at noon Eastern', () => {
    expect(parseDateTime('2027-07-10')).toBe('2027-07-10T16:00:00');
  });
});

describe('normalizeDateSources datetime mode', () => {
  it('bare ISO treated as Eastern → converted to UTC (Apr = EDT, +4h)', () => {
    const result = normalizeDateSources({ jsonLd: ['2026-04-22T10:30'] }, 'America/New_York', 'datetime');
    expect(result.jsonLd).toContain('2026-04-22T14:30');
  });

  it('explicit offset honored as-is', () => {
    const result = normalizeDateSources({ jsonLd: ['2026-04-22T10:30-04:00'] }, 'America/New_York', 'datetime');
    expect(result.jsonLd.length).toBe(1);
    expect(result.jsonLd[0]).toBe('2026-04-22T14:30');
  });

  it('handles date-only strings (produces a datetime)', () => {
    const result = normalizeDateSources({ jsonLd: ['2026-04-22'] }, 'America/New_York', 'datetime');
    expect(result.jsonLd.length).toBe(1);
    expect(result.jsonLd[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });

  it('bare "10:30" and "10:30:00" match after normalization', () => {
    const a = normalizeDateSources({ jsonLd: ['2026-04-22T10:30'] }, 'America/New_York', 'datetime');
    const b = normalizeDateSources({ jsonLd: ['2026-04-22T10:30:00'] }, 'America/New_York', 'datetime');
    expect(a.jsonLd[0]).toBe(b.jsonLd[0]);
    expect(a.jsonLd[0]).toBe('2026-04-22T14:30');
  });

  it('discards unparseable strings', () => {
    const result = normalizeDateSources({ jsonLd: ['not-a-date', '2026-04-22T10:30'] }, 'America/New_York', 'datetime');
    expect(result.jsonLd).not.toContain('not-a-date');
    expect(result.jsonLd.length).toBe(1);
  });

  it('handles null/missing sources gracefully', () => {
    const result = normalizeDateSources({ url: null }, 'America/New_York', 'datetime');
    expect(result.url).toBeNull();
    expect(result.jsonLd).toEqual([]);
  });
});

describe('scoreDateConsensus with datetime strings', () => {
  it('returns score 0 when no sources provided', () => {
    const result = scoreDateConsensus({});
    expect(result.date).toBeNull();
    expect(result.score).toBe(0);
  });

  it('scores JSON-LD datetime at 4 pts', () => {
    const result = scoreDateConsensus({ jsonLd: ['2026-04-22T10:30'] });
    expect(result.date).toBe('2026-04-22T10:30');
    expect(result.score).toBe(4);
  });

  it('JSON-LD + time tag scores 5 pts', () => {
    const result = scoreDateConsensus({
      jsonLd: ['2026-04-22T10:30'],
      timeTags: ['2026-04-22T10:30']
    });
    expect(result.date).toBe('2026-04-22T10:30');
    expect(result.score).toBe(5);
  });

  it('accumulates all sources (JSON-LD 4 + time-tag 1 + 5 LLM = 10)', () => {
    const votes = Array(5).fill('2026-04-22T10:30');
    const result = scoreDateConsensus({
      jsonLd: ['2026-04-22T10:30'],
      timeTags: ['2026-04-22T10:30']
    }, votes);
    expect(result.date).toBe('2026-04-22T10:30');
    expect(result.score).toBe(10);
  });

  it('LLM votes beat single JSON-LD when they outnumber it', () => {
    const votes = Array(5).fill('2026-04-22T11:00');
    const result = scoreDateConsensus({
      jsonLd: ['2026-04-22T10:30']
    }, votes);
    expect(result.date).toBe('2026-04-22T11:00');
    expect(result.score).toBe(5);
  });

  it('ties return score 0 for moderation', () => {
    const result = scoreDateConsensus({
      timeTags: ['2026-04-22T10:30'],
      url: '2026-04-22T14:00'
    });
    expect(result.score).toBe(0);  // 1 vs 1 — tie
  });

  it('includes llm-vote in sourceMap', () => {
    const votes = Array(5).fill('2026-04-22T10:30');
    const result = scoreDateConsensus({
      jsonLd: ['2026-04-22T10:30']
    }, votes);
    expect(result.sourceMap['2026-04-22T10:30']).toContain('json-ld');
    expect(result.sourceMap['2026-04-22T10:30']).toContain('llm-vote');
  });
});

describe('publicationJsonLdDates (#585)', () => {
  it('keeps publication dates', () => {
    expect(publicationJsonLdDates({ jsonLdDates: ['2024-03-15T09:00:00Z'] })).toEqual(['2024-03-15T09:00:00Z']);
  });

  it('drops an Event start and end that a page cached before the fix folded in', () => {
    expect(publicationJsonLdDates({
      jsonLdDates: ['2024-03-15', '2024-10-10T18:00', '2024-10-10T21:00'],
      eventStartDate: '2024-10-10T18:00',
      eventEndDate: '2024-10-10T21:00'
    })).toEqual(['2024-03-15']);
  });

  it('is empty for a page with no JSON-LD', () => {
    expect(publicationJsonLdDates({})).toEqual([]);
    expect(publicationJsonLdDates()).toEqual([]);
  });
});
