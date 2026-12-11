import { computeStreaks, daysWord } from '@/lib/streaks';

const NOW = new Date('2026-12-10T15:00:00Z');
/** ISO timestamp `offset` whole days before NOW (same time of day). */
const day = (offset: number) => new Date(NOW.getTime() - offset * 24 * 60 * 60 * 1000).toISOString();

describe('computeStreaks', () => {
  test('is all zero without attempts', () => {
    expect(computeStreaks([], NOW)).toEqual({ current: 0, longest: 0, activeDays: 0 });
  });

  test('counts consecutive days ending today', () => {
    expect(computeStreaks([day(0), day(1), day(2)], NOW)).toEqual({ current: 3, longest: 3, activeDays: 3 });
  });

  test('a streak is still alive the day after the last attempt', () => {
    expect(computeStreaks([day(1), day(2)], NOW)).toEqual({ current: 2, longest: 2, activeDays: 2 });
  });

  test('breaks after a missed day, while remembering the best run', () => {
    expect(computeStreaks([day(0), day(2), day(3)], NOW)).toEqual({ current: 1, longest: 2, activeDays: 3 });
  });

  test('two days without practice end the current streak', () => {
    expect(computeStreaks([day(2), day(3)], NOW)).toEqual({ current: 0, longest: 2, activeDays: 2 });
  });

  test('several attempts on one day count once', () => {
    // Built in UTC like every other fixture: computeStreaks buckets by UTC
    // day, so a local-time setHours() would land on a second day at UTC+9
    const morning = new Date(day(0)).setUTCHours(9, 0, 0, 0);
    expect(computeStreaks([day(0), day(0), new Date(morning).toISOString()], NOW))
      .toEqual({ current: 1, longest: 1, activeDays: 1 });
  });

  test('reads SQLite timestamps as UTC', () => {
    expect(computeStreaks(['2026-12-10 09:00:00', '2026-12-09 23:30:00'], NOW))
      .toEqual({ current: 2, longest: 2, activeDays: 2 });
  });

  test('ignores unparseable and empty values', () => {
    expect(computeStreaks([null, undefined, '', 'not a date'], NOW))
      .toEqual({ current: 0, longest: 0, activeDays: 0 });
  });
});

describe('daysWord', () => {
  test('a streak of one is a day, not "1 days"', () => {
    expect(daysWord(1)).toBe('day');
    expect(daysWord(0)).toBe('days');
    expect(daysWord(2)).toBe('days');
  });
});
