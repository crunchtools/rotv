// Until #970 an event time such as "T8:00" was read in the server's zone (UTC) instead of
// US Eastern, so 8 am was stored as 08:00 UTC. This finds those rows from the page's own
// dates, for scripts/recollect-misread-event-times.js.
import { parseDateTime } from './dateExtractor.js';

const HOUR_MS = 60 * 60 * 1000;
const HAS_CLOCK_TIME = /\d:\d{2}|\d\s*[ap]\.?m\b/i;
const EASTERN_CLOCK = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'medium'
});

/**
 * The right instant for a stored time, if the source proves the stored one is the misread.
 * The proof is exact: the stored UTC clock must read the same as the source's Eastern clock.
 * A date-only source proves nothing, and a time that differs any other way was edited or
 * rescheduled.
 *
 * @param {Date|null} stored - The time in the database
 * @param {string|null} source - The time as the page publishes it
 * @returns {Date|null} The corrected time, or null to leave the stored one alone
 */
function correctedTime(stored, source) {
  if (!stored || !HAS_CLOCK_TIME.test(source || '')) return null;
  const utc = parseDateTime(source);
  if (!utc) return null;
  const correct = new Date(`${utc}Z`);
  const misread = new Date(`${EASTERN_CLOCK.format(correct).replace(' ', 'T')}Z`);
  return stored.getTime() === misread.getTime() ? correct : null;
}

/**
 * Corrected times for a stored event, or null when the source does not prove its start wrong.
 * The end is corrected on its own proof. An event saved without an end got start + 1 hour, so
 * that end moves with the start.
 *
 * @param {{start_date: Date, end_date: Date|null}} event - The stored row
 * @param {{eventStartDate?: string, eventEndDate?: string}} ogDates - The page's JSON-LD dates
 * @returns {{start: Date, end: Date|null}|null}
 */
export function correctMisreadTimes(event, ogDates = {}) {
  const start = correctedTime(event.start_date, ogDates.eventStartDate);
  if (!start) return null;

  const end = correctedTime(event.end_date, ogDates.eventEndDate);
  if (end) return { start, end };

  const endWasDefaulted = !ogDates.eventEndDate && event.end_date
    && event.end_date.getTime() === event.start_date.getTime() + HOUR_MS;
  return { start, end: endWasDefaulted ? new Date(start.getTime() + HOUR_MS) : event.end_date };
}
