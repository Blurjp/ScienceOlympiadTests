import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqualStr } from '@/lib/admin-auth';
import { auth } from '@/auth';
import {
  saveReferenceQuestionsBatch,
  getReferenceQuestionStats,
  ReferenceQuestion,
  saveScrapedTestsBatch,
  getScrapedTestStats,
  getUnparsedScrapedTests,
  markScrapedTestAsParsed,
  ScrapedTest,
} from '@/lib/database';
import { processPDF } from '@/lib/pdf-parser-pipeline';

export const dynamic = 'force-dynamic';
export const maxDuration = 300; // 5 minutes for processing PDFs

import { isValidTopic } from '@/lib/topic-utils';
import { parseTestExchangeHTML, type ScrapedTestLink } from '@/lib/scioly-archive-parser';

// Scrape the Test Exchange Archive
async function scrapeTestExchangeArchive(): Promise<ScrapedTestLink[]> {
  try {
    const response = await fetch('https://scioly.org/wiki/index.php/Test_Exchange_Archive', {
      headers: {
        'User-Agent': 'SciOlyTestApp/1.0 (Educational Purpose)',
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch: ${response.status}`);
    }

    const html = await response.text();
    return parseTestExchangeHTML(html);
  } catch (error) {
    console.error('Error scraping Test Exchange Archive:', error);
    throw error;
  }
}

// Store scraped links to the scraped_tests table
async function storeScrapedLinks(links: ScrapedTestLink[]): Promise<{
  inserted: number;
  skipped: number;
  byTopic: Record<string, number>;
}> {
  const byTopic: Record<string, number> = {};

  // Filter to only tests with known topics
  const testsToStore: ScrapedTest[] = [];
  let preFilterSkipped = 0;

  for (const link of links) {
    // Skip if topic is unknown
    if (link.topic === 'Unknown' || !isValidTopic(link.topic)) {
      preFilterSkipped++;
      continue;
    }

    byTopic[link.topic] = (byTopic[link.topic] || 0) + 1;

    testsToStore.push({
      topic: link.topic, // Already normalized in parseTestExchangeHTML
      year: link.year,
      tournament: link.tournament,
      division: link.division,
      testType: link.type,
      url: link.url,
      title: link.title,
    });
  }

  // Batch save to database
  const result = await saveScrapedTestsBatch(testsToStore);

  return {
    inserted: result.inserted,
    skipped: result.skipped + preFilterSkipped,
    byTopic,
  };
}

async function checkAdminAccess(request: NextRequest): Promise<{ authorized: boolean; error?: string }> {
  // Option 1: Check for admin secret key in header (constant-time compare)
  const adminKey = request.headers.get('x-admin-key');
  if (adminKey && process.env.ADMIN_SECRET_KEY && timingSafeEqualStr(adminKey, process.env.ADMIN_SECRET_KEY)) {
    return { authorized: true };
  }

  // Option 2: Check session-based auth
  const session = await auth();
  if (!session?.user?.email) {
    return { authorized: false, error: 'Unauthorized' };
  }

  const adminEmails = process.env.ADMIN_EMAILS?.split(',') || [];
  if (!adminEmails.some((email) => timingSafeEqualStr(session.user!.email!, email.trim()))) {
    return { authorized: false, error: 'Admin access required' };
  }

  return { authorized: true };
}

export async function GET(request: NextRequest) {
  try {
    const access = await checkAdminAccess(request);
    if (!access.authorized) {
      return NextResponse.json({ error: access.error }, { status: 401 });
    }

    // Get current stats for both tables
    const referenceStats = await getReferenceQuestionStats();
    const scrapedStats = await getScrapedTestStats();

    return NextResponse.json({
      message: 'Test database stats',
      referenceQuestions: referenceStats,
      scrapedTests: scrapedStats,
    });
  } catch (error: any) {
    console.error('Error getting stats:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const access = await checkAdminAccess(request);
    if (!access.authorized) {
      return NextResponse.json({ error: access.error }, { status: 401 });
    }

    const body = await request.json();
    const { action } = body;

    if (action === 'scrape') {
      // Scrape the Test Exchange Archive and persist to scraped_tests table
      const links = await scrapeTestExchangeArchive();
      const result = await storeScrapedLinks(links);

      return NextResponse.json({
        message: 'Scraping complete - test metadata stored in database',
        totalLinksFound: links.length,
        ...result,
      });
    }

    if (action === 'scrape-html') {
      // The wiki now sits behind an anti-bot proof-of-work proxy (Anubis),
      // which a server-side fetch cannot pass — a plain scrape finds 0 links.
      // This action ingests the archive HTML fetched by a real browser
      // (which executes the challenge) and runs it through the exact same
      // parse + dedupe + store path as `scrape`.
      const { html } = body as { html?: string };

      if (typeof html !== 'string' || html.trim().length < 1000) {
        return NextResponse.json(
          { error: 'A non-empty `html` document is required' },
          { status: 400 }
        );
      }
      if (/anubis/i.test(html) && /challenge/i.test(html) && !/Test Exchange/i.test(html)) {
        return NextResponse.json(
          { error: 'This looks like the anti-bot challenge page, not the archive. Reload the page in a real browser first.' },
          { status: 400 }
        );
      }

      const links = parseTestExchangeHTML(html);
      const result = await storeScrapedLinks(links);

      return NextResponse.json({
        message: 'Archive HTML parsed and stored',
        totalLinksFound: links.length,
        ...result,
      });
    }

    if (action === 'import-questions') {
      // Import questions directly (from parsed PDFs or manual entry)
      const { questions } = body as { questions: ReferenceQuestion[] };

      if (!questions || !Array.isArray(questions)) {
        return NextResponse.json({ error: 'questions array required' }, { status: 400 });
      }

      const imported = await saveReferenceQuestionsBatch(questions);

      return NextResponse.json({
        message: 'Import complete',
        imported,
        total: questions.length,
      });
    }

    if (action === 'process') {
      // Process unparsed PDFs using GPT-4 Vision
      const { limit = 5, topic } = body;

      if (!process.env.OPENAI_API_KEY) {
        return NextResponse.json({ error: 'OpenAI API key not configured' }, { status: 500 });
      }

      // Get unparsed tests (optionally filtered by topic)
      let unparsedTests = await getUnparsedScrapedTests(limit);

      if (topic) {
        unparsedTests = unparsedTests.filter(t => t.topic === topic);
      }

      // Only process "test" type, not "key" or "answer_sheet"
      unparsedTests = unparsedTests.filter(t => t.testType === 'test' || t.testType === 'unknown');

      if (unparsedTests.length === 0) {
        return NextResponse.json({
          message: 'No unparsed tests to process',
          processed: 0,
        });
      }

      const results: {
        id: number;
        title: string;
        success: boolean;
        questionsExtracted: number;
        pageCount?: number;
        totalPages?: number;
        truncated?: boolean;
        error?: string;
      }[] = [];

      // Process each PDF
      for (const test of unparsedTests) {
        console.log(`Processing: ${test.title} (${test.url})`);

        // Determine difficulty from tournament/title
        let difficulty: 'Invitational' | 'Regional' | 'State' | 'National' = 'Invitational';
        const lowerTitle = (test.title || '').toLowerCase();
        const lowerTournament = (test.tournament || '').toLowerCase();

        if (lowerTitle.includes('national') || lowerTournament.includes('national')) {
          difficulty = 'National';
        } else if (lowerTitle.includes('state') || lowerTournament.includes('state')) {
          difficulty = 'State';
        } else if (lowerTitle.includes('regional') || lowerTournament.includes('regional')) {
          difficulty = 'Regional';
        }

        try {
          const result = await processPDF(
            test.url,
            test.topic,
            difficulty,
            process.env.OPENAI_API_KEY!,
            test.year,
            test.tournament,
            test.division as 'B' | 'C' | undefined
          );

          if (result.success && result.questions.length > 0) {
            // Save extracted questions to database
            await saveReferenceQuestionsBatch(result.questions);

            // Mark test as parsed
            await markScrapedTestAsParsed(test.id!, result.questions.length);

            // Log truncation warning if applicable
            if (result.truncated) {
              console.warn(`PDF truncated: ${test.title} - processed ${result.pageCount}/${result.totalPages} pages`);
            }

            results.push({
              id: test.id!,
              title: test.title || 'Unknown',
              success: true,
              questionsExtracted: result.questions.length,
              pageCount: result.pageCount,
              totalPages: result.totalPages,
              truncated: result.truncated,
            });
          } else {
            results.push({
              id: test.id!,
              title: test.title || 'Unknown',
              success: false,
              questionsExtracted: 0,
              pageCount: result.pageCount,
              totalPages: result.totalPages,
              truncated: result.truncated,
              error: result.error || 'No questions extracted',
            });
          }
        } catch (err: any) {
          results.push({
            id: test.id!,
            title: test.title || 'Unknown',
            success: false,
            questionsExtracted: 0,
            error: err.message,
          });
        }

        // Add delay between requests to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 2000));
      }

      const totalExtracted = results.reduce((sum, r) => sum + r.questionsExtracted, 0);
      const successCount = results.filter(r => r.success).length;

      return NextResponse.json({
        message: 'PDF processing complete',
        processed: results.length,
        successful: successCount,
        totalQuestionsExtracted: totalExtracted,
        results,
      });
    }

    return NextResponse.json({ error: 'Invalid action. Use "scrape", "import-questions", or "process"' }, { status: 400 });
  } catch (error: any) {
    console.error('Error in scrape-tests:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
