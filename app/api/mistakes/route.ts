import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import {
  getQuestionsByTestIds,
  getQuestionsWithTopicByIds,
  getTestTopicsByIds,
  getUserTestResults,
} from '@/lib/database';
import { buildMistakeTest, collectMistakes } from '@/lib/mistakes';
import { isQuickPracticeId } from '@/lib/quick-practice';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/** At most this many past attempts are read per request. */
const MAX_REVIEWED_ATTEMPTS = 50;

/**
 * At most this many distinct quick-practice questions are read per request.
 * A quick practice has at most 20 questions, so this covers every attempt
 * reviewed; without it the ids, which the client wrote, set the number of
 * database reads a request can ask for.
 */
const MAX_QUICK_QUESTION_IDS = 1000;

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
    // A quick practice has no stored test: its questions are looked up by
    // the ids in the saved answers, so what was missed there is reviewed too
    const quickQuestionIds = Array.from(new Set(
      results
        .filter((result) => isQuickPracticeId(result.testId))
        .flatMap((result) => (result.answers ?? []).map((answer) => answer.questionId))
    )).slice(0, MAX_QUICK_QUESTION_IDS);
    const [questionsByTest, topicsByTest, questionsById] = await Promise.all([
      getQuestionsByTestIds(testIds),
      getTestTopicsByIds(testIds),
      getQuestionsWithTopicByIds(quickQuestionIds),
    ]);
    const mistakes = collectMistakes(
      { results, questionsByTest, topicsByTest, questionsById },
      { topic }
    );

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
