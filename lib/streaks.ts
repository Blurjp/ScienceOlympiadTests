/**
 * Practice streaks from the timestamps of saved attempts.
 *
 * Days are UTC calendar days. That is a simplification: a US user practising
 * every evening still gets one consecutive run, only shifted by a few hours,
 * and "today" is judged with the same clock as the timestamps SQLite stores.
 */
export interface StreakStats {
  /** Consecutive days ending today or yesterday. */
  current: number;
  /** Longest run of consecutive days. */
  longest: number;
  /** Distinct days with at least one attempt. */
  activeDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SQLITE_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/** "day" for one, "days" otherwise: streaks of one are the common case. */
export function daysWord(count: number): string {
  return count === 1 ? 'day' : 'days';
}

function toDay(value: string | Date | null | undefined): number | null {
  let date: Date;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === 'string' && SQLITE_TIMESTAMP.test(value)) {
    // SQLite CURRENT_TIMESTAMP is UTC without a zone marker
    date = new Date(`${value.replace(' ', 'T')}Z`);
  } else if (typeof value === 'string' && value) {
    date = new Date(value);
  } else {
    return null;
  }
  if (Number.isNaN(date.getTime())) return null;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / DAY_MS;
}

export function computeStreaks(
  completedAt: readonly (string | Date | null | undefined)[],
  now: Date = new Date()
): StreakStats {
  const days = new Set<number>();
  for (const value of completedAt) {
    const day = toDay(value);
    if (day !== null) days.add(day);
  }
  if (days.size === 0) return { current: 0, longest: 0, activeDays: 0 };

  const sorted = Array.from(days).sort((a, b) => a - b);

  let longest = 1;
  let run = 1;
  for (let index = 1; index < sorted.length; index++) {
    run = sorted[index] === sorted[index - 1] + 1 ? run + 1 : 1;
    if (run > longest) longest = run;
  }

  // The run is still alive if the last active day was today or yesterday
  const today = toDay(now) as number;
  let current = 0;
  if (sorted[sorted.length - 1] >= today - 1) {
    current = 1;
    for (let index = sorted.length - 2; index >= 0 && sorted[index] === sorted[index + 1] - 1; index--) {
      current++;
    }
  }

  return { current, longest, activeDays: days.size };
}
