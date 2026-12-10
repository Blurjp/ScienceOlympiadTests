import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import {
  QUESTION_REPORT_REASONS,
  saveQuestionReport,
  type QuestionReportReason,
} from '@/lib/database';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const MAX_COMMENT_LENGTH = 1000;

/**
 * POST /api/question-reports
 * body: { testId, questionId, reason: 'wrong-answer' | 'unclear' | 'typo' | 'other', comment? }
 *
 * Signed-in only (one open report per user and question), so a double
 * submission cannot flood the review queue.
 */
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) {
      return NextResponse.json(
        { error: 'Sign in to report a question', signInRequired: true },
        { status: 401 }
      );
    }

    const rateLimit = checkRateLimit('question-report', userId, 10, 60 * 60 * 1000);
    if (!rateLimit.allowed) return rateLimitResponse(rateLimit.resetAt);

    const body = await request.json();
    const { testId, questionId, reason, comment } = body ?? {};

    const isId = (value: unknown): value is string =>
      typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
    if (!isId(testId) || !isId(questionId)) {
      return NextResponse.json(
        { error: 'testId and questionId are required' },
        { status: 400 }
      );
    }
    if (!QUESTION_REPORT_REASONS.includes(reason as QuestionReportReason)) {
      return NextResponse.json(
        { error: 'reason must be one of: ' + QUESTION_REPORT_REASONS.join(', ') },
        { status: 400 }
      );
    }
    if (comment !== undefined && (typeof comment !== 'string' || comment.length > MAX_COMMENT_LENGTH)) {
      return NextResponse.json(
        { error: `comment must be text of at most ${MAX_COMMENT_LENGTH} characters` },
        { status: 400 }
      );
    }

    const result = await saveQuestionReport({
      testId,
      questionId,
      userId,
      reason: reason as QuestionReportReason,
      comment,
    });

    return NextResponse.json({ success: true, duplicate: result.duplicate });
  } catch (error) {
    console.error('Error saving question report:', error);
    return NextResponse.json({ error: 'Failed to save the report' }, { status: 500 });
  }
}
