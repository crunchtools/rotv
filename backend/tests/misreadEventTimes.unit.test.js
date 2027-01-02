/**
 * Which stored event times the #970 re-collect may change: only an exact misread of the
 * page's own start, never a row that is already right, edited or rescheduled.
 */
import { describe, it, expect } from 'vitest';
import { correctMisreadTimes } from '../services/misreadEventTimes.js';

const row = (start, end = null) => ({ start_date: new Date(start), end_date: end && new Date(end) });
const iso = (times) => times && [times.start.toISOString(), times.end?.toISOString() ?? null];

describe('correctMisreadTimes', () => {
  it('moves a misread winter start and keeps an end that was right', () => {
    const times = correctMisreadTimes(
      row('2027-01-16T08:00:00Z', '2027-01-16T17:00:00Z'),
      { eventStartDate: '2027-01-16T8:00', eventEndDate: '2027-01-16T12:00' }
    );
    expect(iso(times)).toEqual(['2027-01-16T13:00:00.000Z', '2027-01-16T17:00:00.000Z']);
  });

  it('moves a misread summer start and end by the summer offset', () => {
    const times = correctMisreadTimes(
      row('2027-07-10T08:30:00Z', '2027-07-10T09:30:00Z'),
      { eventStartDate: '2027-07-10T8:30', eventEndDate: '2027-07-10T9:30' }
    );
    expect(iso(times)).toEqual(['2027-07-10T12:30:00.000Z', '2027-07-10T13:30:00.000Z']);
  });

  it('moves the one-hour default end with the start when the page has no end', () => {
    const times = correctMisreadTimes(
      row('2027-01-16T08:00:00Z', '2027-01-16T09:00:00Z'),
      { eventStartDate: '2027-01-16T8:00' }
    );
    expect(iso(times)).toEqual(['2027-01-16T13:00:00.000Z', '2027-01-16T14:00:00.000Z']);
  });

  it('keeps a missing end missing', () => {
    const times = correctMisreadTimes(row('2027-01-16T08:00:00Z'), { eventStartDate: '2027-01-16T8:00' });
    expect(iso(times)).toEqual(['2027-01-16T13:00:00.000Z', null]);
  });

  it.each([
    ['is already right', '2027-01-16T13:00:00Z', '2027-01-16T8:00'],
    ['is an afternoon start stored right', '2027-01-16T21:00:00Z', '2027-01-16T16:00'],
    ['differs from the page some other way', '2027-01-16T15:00:00Z', '2027-01-16T8:00'],
    ['is a misread of another day', '2027-01-09T08:00:00Z', '2027-01-16T8:00'],
    ['has only a date on the page', '2027-01-16T12:00:00Z', '2027-01-16'],
    ['has no start on the page', '2027-01-16T08:00:00Z', undefined],
    ['has an unreadable start on the page', '2027-01-16T08:00:00Z', 'doors at 8:00ish, TBD 99:99']
  ])('leaves a start alone when it %s', (_, stored, eventStartDate) => {
    expect(correctMisreadTimes(row(stored), { eventStartDate })).toBeNull();
  });

  it('finds nothing to change on a second run', () => {
    const page = { eventStartDate: '2027-01-16T8:30', eventEndDate: '2027-01-16T9:30' };
    const first = correctMisreadTimes(row('2027-01-16T08:30:00Z', '2027-01-16T09:30:00Z'), page);
    expect(correctMisreadTimes({ start_date: first.start, end_date: first.end }, page)).toBeNull();
  });
});
