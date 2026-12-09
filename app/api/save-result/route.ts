import { NextRequest, NextResponse } from 'next/server';
import { saveTestResult } from '@/lib/database';
import { auth } from '@/auth';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const rateLimit = checkRateLimit('save-result', getClientIp(request), 60, 60 * 1000);
    if (!rateLimit.allowed) return rateLimitResponse(rateLimit.resetAt);

    const body = await request.json();

    const { testId, score, totalPoints, percentage, correctAnswers, totalQuestions, timeSpent } = body;

    if (!testId || score === undefined || totalPoints === undefined) {
      return NextResponse.json(
        { error: 'Missing required fields' },
        { status: 400 }
      );
    }

    const numericFields = [score, totalPoints, correctAnswers, totalQuestions, timeSpent];
    const isInvalid = (value: unknown) => value !== undefined &&
      (typeof value !== 'number' || !Number.isFinite(value) || value < 0);
    if (typeof testId !== 'string' || numericFields.some(isInvalid) || isInvalid(percentage)) {
      return NextResponse.json(
        { error: 'Invalid result data' },
        { status: 400 }
      );
    }
    // Derived here rather than trusted from the client, which could otherwise
    // store 100% for a zero score. A test with no gradable points has none.
    const safePercentage = totalPoints > 0
      ? Math.min(100, Math.max(0, Math.round((score / totalPoints) * 100)))
      : 0;

    // Get user ID from server session (more reliable than client-provided)
    const session = await auth();
    const userId = session?.user?.id;

    const result = await saveTestResult({
      id: `result-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      testId,
      userId: userId || undefined,
      score,
      totalPoints,
      percentage: safePercentage,
      correctAnswers: correctAnswers || 0,
      totalQuestions: totalQuestions || 0,
      timeSpent: timeSpent || 0,
    });

    return NextResponse.json({ success: true, result, userId: userId || null });
  } catch (error) {
    console.error('Error saving test result:', error);
    return NextResponse.json(
      { error: 'Failed to save test result' },
      { status: 500 }
    );
  }
}
