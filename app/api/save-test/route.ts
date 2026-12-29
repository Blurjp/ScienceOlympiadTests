import { NextRequest, NextResponse } from 'next/server';
import {
  saveTest,
  TestWriteForbiddenError,
  applyTestArchiveMetadata,
  getScrapedTestById,
} from '@/lib/database';
import { isValidTestPayload } from '@/lib/test-validation';
import { Test } from '@/lib/types';
import { mapDifficultyForDatabase } from '@/lib/difficulty';
import { isAdminEmail } from '@/lib/admin-auth';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { normalizeDivision } from '@/lib/test-archive';
import { auth } from '@/auth';

export async function POST(request: NextRequest) {
  try {
    // Basic abuse protection
    const identity = getClientIp(request);
    const rateLimit = checkRateLimit('save-test', identity, 30, 60 * 1000);
    if (!rateLimit.allowed) return rateLimitResponse(rateLimit.resetAt);

    const body = await request.json();
    const { test } = body;

    if (!test) {
      return NextResponse.json(
        { error: 'No test data provided' },
        { status: 400 }
      );
    }

    // Validate test data: every field is typed and size-capped before it can
    // reach SQL, so a malformed payload is a 400 rather than a generic 500.
    if (!isValidTestPayload(test)) {
      return NextResponse.json(
        { error: 'Invalid test data structure' },
        { status: 400 }
      );
    }

    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) {
      return NextResponse.json(
        { error: 'Sign in to save a test to your library' },
        { status: 401 }
      );
    }
    const isAdmin = Boolean(session.user.email && isAdminEmail(session.user.email));

    // Map competition level to database-compatible difficulty
    const testToSave = {
      ...test,
      difficulty: mapDifficultyForDatabase(test.difficulty),
    } as Test;

    // Save test to database, attributing it to the signed-in user
    try {
      await saveTest(testToSave, undefined, undefined, userId, false, { isAdmin });
    } catch (dbError) {
      if (dbError instanceof TestWriteForbiddenError) {
        return NextResponse.json({ error: dbError.message }, { status: 403 });
      }
      console.error('Database error:', dbError);
      return NextResponse.json(
        { error: 'Failed to save test to database' },
        { status: 500 }
      );
    }

    // Test Archive hand-off: a test uploaded from an archived file carries
    // that file's tournament, division, and season. Unlike the URL importer
    // there are no bytes to check against the archive, so this only labels
    // the caller's own test. Best effort: never fails the save.
    const scrapedTestId = Number(body.scrapedTestId);
    if (Number.isInteger(scrapedTestId) && scrapedTestId > 0) {
      try {
        const entry = await getScrapedTestById(scrapedTestId);
        if (entry) {
          await applyTestArchiveMetadata(test.id, {
            tournament: entry.tournament?.trim() || undefined,
            division: normalizeDivision(entry.division) || undefined,
            year: entry.year,
          });
        }
      } catch (stampError) {
        console.error('Failed to tag test with archive metadata:', stampError);
      }
    }

    return NextResponse.json({
      success: true,
      testId: test.id,
    });
  } catch (error) {
    console.error('Server error:', error);
    return NextResponse.json(
      {
        error: 'An unexpected error occurred',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}
