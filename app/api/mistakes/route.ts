import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import {
  getQuestionsByTestIds,
  getTestTopicsByIds,
  getUserTestResults,
} from '@/lib/database';
import { buildMistakeTest, collectMistakes } from '@/lib/mistakes';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/** At most this many past attempts are read per request. */
const MAX_REVIEWED_ATTEMPTS = 50;

/**
 * GET /api/mistakes?topic=Astronomy&resultId=<id>
 *
 * Builds (but does not store) a test made of the questions the signed-in
 * user got wrong or skipped. Without `resultId` every recorded attempt
 * contributes; with it, only that one attempt.
 */
export async function GET(request: NextRequest) {
  const rateLimit = checkRateLimit('mistakes', getClientIp(request), 30, 60 * 1000);
  if (!rateLimit.allowed) return rateLimitResponse(rateLimit.resetAt);

  try {
    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) {
      return NextResponse.json(
        { error: 'Sign in to review your mistakes', signInRequired: true },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const topic = (searchParams.get('topic') || '').trim().slice(0, 100) || undefined;
    const resultId = (searchParams.get('resultId') || '').trim().slice(0, 100) || undefined;

    let results = await getUserTestResults(userId);
    if (resultId) results = results.filter((result) => result.id === resultId);
    // Attempts saved before answers were recorded have nothing to review
    results = results
      .filter((result) => Boolean(result.answers?.length))
      .slice(0, MAX_REVIEWED_ATTEMPTS);

    if (results.length === 0) {
      return NextResponse.json({
        available: false,
        test: null,
        reviewedAttempts: 0,
        mistakes: 0,
      });
    }

    const testIds = Array.from(new Set(results.map((result) => result.testId)));
    const [questionsByTest, topicsByTest] = await Promise.all([
      getQuestionsByTestIds(testIds),
      getTestTopicsByIds(testIds),
    ]);
    const mistakes = collectMistakes({ results, questionsByTest, topicsByTest }, { topic });

    return NextResponse.json({
      available: mistakes.length > 0,
      test: mistakes.length > 0 ? buildMistakeTest(mistakes, topic) : null,
      reviewedAttempts: results.length,
      mistakes: mistakes.length,
    });
  } catch (error) {
    console.error('Failed to build the mistake review:', error);
    return NextResponse.json({ error: 'Failed to build the mistake review' }, { status: 500 });
  }
}
