import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import {
  applyTestArchiveMetadata,
  getCachedPdfParse,
  getSubscriptionStatus,
  getUserMonthlyArchiveTests,
  getUserTestIdBySource,
  logApiUsage,
  savePdfParseCache,
  saveTest,
} from '@/lib/database';
import { tournamentTitle } from '@/lib/drive-archive';
import { getDriveExam, type DriveExam } from '@/lib/drive-archive-data';
import { DriveFileError, getDrivePdf } from '@/lib/drive-file';
import { convertExam, copyQuestions, ExamRefusedError, type ConversionUsage } from '@/lib/exam-converter';
import { PARSING_MODEL } from '@/lib/openai';
import { openPdf, type PdfPages } from '@/lib/pdf-pages';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { FREE_ARCHIVE_TESTS_MONTHLY_LIMIT } from '@/lib/stripe';
import { divisionLabel } from '@/lib/test-archive';
import type { Question, Test } from '@/lib/types';
import { generateId, questionAnswerKey } from '@/lib/utils';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Raised when conversion changes enough that old results should not be reused. */
const CONVERTER_VERSION = 1;
/** A Science Olympiad event is one 50-minute block. */
const EVENT_SECONDS = 50 * 60;

/** Keeps these copies apart from a plain import of the same file. */
const sourceUrl = (exam: DriveExam) => `${exam.url}#take-online`;

async function allowance(userId: string) {
  const [status, used] = await Promise.all([getSubscriptionStatus(userId), getUserMonthlyArchiveTests(userId)]);
  return { isPro: status === 'active', used, limit: FREE_ARCHIVE_TESTS_MONTHLY_LIMIT };
}

/** Conversions running now, so that two requests for one file pay for it once. */
const running = new Map<string, Promise<Question[]>>();

function questionsFor(exam: DriveExam, usage: ConversionUsage): Promise<Question[]> {
  const existing = running.get(exam.test.id);
  if (existing) return existing;
  const started = readOrConvert(exam, usage).finally(() => running.delete(exam.test.id));
  running.set(exam.test.id, started);
  return started;
}

/** The converted questions: from an earlier conversion, or by doing it now. */
async function readOrConvert(exam: DriveExam, usage: ConversionUsage): Promise<Question[]> {
  const url = sourceUrl(exam);
  const cached = await getCachedPdfParse(url);
  if (cached?.metadata?.converterVersion === CONVERTER_VERSION && cached.metadata.key === exam.key.id) {
    if (cached.metadata.refusal) throw new ExamRefusedError(cached.metadata.refusal);
    return cached.questions;
  }

  const metadata = { converterVersion: CONVERTER_VERSION, key: exam.key.id };
  const files = [exam.test, exam.key, ...(exam.images ? [exam.images] : [])];
  // Settled, so that whatever was opened can be closed when another one fails
  const opened = await Promise.allSettled(files.map(async (file) => openPdf(await getDrivePdf(file))));
  const pagesOf = (index: number): PdfPages => {
    const result = opened[index];
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  };
  try {
    const test = pagesOf(0);
    const key = pagesOf(1);
    // The test can be taken without its image sheet
    const images = opened[2]?.status === 'fulfilled' ? opened[2].value : null;
    const { questions } = await convertExam({
      test,
      key,
      event: exam.event,
      source: {
        file: exam.test.id,
        ...(exam.images && images ? { images: { file: exam.images.id, pages: images.count } } : {}),
      },
      usage,
    });
    await savePdfParseCache(url, questions, metadata, test.count);
    return questions;
  } catch (error) {
    // Remembered, so that nobody pays or waits for the same refusal again
    if (error instanceof ExamRefusedError) {
      await savePdfParseCache(url, [], { ...metadata, refusal: error.message });
    }
    throw error;
  } finally {
    await Promise.all(
      opened.map((result) => (result.status === 'fulfilled' ? result.value.close().catch(() => undefined) : null))
    );
  }
}

