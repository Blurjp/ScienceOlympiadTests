import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getUserTestResults, getTestSummaries } from '@/lib/database';
import { computeStreaks } from '@/lib/streaks';
import { isQuickPracticeId, quickPracticeTopic } from '@/lib/quick-practice';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const session = await auth();

    if (!session?.user?.id) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const results = await getUserTestResults(session.user.id);

    // Fetch test titles/topics for all results in one batched query
    // Only public tests (or the caller's own) resolve to a title; anything
    // else stays "Unknown Test" so hidden ids are not confirmed.
    const summaries = await getTestSummaries(results.map((r) => r.testId), session.user.id);

    const resultsWithTests = results.map((result) => {
      const summary = summaries.get(result.testId);
      // A quick practice has no stored test: its event is named in the title
      // saved with the attempt, and there is no test to export from here
      const quickPractice = !summary && isQuickPracticeId(result.testId);
      return {
        id: result.id,
        testId: result.testId,
        // The live title wins when the viewer may see the test; the name
        // saved with the attempt still names a shared or since-deleted test.
        testTitle: summary?.title || result.testTitle || 'Unknown Test',
        testTopic:
          summary?.topic ||
          (quickPractice ? quickPracticeTopic(result.testTitle) : undefined) ||
          'Unknown',
        quickPractice,
        score: result.score,
        totalPoints: result.totalPoints,
        percentage: result.percentage,
        correctAnswers: result.correctAnswers,
        totalQuestions: result.totalQuestions,
        timeSpent: result.timeSpent,
        completedAt: toIsoDate(result.completedAt) || new Date().toISOString(),
        // Attempts saved before per-question answers were recorded cannot be
        // turned into a mistake review.
        hasAnswers: Boolean(result.answers?.length),
      };
    });

    return NextResponse.json({
      results: resultsWithTests,
      // Consecutive-day practice streak over every attempt, filters aside
      streak: computeStreaks(results.map((result) => result.completedAt)),
    });
  } catch (error) {
    console.error('Error fetching history:', error);
    return NextResponse.json(
      { error: 'Failed to fetch history' },
      { status: 500 }
    );
  }
}

/** SQLite CURRENT_TIMESTAMP is UTC without a zone; mark it so browsers don't read it as local time. */
function toIsoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const zoned = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;
  const date = new Date(zoned);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
