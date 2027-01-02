import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import {
  getAnsweredQuestionIds,
  getQuickPracticeCandidates,
} from '@/lib/database';
import {
  buildQuickPracticeTest,
  eventRunsInDivision,
  parseQuickPracticeOptions,
  pickQuickPracticeQuestions,
} from '@/lib/quick-practice';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { questionAnswerKey } from '@/lib/utils';

export const dynamic = 'force-dynamic';

/**
 * How many candidates are drawn before the pick is narrowed. Wide enough
 * that a student who has answered a lot still gets unseen questions when
 * there are any.
 */
const CANDIDATE_POOL = 120;

/**
 * Draws per ten minutes. A signed-in student has a bucket of their own; only
 * visitors share one by address, so a class behind one address is not cut
 * off by its own size.
 */
const RATE_LIMIT_MAX = 60;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

/**
 * POST /api/quick-practice
 * body: { topic, division?: 'B' | 'C' | 'both', count?: 5 | 10 | 15 | 20 }
 *
 * Builds, but does not store, a short test of random questions from the
 * public tests of an event. No AI runs, so this is not metered. Anyone may
 * ask, signed in or not; a signed-in student gets questions they have not
 * answered before first.
 */
export async function POST(request: NextRequest) {
  let userId: string | undefined;
  try {
    userId = (await auth())?.user?.id;
  } catch {
    // An unreadable session only costs the student their own bucket
  }
  const rateLimit = checkRateLimit(
    'quick-practice',
    userId ?? `ip:${getClientIp(request)}`,
    RATE_LIMIT_MAX,
    RATE_LIMIT_WINDOW_MS
  );
  if (!rateLimit.allowed) return rateLimitResponse(rateLimit.resetAt);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  try {
    const options = parseQuickPracticeOptions(body);
    if (!options) {
      return NextResponse.json({ error: 'topic is required' }, { status: 400 });
    }
    if (!eventRunsInDivision(options.topic, options.division)) {
      return NextResponse.json(
        { error: `${options.topic} does not run in Division ${options.division} in 2027.` },
        { status: 404 }
      );
    }

    const [candidates, answeredBefore] = await Promise.all([
      getQuickPracticeCandidates(options.topic, CANDIDATE_POOL),
      userId ? getAnsweredQuestionIds(userId) : Promise.resolve(new Set<string>()),
    ]);
    // A choice whose key names none of its options cannot be graded, so it is
    // never served, whatever the stored question says
    const servable = candidates.filter((question) => Boolean(questionAnswerKey(question)));
    const questions = pickQuickPracticeQuestions(servable, answeredBefore, options.count);

    if (questions.length === 0) {
      return NextResponse.json(
        { error: 'No practice questions are available for this event yet.' },
        { status: 404 }
      );
    }
    return NextResponse.json({ test: buildQuickPracticeTest(questions, options) });
  } catch (error) {
    console.error('Error building quick practice:', error);
    return NextResponse.json({ error: 'Failed to build quick practice' }, { status: 500 });
  }
}