function buildTest(exam: DriveExam, questions: Question[]): { test: Test; scored: number } {
  const scored = questions.filter((q) => questionAnswerKey(q) !== undefined).length;
  const tournament = tournamentTitle(exam.tournament);
  const place = [exam.year, tournament].filter(Boolean).join(' ');
  return {
    scored,
    test: {
      id: generateId(),
      year: exam.year ?? new Date().getFullYear(),
      title: `${exam.event} – ${place}`.slice(0, 300),
      description:
        [`A past test from ${place}`, divisionLabel(exam.division)].filter(Boolean).join(', ') +
        '. AI read the questions and the answers from the tournament’s test and key, so check the original page if something looks wrong.' +
        (scored < questions.length ? ` ${questions.length - scored} of ${questions.length} questions are not scored.` : ''),
      difficulty: /\bnationals?\b/i.test(tournament)
        ? 'National'
        : /\bstates?\b(?! univ)/i.test(tournament)
          ? 'State'
          : /\bregionals?\b/i.test(tournament)
            ? 'Regional'
            : 'Invitational',
      totalTime: EVENT_SECONDS,
      totalPoints: questions.reduce((sum, q) => sum + q.points, 0),
      topic: exam.event,
      questions: copyQuestions(questions),
    },
  };
}

/** GET ?file=<id>: whether the student already has it, and what they have left. */
export async function GET(request: NextRequest) {
  const userId = (await auth())?.user?.id;
  if (!userId) return NextResponse.json({ error: 'Please sign in' }, { status: 401 });
  const exam = getDriveExam(new URL(request.url).searchParams.get('file') ?? '');
  if (!exam) return NextResponse.json({ error: 'This test cannot be taken online' }, { status: 404 });
  try {
    const [testId, left] = await Promise.all([getUserTestIdBySource(userId, sourceUrl(exam)), allowance(userId)]);
    return NextResponse.json({ testId, ...left }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Take online: failed to load the allowance:', error);
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}

/** POST { file }: a private copy of a listed test, for the signed-in student. */
export async function POST(request: NextRequest) {
  const userId = (await auth())?.user?.id;
  if (!userId) return NextResponse.json({ error: 'Please sign in' }, { status: 401 });

  const body = await request.json().catch(() => null);
  // Only listed files: a request cannot name a document of its own
  const exam = typeof body?.file === 'string' ? getDriveExam(body.file) : null;
  if (!exam) return NextResponse.json({ error: 'This test cannot be taken online' }, { status: 404 });

  try {
    const existing = await getUserTestIdBySource(userId, sourceUrl(exam));
    if (existing) return NextResponse.json({ testId: existing });

    const rate = checkRateLimit('archive-take-online', userId, 10, 10 * 60 * 1000);
    if (!rate.allowed) return rateLimitResponse(rate.resetAt);

    const { isPro, used, limit } = await allowance(userId);
    if (!isPro && used >= limit) {
      return NextResponse.json(
        {
          error: `You have added all ${limit} free archive tests for this month. Pro has no monthly limit, and the original files are always free to open.`,
          limitReached: true,
        },
        { status: 403 }
      );
    }
  } catch (error) {
    // Without the allowance there is no telling what this would cost
    console.error('Take online: failed to check the allowance:', error);
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }

  const log = { userId, endpoint: 'archive-take-online', model: PARSING_MODEL, topic: exam.event };
  // Stays at zero when an earlier or another request's conversion is used
  const usage: ConversionUsage = { promptTokens: 0, completionTokens: 0, costUsd: 0 };
  const spent = () => ({ ...usage, totalTokens: usage.promptTokens + usage.completionTokens });
  try {
    const questions = await questionsFor(exam, usage);
    const { test, scored } = buildTest(exam, questions);
    await saveTest(test, sourceUrl(exam), undefined, userId);
    // Saved from here on: a failure below must not read as a failed conversion
    await Promise.all([
      applyTestArchiveMetadata(test.id, {
        tournament: tournamentTitle(exam.tournament),
        division: exam.division ?? undefined,
      }),
      logApiUsage({
        ...log,
        ...spent(),
        questionCount: questions.length,
        success: true,
      }),
    ]).catch((error) => console.error('Take online: failed to record a conversion:', error));
    return NextResponse.json({ testId: test.id, questions: questions.length, scored });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`Take online failed for ${exam.test.id}:`, message);
    await logApiUsage({ ...log, ...spent(), success: false, errorMessage: message }).catch(() => undefined);
    if (error instanceof ExamRefusedError || error instanceof DriveFileError) {
      return NextResponse.json({ error: message, final: true }, { status: 422 });
    }
    return NextResponse.json(
      { error: 'The test could not be prepared this time. Please try again in a minute.' },
      { status: 502 }
    );
  }
}
