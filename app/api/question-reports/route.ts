import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { saveQuestionReport } from '@/lib/database';
import {
  MAX_QUESTION_REPORT_COMMENT_LENGTH,
  QUESTION_REPORT_REASONS,
  type QuestionReportReason,
} from '@/lib/question-reports';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/question-reports
 * body: { questionId, reason: 'wrong-answer' | 'unclear' | 'typo' | 'other', comment? }
 *
 * Signed-in only (one open report per user and question), so a double
 * submission cannot flood the review queue. Only a stored question from a
 * test the user may see can be reported, and it is attributed to the test
 * that holds it; nothing about the test is taken from the request.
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

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
    const { questionId, reason, comment } = (body ?? {}) as Record<string, unknown>;

    const isId = (value: unknown): value is string =>
      typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
    if (!isId(questionId)) {
      return NextResponse.json(
        { error: 'questionId is required' },
        { status: 400 }
      );
    }
    if (!QUESTION_REPORT_REASONS.includes(reason as QuestionReportReason)) {
      return NextResponse.json(
        { error: 'reason must be one of: ' + QUESTION_REPORT_REASONS.join(', ') },
        { status: 400 }
      );
    }
    if (comment !== undefined && (typeof comment !== 'string' || comment.length > MAX_QUESTION_REPORT_COMMENT_LENGTH)) {
      return NextResponse.json(
        { error: `comment must be text of at most ${MAX_QUESTION_REPORT_COMMENT_LENGTH} characters` },
        { status: 400 }
      );
    }
    const commentText = typeof comment === 'string' ? comment : undefined;

    const result = await saveQuestionReport({
      questionId,
      userId,
      reason: reason as QuestionReportReason,
      comment: commentText,
    });

    if (!result) {
      return NextResponse.json(
        { error: 'This question cannot be reported: it was not saved, or its test is not available to you' },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, duplicate: result.duplicate });
  } catch (error) {
    console.error('Error saving question report:', error);
    return NextResponse.json({ error: 'Failed to save the report' }, { status: 500 });
  }
}
