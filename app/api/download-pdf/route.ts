import { NextRequest, NextResponse } from 'next/server';
import { extractText } from 'unpdf';
import {
  saveTest,
  getCachedPdfParse,
  savePdfParseCache,
  logApiUsage,
  applyTestArchiveMetadata,
  getScrapedTestById,
} from '@/lib/database';
import { PARSING_MODEL, createChatCompletion, computeCostUsd } from '@/lib/openai';
import { mapDifficultyForDatabase } from '@/lib/difficulty';
import { safeFetch, UnsafeUrlError } from '@/lib/url-guard';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { extractGoogleDriveFileId, toGoogleDriveDirectDownload } from '@/lib/google-drive';
import { normalizeParsedQuestions } from '@/lib/question-parser';
import { generateId } from '@/lib/utils';
import { normalizeDivision } from '@/lib/test-archive';
import { Test, Region } from '@/lib/types';
import { auth } from '@/auth';

export const dynamic = 'force-dynamic';

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB for downloads
const MAX_LLM_TEXT_CHARS = 300_000;
const PDF_PARSE_CACHE_VERSION = 2;

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export const maxDuration = 300; // 5 minutes for PDF processing (Vercel Pro max)

/**
 * Test Archive hand-off: when an import was launched from an archived file
 * (/import?scraped=<id>), copy that file's structured metadata — the
 * tournament, division, and season recorded for it — onto the saved test.
 * Only honored when the archived URL matches the requested URL, so an id
 * cannot label an unrelated import.
 */
async function resolveArchiveMetadata(
  scrapedTestId: number | undefined,
  url: string
): Promise<{ tournament?: string; division?: string; year?: number; topic?: string } | null> {
  if (!scrapedTestId) return null;
  // Best effort, like the same stamp in save-test: the parse has already
  // been paid for, so a failed lookup must not lose it behind an error.
  let entry: Awaited<ReturnType<typeof getScrapedTestById>>;
  try {
    entry = await getScrapedTestById(scrapedTestId);
  } catch (error) {
    console.error('Test Archive lookup failed; importing without its metadata:', error);
    return null;
  }
  if (!entry || entry.url.trim() !== url.trim()) return null;
  return {
    tournament: entry.tournament?.trim() || undefined,
    division: normalizeDivision(entry.division) || undefined,
    year: entry.year,
    topic: entry.topic,
  };
}

/** Persist the archive fields that saveTest() does not write. */
async function applyArchiveMetadata(
  testId: string,
  archive: Awaited<ReturnType<typeof resolveArchiveMetadata>>
): Promise<void> {
  if (!archive) return;
  // The test is already saved when this runs. Reporting the tag as an error
  // would show a failure for a test that exists, and a retry would save a
  // second copy from the cache.
  try {
    await applyTestArchiveMetadata(testId, {
      tournament: archive.tournament,
      division: archive.division,
      year: archive.year,
    });
  } catch (error) {
    console.error('Failed to tag test with archive metadata:', error);
  }
}

