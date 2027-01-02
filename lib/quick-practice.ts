/**
 * Quick practice: a short test of random questions that already exist in
 * the public library. Nothing is written by an AI, so it costs nothing to
 * generate and never touches the monthly generation quota.
 *
 * Pure logic, plus the one request the browser makes. The route supplies
 * the candidate questions and what the user has answered before.
 */
import { Test, Question } from './types';
import { normalizeTopic } from './topic-utils';
import { DIVISION_OPTIONS, type DivisionOption } from './generation-options';
import { SEASON_2027_DIVISIONS } from './divisions';

export const QUICK_PRACTICE_COUNTS: readonly number[] = [5, 10, 15, 20];
export const DEFAULT_QUICK_PRACTICE_COUNT = 10;
/** Seconds per question, the pace of a mistake review. */
export const SECONDS_PER_QUESTION = 90;
const MAX_TOPIC_LENGTH = 100;

export interface QuickPracticeOptions {
  topic: string;
  division: DivisionOption;
  count: number;
}

/**
 * Read the options from a request body. There is no sensible default for
 * the event, so a request without one is rejected; the rest falls back.
 */
export function parseQuickPracticeOptions(input: unknown): QuickPracticeOptions | null {
  const body = (input ?? {}) as Record<string, unknown>;
  const topic = typeof body.topic === 'string' ? body.topic.trim().slice(0, MAX_TOPIC_LENGTH) : '';
  if (!topic) return null;
  const division = DIVISION_OPTIONS.find((value) => value === body.division) ?? 'both';
  const count =
    QUICK_PRACTICE_COUNTS.find((value) => value === Number(body.count)) ?? DEFAULT_QUICK_PRACTICE_COUNT;
  return { topic, division, count };
}

/**
 * Whether an event runs in the chosen division in 2027. Events that run in
 * both, events that are off this season's slate, and events the season
 * table does not list are open to either division.
 */
export function eventRunsInDivision(topic: string, division: DivisionOption): boolean {
  if (division === 'both') return true;
  const offered = SEASON_2027_DIVISIONS[topic];
  return offered === 'B' || offered === 'C' ? offered === division : true;
}

/**
 * Choose the questions. Ones this user has not answered before come first,
 * so one session after another keeps showing new material; once those run
 * out, the rest is used. Each group is shuffled.
 */
export function pickQuickPracticeQuestions(
  candidates: readonly Question[],
  answeredBefore: ReadonlySet<string>,
  count: number,
  random: () => number = Math.random
): Question[] {
  const fresh = candidates.filter((question) => !answeredBefore.has(question.id));
  const seen = candidates.filter((question) => answeredBefore.has(question.id));
  return [...shuffle(fresh, random), ...shuffle(seen, random)].slice(0, count);
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index--) {
    const swap = Math.min(index, Math.floor(random() * (index + 1)));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

/** A takeable test from the chosen questions. Not persisted anywhere. */
export function buildQuickPracticeTest(
  questions: readonly Question[],
  options: QuickPracticeOptions
): Test {
  const label = normalizeTopic(options.topic);
  const division = options.division === 'both' ? '' : ` (Division ${options.division})`;
  return {
    id: `quick-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    year: new Date().getFullYear(),
    title: `Quick practice: ${label}${division}`,
    description:
      `${questions.length} random questions from the public library. ` +
      `Quick practice does not use your monthly generations; the score is for this session.`,
    difficulty: 'Regional',
    totalTime: questions.length * SECONDS_PER_QUESTION,
    totalPoints: questions.reduce(
      (sum, question) => sum + (Number(question.points) > 0 ? Number(question.points) : 1),
      0
    ),
    topic: label,
    questions: [...questions],
  };
}

/** Whether a saved attempt was a quick practice, which has no stored test. */
export function isQuickPracticeId(testId: string): boolean {
  return testId.startsWith('quick-');
}

const QUICK_PRACTICE_TITLE_PREFIX = 'Quick practice: ';

/**
 * The event of a saved quick practice, read from the title it was given. A
 * quick practice is not stored as a test, so that title is the only record
 * of its event; anything that is not such a title answers undefined.
 */
export function quickPracticeTopic(title: string | null | undefined): string | undefined {
  if (!title?.startsWith(QUICK_PRACTICE_TITLE_PREFIX)) return undefined;
  return title
    .slice(QUICK_PRACTICE_TITLE_PREFIX.length)
    .replace(/ \(Division [BC]\)$/, '')
    .trim() || undefined;
}

/**
 * Ask the server for a quick practice. Rejects with the server's message,
 * which is written for the student ("No practice questions are available
 * for this event yet.").
 */
export async function requestQuickPractice(options: QuickPracticeOptions): Promise<Test> {
  let response: Response;
  try {
    response = await fetch('/api/quick-practice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    });
  } catch {
    // Offline, or the request was cut off: say something a student can act on
    throw new Error('Could not start quick practice. Please try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.test) {
    throw new Error(data.error || 'Could not start quick practice. Please try again.');
  }
  return data.test as Test;
}