export async function POST(request: NextRequest) {
  const session = await auth();
  const userId = session?.user?.id;

  // Require authentication (bypass in development)
  const isDev = process.env.NODE_ENV === 'development';
  if (!session && !isDev) {
    return NextResponse.json(
      { error: 'Please sign in to import tests from URLs' },
      { status: 401 }
    );
  }

  // Cost-abuse protection: 10 imports per IP per 5 minutes
  const rateLimit = checkRateLimit('download-pdf', getClientIp(request), 10, 5 * 60 * 1000);
  if (!rateLimit.allowed) return rateLimitResponse(rateLimit.resetAt);

  try {
    const body = await request.json();
    const { url } = body;
    // Optional Test Archive hand-off (see resolveArchiveMetadata)
    const requestedArchiveId = Number(body.scrapedTestId);
    const scrapedTestId =
      Number.isInteger(requestedArchiveId) && requestedArchiveId > 0 ? requestedArchiveId : undefined;

    if (!url) {
      return NextResponse.json(
        { error: 'No URL provided' },
        { status: 400 }
      );
    }

    // Validate URL
    let pdfUrl: URL;
    try {
      pdfUrl = new URL(url);
    } catch {
      return NextResponse.json(
        { error: 'Invalid URL provided' },
        { status: 400 }
      );
    }

    // Convert Google Drive sharing URLs to direct download URLs
    let downloadUrl = pdfUrl.toString();
    const googleDriveFileId = extractGoogleDriveFileId(downloadUrl);
    if (googleDriveFileId) {
      downloadUrl = toGoogleDriveDirectDownload(googleDriveFileId);
      console.log(`Converted Google Drive URL to direct download: ${downloadUrl}`);
    }
    // Dropbox share links serve an HTML viewer page unless asked for a direct download
    if (/(^|\.)dropbox\.com$/i.test(pdfUrl.hostname)) {
      pdfUrl.searchParams.set('dl', '1');
      downloadUrl = pdfUrl.toString();
    }

    // Check cache first
    const cached = await getCachedPdfParse(url);
    if (
      cached &&
      cached.questions.length > 0 &&
      cached.metadata?.parserVersion === PDF_PARSE_CACHE_VERSION
    ) {
      // Create test from cached questions
      const metadata = cached.metadata || {};
      const archive = await resolveArchiveMetadata(scrapedTestId, url);
      // The archive records the event canonically; prefer it to the parse.
      const questions = normalizeParsedQuestions(
        cached.questions,
        archive?.topic || metadata.topic || 'General'
      );

      const totalPoints = questions.reduce((sum, q) => sum + q.points, 0);

      const test: Test = {
        id: generateId(),
        year: archive?.year ?? metadata.year ?? new Date().getFullYear(),
        title: metadata.title || `Test from ${pdfUrl.hostname}`,
        description: `Imported from ${url}`,
        difficulty: mapDifficultyForDatabase(metadata.difficulty || 'Regional') as any,
        totalTime: metadata.totalTime || 3600,
        totalPoints,
        topic: archive?.topic || metadata.topic || 'General',
        region: metadata.region as Region | undefined,
        questions,
      };

      await saveTest(test, url, undefined, userId);
      await applyArchiveMetadata(test.id, archive);

      return NextResponse.json({
        success: true,
        test,
        fromCache: true,
        source: archive ?? undefined,
        questionsFound: questions.length,
        sourceUrl: url,
        message: 'Test imported from cached parse results',
      });
    }

    // Download PDF with SSRF protection and a hard body-size cap
    let pdfBytes: Uint8Array;
    try {
      const { response, body } = await safeFetch(downloadUrl, MAX_FILE_SIZE, {
        headers: { 'User-Agent': BROWSER_UA },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      // A response that announces itself as HTML is never a PDF. Google Drive
      // is exempt: its virus-scan confirmation page is HTML too and is handled
      // below. Checking the header first keeps a 50 MB page from being decoded.
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (!googleDriveFileId && (contentType.includes('text/html') || contentType.includes('application/xhtml+xml'))) {
        return NextResponse.json(
          {
            error: 'The URL returned a webpage instead of a PDF file. This usually means the link requires login or the file is not directly accessible.',
            details: 'The server sent HTML content. Try using a direct download link.',
          },
          { status: 400 }
        );
      }

      pdfBytes = body;
    } catch (error) {
      if (error instanceof UnsafeUrlError) {
        return NextResponse.json(
          { error: error.message },
          { status: 400 }
        );
      }
      return NextResponse.json(
        {
          error: 'Failed to download PDF',
          details: error instanceof Error ? error.message : 'Network error',
        },
        { status: 500 }
      );
    }

    // Check if we got HTML instead of PDF (common with login pages, error pages, or Google Drive virus scan warning)
    const headerBytes = new TextDecoder().decode(pdfBytes.slice(0, 100));
    if (headerBytes.toLowerCase().includes('<html') || headerBytes.toLowerCase().includes('<!doctype')) {
      // Check if this is a Google Drive virus scan warning page. The confirm
      // token sits near the top of the page, so cap the decode: a large HTML
      // response must not be turned into one giant string.
      const htmlContent = new TextDecoder().decode(pdfBytes.slice(0, 256 * 1024));

      if (googleDriveFileId && (htmlContent.includes('virus scan') || htmlContent.includes('confirm='))) {
        // Try to extract the confirm token and retry with it
        const confirmMatch = htmlContent.match(/confirm=([a-zA-Z0-9_-]+)/);
        if (confirmMatch) {
          const confirmToken = confirmMatch[1];
          const retryUrl = `${toGoogleDriveDirectDownload(googleDriveFileId)}&confirm=${confirmToken}`;

          try {
            const { response: retryResponse, body: retryBytes } = await safeFetch(retryUrl, MAX_FILE_SIZE, {
              headers: { 'User-Agent': BROWSER_UA },
            });

            if (!retryResponse.ok) {
              return NextResponse.json(
                {
                  error: 'Google Drive rejected the confirmed download request.',
                  details: `Google Drive returned HTTP ${retryResponse.status}. Try downloading the file manually and using the Upload PDF feature instead.`,
                },
                { status: 400 }
              );
            }

            const retryHeader = new TextDecoder().decode(retryBytes.slice(0, 100));

            if (retryHeader.startsWith('%PDF')) {
              // Successfully got the PDF on retry - use this data
              pdfBytes = retryBytes;
            } else {
              // Still not a PDF after retry
              return NextResponse.json(
                {
                  error: 'Google Drive requires additional confirmation for this file.',
                  details: 'Try downloading the file manually and using the Upload PDF feature instead.'
                },
                { status: 400 }
              );
            }
          } catch (retryError) {
            if (retryError instanceof UnsafeUrlError) {
              return NextResponse.json(
                { error: retryError.message },
                { status: 400 }
              );
            }
            console.error('Google Drive retry failed:', retryError);
            return NextResponse.json(
              {
                error: 'Failed to download from Google Drive after virus scan bypass attempt.',
                details: 'Try downloading the file manually and using the Upload PDF feature instead.'
              },
              { status: 400 }
            );
          }
        } else {
          return NextResponse.json(
            {
              error: 'Google Drive requires additional confirmation for this file. This may be because the file is large or flagged for virus scanning.',
              details: 'Try downloading the file manually and using the Upload PDF feature instead.'
            },
            { status: 400 }
          );
        }
      } else if (googleDriveFileId && (htmlContent.includes('Request access') || htmlContent.includes('You need permission'))) {
        // Check if this is a Google Drive access denied page
        return NextResponse.json(
          {
            error: 'Access denied. The Google Drive file is not publicly shared.',
            details: 'Please make sure the file sharing is set to "Anyone with the link can view".'
          },
          { status: 403 }
        );
      } else {
        return NextResponse.json(
          {
            error: 'The URL returned a webpage instead of a PDF file. This usually means the link requires login or the file is not directly accessible.',
            details: 'The server returned HTML content instead of a PDF. Try using a direct download link.'
          },
          { status: 400 }
        );
      }
    }

    // Re-check the header with potentially updated bytes
    const finalHeaderBytes = new TextDecoder().decode(pdfBytes.slice(0, 100));

    if (!finalHeaderBytes.startsWith('%PDF')) {
      return NextResponse.json(
        {
          error: 'The downloaded file is not a valid PDF',
          details: `File starts with: ${finalHeaderBytes.substring(0, 20)}...`
        },
        { status: 400 }
      );
    }

    let text: string;
    let numPages: number;
    try {
      const result = await extractText(pdfBytes, { mergePages: true });
      text = result.text as string;
      numPages = result.totalPages;
    } catch (pdfError: any) {
      console.error('PDF parsing error:', pdfError?.message || pdfError);

      // Provide more specific error messages
      const errorMsg = pdfError?.message?.toLowerCase() || '';
      let userMessage = 'Failed to parse PDF.';

      if (errorMsg.includes('password') || errorMsg.includes('encrypted')) {
        userMessage = 'This PDF is password-protected. Please use an unprotected PDF.';
      } else if (errorMsg.includes('corrupt') || errorMsg.includes('invalid')) {
        userMessage = 'This PDF appears to be corrupted or in an unsupported format.';
      } else {
        userMessage = 'Failed to parse PDF. The file may be corrupted, password-protected, or in an unsupported format.';
      }

      return NextResponse.json(
        {
          error: userMessage,
          details: pdfError?.message || 'Unknown parsing error'
        },
        { status: 500 }
      );
    }

    if (!text || text.trim().length < 50) {
      return NextResponse.json(
        { error: 'PDF appears to be empty or contains only images (no extractable text)' },
        { status: 400 }
      );
    }

    // Use LLM to parse questions from PDF text
    if (!process.env.OPENAI_API_KEY) {
      return NextResponse.json(
        { error: 'OpenAI API key not configured' },
        { status: 500 }
      );
    }

    if (text.length > MAX_LLM_TEXT_CHARS) {
      return NextResponse.json(
        {
          error: 'This PDF contains too much text to import safely in one pass.',
          details: 'The document was not truncated or cached. Split it into smaller PDFs and try again.',
          code: 'PDF_TEXT_TOO_LONG',
        },
        { status: 422 }
      );
    }

    const systemPrompt = `You are a meticulous Science Olympiad test parser. You MUST extract EVERY SINGLE question from the provided PDF text. Do not skip any questions. Do not summarize.

CRITICAL: Extract ALL questions, even if there are many (30-50+ is common). Count them as you go.

For each question found:
1. The COMPLETE question text (do not truncate)
2. Type: "multiple-choice" if it has A/B/C/D options, otherwise "short-answer"
3. Options array for multiple choice, null for short-answer
4. Correct answer if visible, empty string if not
5. Point value if shown, default to 1
6. Category/topic

Also extract metadata:
- Title (if found)
- Topic/Event name
- Year (if found)
- Competition level (Invitational, Regional, State, National)

Return JSON:
{
  "metadata": {
    "title": "string or null",
    "topic": "string - the Science Olympiad event name",
    "year": "number or null",
    "difficulty": "Invitational|Regional|State|National"
  },
  "questions": [
    {
      "type": "multiple-choice or short-answer",
      "question": "the COMPLETE question text",
      "options": ["A) option", "B) option", "C) option", "D) option"] or null,
      "correctAnswer": "the answer if found, empty string if not",
      "points": 1,
      "category": "topic category"
    }
  ],
  "totalFound": <number of questions extracted>
}

IMPORTANT: You MUST include every numbered item (1, 2, 3...), lettered item (a, b, c...), or any question format found.`;

    const completion = await createChatCompletion({
      model: PARSING_MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Parse this Science Olympiad test PDF:\n\n${text}` }
      ],
      // Room for reasoning tokens (counted against the completion budget
      // on gpt-5-family models) plus the long JSON extraction
      maxCompletionTokens: 16000,
      reasoningEffort: 'low',
      responseFormatJson: true,
    });

    // Track usage
    const usage = completion.usage;
    const promptTokens = usage?.prompt_tokens || 0;
    const completionTokens = usage?.completion_tokens || 0;
    const totalTokens = usage?.total_tokens || 0;
    const costUsd = computeCostUsd(usage, { model: PARSING_MODEL });

    if (completion.choices[0]?.finish_reason === 'length') {
      await logApiUsage({
        userId,
        endpoint: 'download-pdf',
        model: PARSING_MODEL,
        promptTokens,
        completionTokens,
        totalTokens,
        costUsd,
        success: false,
        errorMessage: 'LLM response exceeded the output token limit',
      });

      return NextResponse.json(
        {
          error: 'The extracted test was too long for the AI response limit.',
          details: 'No partial result was saved or cached. Split the PDF into smaller sections and try again.',
          code: 'AI_OUTPUT_TRUNCATED',
        },
        { status: 422 }
      );
    }

    const content = completion.choices[0]?.message?.content;
    if (!content) {
      await logApiUsage({
        userId,
        endpoint: 'download-pdf',
        model: PARSING_MODEL,
        promptTokens,
        completionTokens,
        totalTokens,
        costUsd,
        success: false,
        errorMessage: 'Empty response from LLM',
      });

      return NextResponse.json(
        { error: 'Failed to parse questions from PDF' },
        { status: 500 }
      );
    }

    // Parse LLM response
    let parsed: any;
    try {
      parsed = JSON.parse(content);
    } catch (e) {
      return NextResponse.json(
        { error: 'Failed to parse LLM response' },
        { status: 500 }
      );
    }

    const questionsData = parsed.questions || [];
    const metadata = {
      ...(parsed.metadata || {}),
      parserVersion: PDF_PARSE_CACHE_VERSION,
    };

    if (questionsData.length === 0) {
      return NextResponse.json(
        { error: 'No questions could be extracted from the PDF' },
        { status: 400 }
      );
    }

    // Create question objects
    const archive = await resolveArchiveMetadata(scrapedTestId, url);
    // The archive records the event canonically; prefer it to the parse.
    const questions = normalizeParsedQuestions(
      questionsData,
      archive?.topic || metadata.topic || 'General'
    );

    // Save to cache for future use
    await savePdfParseCache(url, questions, metadata, numPages);

    // Create test object
    const totalPoints = questions.reduce((sum, q) => sum + q.points, 0);

    const test: Test = {
      id: generateId(),
      year: archive?.year ?? metadata.year ?? new Date().getFullYear(),
      title: metadata.title || `Test from ${pdfUrl.hostname}`,
      description: `Imported from ${url}`,
      difficulty: mapDifficultyForDatabase(metadata.difficulty || 'Regional') as any,
      totalTime: 3600,
      totalPoints,
      topic: archive?.topic || metadata.topic || 'General',
      questions,
    };

    // Save to database
    await saveTest(test, url, undefined, userId);
    await applyArchiveMetadata(test.id, archive);

    // Log successful usage
    await logApiUsage({
      userId,
      endpoint: 'download-pdf',
      model: PARSING_MODEL,
      promptTokens,
      completionTokens,
      totalTokens,
      costUsd,
      topic: metadata.topic,
      difficulty: metadata.difficulty,
      questionCount: questions.length,
      success: true,
    });

    return NextResponse.json({
      success: true,
      test,
      fromCache: false,
      source: archive ?? undefined,
      pages: numPages,
      questionsFound: questions.length,
      sourceUrl: url,
      message: `Successfully parsed ${questions.length} questions from PDF`,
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
