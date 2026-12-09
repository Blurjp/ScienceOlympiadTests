import { NextRequest, NextResponse } from 'next/server';
import { saveTest, logApiUsage, getSubscriptionStatus, getUserMonthlyAIGenerations, getCachedGeneration, saveCachedGeneration, getReferenceQuestions, formatReferenceQuestionsForPrompt, getTopicMeta, TopicMeta, getAvailableExamSources, getExamSourceById, DynamicExamSource } from '@/lib/database';
import { GENERATION_MODEL, GENERATION_REASONING_EFFORT, createChatCompletion, computeCostUsd } from '@/lib/openai';
import { mapDifficultyForDatabase } from '@/lib/difficulty';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { generateId } from '@/lib/utils';
import { Test, Question } from '@/lib/types';
import { auth } from '@/auth';
import { FREE_TIER_MONTHLY_LIMIT } from '@/lib/stripe';
import { validateOriginalContent, validateAndRepairQuestions, normalizeQuestionType, ValidQuestionType } from '@/lib/similarity-check';
import { TOPIC_DESCRIPTIONS, DIFFICULTY_DESCRIPTIONS } from '@/lib/topic-descriptions';
import {
  divisionScopePrompt,
  generationScopeKey,
  parseGenerationOptions,
  subtopicFocusPrompt,
  type DivisionOption,
} from '@/lib/generation-options';
import { SEASON_2027_DIVISIONS } from '@/lib/divisions';
import { getSeedQuestionsForTopic } from '@/lib/seed-reference-questions';

export const dynamic = 'force-dynamic';

export const maxDuration = 120; // 2 minutes for PDF processing

interface GenerateFromPDFRequest {
  sourceId: string;
  questionCount?: number;
  division?: 'B' | 'C' | 'both';
  subtopic?: string;
}

// Meta-information structure (NO copyrightable content)
interface ExamMetaInfo {
  difficultyLevel: string;
  timeLimitMinutes: number;
  hasCalculations: boolean;
  hasDiagrams: boolean;
  hasLabProcedures: boolean;
  // Real data from reference questions (when available)
  subtopics: string[];
  subtopicCount: number; // Accurate count of questions with subtopics
  hasRealData: boolean;
}

// System prompt for safe generation. The division line is filled in per
// request: an exam source does not record which division it was written for,
// so the user's choice decides what the questions may rely on.
function buildSafeGenerationSystemPrompt(division: DivisionOption): string {
  const level = division === 'C'
    ? 'Division C (high school level)'
    : division === 'B'
      ? 'Division B (middle school level)'
      : 'Division B and Division C (middle school and high school level; stay within content both divisions share)';
  return `You are generating a completely original Science Olympiad practice test.

CRITICAL COPYRIGHT SAFETY INSTRUCTIONS:

You will receive ONLY meta-information about an existing exam structure.

You MUST NOT:
1. Reproduce, copy, or quote any question from any source
2. Paraphrase or rephrase any existing question
3. Create questions with the same specific scenarios or contexts as real exams
4. Use the same numerical values or specific examples
5. Create content that could be considered a derivative work

You MUST:
1. Generate entirely NEW questions from scratch
2. Use different scenarios, contexts, and examples
3. Test similar broad topics through completely different angles
4. Create original numerical values and examples
5. Design new problem structures that assess skills differently

Every question must be:
- Completely original and not derived from any source
- Scientifically accurate for ${level}
- Appropriate for the indicated difficulty level`;
}

// Extract meta-information for generation
// Uses real data from reference questions when available
async function extractMetaInformation(source: DynamicExamSource): Promise<ExamMetaInfo> {
  const topic = source.topic;
  const level = source.level;

  // Query real data from reference_questions table, filtered by difficulty
  let topicMeta: TopicMeta | null = null;
  try {
    topicMeta = await getTopicMeta(topic, level);
    // If no data for this difficulty, fall back to all difficulties
    if (!topicMeta.hasData) {
      topicMeta = await getTopicMeta(topic);
    }
  } catch (err) {
    console.warn('Failed to get topic meta (non-fatal):', err);
  }

  // Extract subtopics from real data (for prompt guidance)
  const subtopics = topicMeta?.hasData
    ? topicMeta.subtopics.slice(0, 5).map(s => s.subtopic)
    : [];

  // Determine characteristics based on topic
  const isLabEvent = ['Chemistry Lab', 'Forensics'].includes(topic);
  const isCalculationHeavy = ['Astronomy', 'Optics', 'Dynamic Planet', 'Machines'].includes(topic);

  return {
    difficultyLevel: level,
    timeLimitMinutes: 50,
    hasCalculations: isCalculationHeavy,
    hasDiagrams: true,
    hasLabProcedures: isLabEvent,
    // Real data fields
    subtopics,
    subtopicCount: topicMeta?.subtopicCount || 0,
    hasRealData: topicMeta?.hasData || false,
  };
}

/**
 * Free-tier usage limit check. Returns a 403 response when the user is out
 * of monthly generations, or null when generation may proceed.
 */
async function checkUsageLimit(userId: string | undefined): Promise<NextResponse | null> {
  if (!userId) return null;
  try {
    const subscriptionStatus = await getSubscriptionStatus(userId);

    if (subscriptionStatus !== 'active') {
      const monthlyUsage = await getUserMonthlyAIGenerations(userId);

      if (monthlyUsage >= FREE_TIER_MONTHLY_LIMIT) {
        return NextResponse.json(
          {
            error: 'Monthly limit reached',
            limitReached: true,
            used: monthlyUsage,
            limit: FREE_TIER_MONTHLY_LIMIT,
            message: `You've used all ${FREE_TIER_MONTHLY_LIMIT} free AI test generations this month. Upgrade to Pro for unlimited access.`,
          },
          { status: 403 }
        );
      }
    }
  } catch (limitError) {
    console.error('Usage limit check error (non-fatal):', limitError);
    // Continue anyway - don't block on limit check failure
  }
  return null;
}

/** Fetch few-shot reference questions for the prompt (non-fatal). */
async function fetchReferenceExamples(topic: string, level: string): Promise<string> {
  try {
    // First try database (for scraped/imported questions)
    const dbQuestions = await getReferenceQuestions({
      topic,
      difficulty: level,
      division: 'C', // Science Olympiad Division C only
      limit: 3,
      minQuality: 7,
      requireAnswer: true, // Filter out placeholder answers for few-shot examples
    });

    if (dbQuestions.length > 0) {
      return formatReferenceQuestionsForPrompt(dbQuestions);
    }

    // Fall back to seed questions
    const seedQuestions = getSeedQuestionsForTopic(topic);
    const filtered = seedQuestions
      .filter(q => q.difficulty === level || seedQuestions.length < 5)
      .slice(0, 3);
    if (filtered.length > 0) {
      return formatReferenceQuestionsForPrompt(filtered);
    }
  } catch (refError) {
    console.error('Error fetching reference questions (non-fatal):', refError);
  }
  return '';
}

export async function POST(request: NextRequest) {
  // Cost-abuse protection: 8 generations per IP per 5 minutes
  const rateLimit = checkRateLimit('generate-from-pdf', getClientIp(request), 8, 5 * 60 * 1000);
  if (!rateLimit.allowed) return rateLimitResponse(rateLimit.resetAt);

  const session = await auth();
  const userId = session?.user?.id;

  // Check for admin key bypass
  const adminKey = request.headers.get('x-admin-key');
  const isAdminBypass = adminKey && adminKey === process.env.ADMIN_SECRET_KEY;

  // Require authentication (bypass in development or with admin key)
  const isDev = process.env.NODE_ENV === 'development';
  if (!session && !isDev && !isAdminBypass) {
    return NextResponse.json(
      { error: 'Authentication required', signInRequired: true },
      { status: 401 }
    );
  }

  try {
    const body: GenerateFromPDFRequest = await request.json();
    const { sourceId, questionCount: requestedCount = 20 } = body;

    if (!sourceId) {
      return NextResponse.json(
        { error: 'Source ID is required' },
        { status: 400 }
      );
    }

    // Look up the source from database (preserves exact topic name via base64 encoding)
    const examSource = await getExamSourceById(sourceId);
    if (!examSource) {
      return NextResponse.json(
        { error: 'Invalid source ID or source not found in database' },
        { status: 400 }
      );
    }

    const examSourceName = `${examSource.topic} - ${examSource.level}`;

    // The count goes straight into the prompt and the completion budget, so
    // it must be a sane integer. Tests above 20 questions are a Pro feature
    // here too, matching the topic generator.
    const count = Number(requestedCount);
    if (!Number.isInteger(count) || count < 1 || count > 40) {
      return NextResponse.json(
        { error: 'questionCount must be a whole number between 1 and 40' },
        { status: 400 }
      );
    }
    const questionCount = count;

    // Division and subtopic narrow the generation. They are part of the cache
    // key, so a Division B request never gets a cached Division C test, while
    // the default scope keeps using everything cached before they existed.
    const options = parseGenerationOptions(body);
    const sourceDivision = SEASON_2027_DIVISIONS[examSource.topic];
    if (sourceDivision === 'B' || sourceDivision === 'C') options.division = sourceDivision;
    const cacheSourceId = `${sourceId}${generationScopeKey(options)}`;
    const scopeTitle = options.subtopic ? `: ${options.subtopic}` : '';

    // Cached tests are available even after the monthly generation limit —
    // and whatever their size: the limits below only price new generations.
    const cached = await getCachedGeneration(cacheSourceId, questionCount);
    if (cached) {
      try {
        const cachedQuestions = JSON.parse(cached.generatedQuestions);
        const cachedMeta = cached.metaInfo ? JSON.parse(cached.metaInfo) : null;

        // Assign new IDs to cached questions for uniqueness
        const questions: Question[] = cachedQuestions.map((q: any) => ({
          ...q,
          id: generateId(),
        }));

        const totalPoints = questions.reduce((sum: number, q: Question) => sum + q.points, 0);
        const totalTime = (cachedMeta?.timeLimitMinutes || 50) * 60;

        const test: Test = {
          id: generateId(),
          year: new Date().getFullYear(),
          title: `Original Practice: ${examSource.topic}${scopeTitle} (${examSource.level}-style)`,
          description: `AI-generated original practice test inspired by ${examSource.level}-level exam structure. All questions are completely original and not copied from any source.`,
          difficulty: mapDifficultyForDatabase(examSource.level) as any,
          totalTime,
          totalPoints,
          topic: examSource.topic,
          questions,
        };

        let savedToLibrary = true;
        try {
          // Exam-inspired output stays private: it is derived from someone
          // else's uploaded exam, and an LLM working from a source exam can
          // reproduce questions near-verbatim. Only fully original routes
          // (generate-test, generate-ai-test) publish to the public library.
          await saveTest(test, undefined, undefined, userId);
        } catch (dbError) {
          console.error('Database save error (non-fatal):', dbError);
          savedToLibrary = false;
        }

        return NextResponse.json({
          success: true,
          test,
          questionCount: questions.length,
          totalPoints,
          totalTime,
          fromCache: true,
          saved: savedToLibrary,
          inspiredBy: {
            name: examSourceName,
            level: examSource.level,
            topic: examSource.topic,
          },
          disclaimer: 'This test contains completely original questions generated by AI.',
        });
      } catch (e) {
        // Cache parse failed, continue to generate new
        console.warn('Cache parse failed, generating fresh:', e);
      }
    }

    // Generating more than 20 questions is a Pro feature. This runs after the
    // cache lookup so an already-generated test stays available to everyone,
    // including users who have since downgraded.
    let isPro = false;
    if (userId) {
      try {
        isPro = (await getSubscriptionStatus(userId)) === 'active';
      } catch (statusError) {
        console.error('Subscription status check (non-fatal):', statusError);
      }
    }
    if (!isPro && !isAdminBypass && count > 20) {
      return NextResponse.json(
        {
          error: 'Larger tests are a Pro feature',
          upgradeRequired: true,
          message: 'Free plan tests are limited to 20 questions. Upgrade to Pro to generate up to 40 questions.',
        },
        { status: 403 }
      );
    }

    if (userId && !isAdminBypass) {
      const limitResponse = await checkUsageLimit(userId);
      if (limitResponse) return limitResponse;
    }

    if (!process.env.OPENAI_API_KEY) {
      return NextResponse.json(
        { error: 'OpenAI API key not configured' },
        { status: 500 }
      );
    }

    // Extract ONLY meta-information (never question content) and fetch
    // few-shot reference questions in parallel: independent DB work that
    // previously ran serially before the LLM call.
    const [metaInfo, referenceExamples] = await Promise.all([
      extractMetaInformation(examSource),
      fetchReferenceExamples(examSource.topic, examSource.level),
    ]);

    // Get topic and difficulty descriptions from shared module
    const topicDescription = TOPIC_DESCRIPTIONS[examSource.topic] || examSource.topic;
    const difficultyDescription = DIFFICULTY_DESCRIPTIONS[examSource.level] || examSource.level;

    // Build the generation prompt with topic knowledge and examples
    const metaInfoJson = JSON.stringify({
      time_limit_minutes: metaInfo.timeLimitMinutes,
      has_calculations: metaInfo.hasCalculations,
      has_diagrams: metaInfo.hasDiagrams,
    }, null, 2);

    // A requested focus replaces the spread across historical subtopics
    const subtopicGuidance = options.subtopic
      ? `\n${subtopicFocusPrompt(options.subtopic)}`
      : metaInfo.subtopics.length > 0
        ? `\nSUBTOPICS TO COVER (based on ${metaInfo.subtopicCount} ${metaInfo.difficultyLevel}-level historical questions):\n${metaInfo.subtopics.map(s => `- ${s}`).join('\n')}\nDistribute questions across these subtopics for comprehensive coverage.\n`
        : '';
    const divisionScope = divisionScopePrompt(options.division);

    const userPrompt = `Generate ${questionCount} completely ORIGINAL questions for a ${examSource.topic} Science Olympiad test.

TOPIC: ${examSource.topic}
FOCUS AREAS: ${topicDescription}
${subtopicGuidance}
DIFFICULTY LEVEL: ${metaInfo.difficultyLevel}
LEVEL DESCRIPTION: ${difficultyDescription}
${divisionScope}

META-INFORMATION (use as structural guide):
${metaInfoJson}
${referenceExamples ? `
${referenceExamples}

Use these historical examples as a guide for question style, difficulty, and format. Your questions must be COMPLETELY ORIGINAL but follow similar quality standards.
` : ''}
QUESTION TYPE: ALL MULTIPLE CHOICE
- Every question MUST be multiple-choice with exactly 4 options (A, B, C, D)
- All 4 options must be plausible - no obviously wrong answers
- correctAnswer MUST exactly match one of the options

OUTPUT FORMAT - Return a JSON object:
{
  "questions": [
    {
      "type": "multiple-choice",
      "question": "Original question here?",
      "options": ["A) Option 1", "B) Option 2", "C) Option 3", "D) Option 4"],
      "correctAnswer": "B) Option 2",
      "points": 1,
      "category": "${examSource.topic}"
    }
  ]
}

CRITICAL: For multiple-choice, correctAnswer MUST be the EXACT text of one of the options.
Generate exactly ${questionCount} original questions.`;

    // Enhanced system prompt with validation requirements
    const enhancedSystemPrompt = `${buildSafeGenerationSystemPrompt(options.division)}

CRITICAL REQUIREMENTS:
1. Every question MUST be factually correct - verify your knowledge before generating
2. ALL questions MUST be multiple-choice with exactly 4 options
3. correctAnswer MUST exactly match one of the options
4. All 4 options must be plausible - no obviously wrong answers

MATHEMATICAL ACCURACY:
- For ANY calculation question, work through the math step-by-step BEFORE generating
- ALWAYS verify unit conversions
- Double-check that your calculated answer is correct`;

    const completion = await createChatCompletion({
      model: GENERATION_MODEL,
      messages: [
        {
          role: 'system',
          content: enhancedSystemPrompt,
        },
        {
          role: 'user',
          content: userPrompt,
        },
      ],
      maxCompletionTokens: 16000,
      reasoningEffort: GENERATION_REASONING_EFFORT,
      responseFormatJson: true,
    });

    // Extract token usage
    const usage = completion.usage;
    const promptTokens = usage?.prompt_tokens || 0;
    const completionTokens = usage?.completion_tokens || 0;
    const totalTokens = usage?.total_tokens || 0;
    const costUsd = computeCostUsd(usage, { model: GENERATION_MODEL });

    const content = completion.choices[0]?.message?.content;
    if (!content) {
      // On reasoning models the completion budget includes reasoning tokens:
      // an empty response with finish_reason=length means the model spent it
      // all thinking. Distinguish that from a genuinely empty reply.
      const truncated = completion.choices[0]?.finish_reason === 'length';
      try {
        await logApiUsage({
          userId,
          endpoint: 'generate-from-pdf',
          model: GENERATION_MODEL,
          promptTokens,
          completionTokens,
          totalTokens,
          costUsd,
          topic: examSource.topic,
          difficulty: metaInfo.difficultyLevel,
          questionCount,
          success: false,
          errorMessage: truncated
            ? 'Generation hit the output token limit while reasoning (finish_reason=length)'
            : 'Empty response from API',
        });
      } catch (logError) {
        console.error('Failed to log API usage:', logError);
      }

      return NextResponse.json(
        {
          error: truncated
            ? 'The AI ran out of output space while composing this test. Please try again, or generate fewer questions.'
            : 'Failed to generate questions - empty response',
        },
        { status: truncated ? 422 : 500 }
      );
    }

    // Parse the response
    let questions: Question[];
    try {
      const parsed = JSON.parse(content);
      const questionArray = Array.isArray(parsed) ? parsed : (parsed.questions || []);

      if (!Array.isArray(questionArray) || questionArray.length === 0) {
        throw new Error('No questions in response');
      }

      // Validate and repair questions before final mapping
      const { validQuestions, rejectedQuestions, totalRepairs, allIssues } =
        validateAndRepairQuestions(questionArray);

      if (allIssues.length > 0) {
        console.warn('Question validation issues:', allIssues);
      }

      if (rejectedQuestions.length > 0) {
        console.warn(`Rejected ${rejectedQuestions.length} invalid questions:`,
          rejectedQuestions.map(r => r.issues));
      }

      if (validQuestions.length === 0) {
        throw new Error('All questions were invalid after validation');
      }

      // Map to final Question format with normalized types
      questions = validQuestions.map((q: any) => ({
        id: generateId(),
        type: normalizeQuestionType(q.type) as Question['type'],
        question: q.question,
        options: q.options,
        correctAnswer: q.correctAnswer,
        points: q.points || 1,
        category: q.category || examSource.topic,
      }));
    } catch (parseError) {
      console.error('JSON parse error:', parseError);
      return NextResponse.json(
        { error: 'Failed to parse generated questions' },
        { status: 500 }
      );
    }

    // Additional content quality validation
    const validation = validateOriginalContent(questions);
    if (!validation.isValid) {
      console.warn('Content validation warnings:', validation.issues);
    }

    // Check for duplicate questions (exact or near-exact matches)
    const questionTexts = questions.map(q => q.question);
    // Strip common question stems before comparing
    const commonStems = [
      'which of the following',
      'what is the',
      'which statement',
      'select the',
      'choose the',
      'identify the',
    ];
    const stripStems = (text: string): string => {
      let cleaned = text.toLowerCase().replace(/[^\w\s]/g, '').trim();
      for (const stem of commonStems) {
        if (cleaned.startsWith(stem)) {
          cleaned = cleaned.slice(stem.length).trim();
        }
      }
      return cleaned;
    };

    const duplicateIndices: number[] = [];
    for (let i = 0; i < questionTexts.length; i++) {
      for (let j = i + 1; j < questionTexts.length; j++) {
        const q1 = stripStems(questionTexts[i]);
        const q2 = stripStems(questionTexts[j]);
        // Check if core content (after stem removal) is >90% similar
        const minLen = Math.min(q1.length, q2.length);
        const maxLen = Math.max(q1.length, q2.length);
        // Only compare if both have substantial content after stem removal
        if (minLen > 30 && minLen / maxLen > 0.8) {
          // Check for high substring overlap
          if (q1.includes(q2.substring(0, Math.floor(q2.length * 0.9))) ||
              q2.includes(q1.substring(0, Math.floor(q1.length * 0.9)))) {
            duplicateIndices.push(j); // Mark later duplicate for removal
          }
        }
      }
    }

    // Remove duplicate questions
    if (duplicateIndices.length > 0) {
      const uniqueIndices = new Set(duplicateIndices);
      questions = questions.filter((_, idx) => !uniqueIndices.has(idx));
      console.warn(`Removed ${duplicateIndices.length} duplicate questions`);
    }

    // Calculate totals
    const totalPoints = questions.reduce((sum, q) => sum + q.points, 0);
    const totalTime = metaInfo.timeLimitMinutes * 60;

    // Create test
    const test: Test = {
      id: generateId(),
      year: new Date().getFullYear(),
      title: `Original Practice: ${examSource.topic}${scopeTitle} (${metaInfo.difficultyLevel}-style)`,
      description: `AI-generated original practice test inspired by ${metaInfo.difficultyLevel}-level exam structure. All questions are completely original and not copied from any source.`,
      difficulty: mapDifficultyForDatabase(metaInfo.difficultyLevel) as any,
      totalTime,
      totalPoints,
      topic: examSource.topic,
      questions,
    };

    // Persist the test, populate the generation cache, and log usage.
    // These are independent writes: run them in parallel, and don't fail the
    // response after the user has already waited out (and paid for) the
    // generation - a lost write is logged, not surfaced as a 500.
    const writeResults = await Promise.allSettled([
      // Exam-inspired output stays private (derived from an uploaded exam);
      // saveTest defaults to isPublic = false.
      saveTest(test, undefined, undefined, userId),
      saveCachedGeneration(
        cacheSourceId,
        undefined, // No specific URL for dynamic sources
        questionCount,
        questions,
        metaInfo
      ),
      logApiUsage({
        userId,
        endpoint: 'generate-from-pdf',
        model: GENERATION_MODEL,
        promptTokens,
        completionTokens,
        totalTokens,
        costUsd,
        topic: examSource.topic,
        difficulty: metaInfo.difficultyLevel,
        questionCount: questions.length,
        success: true,
      }),
    ]);
    writeResults.forEach((result, i) => {
      if (result.status === 'rejected') {
        console.error(`Post-generation write ${i} failed:`, result.reason);
      }
    });
    // A failed save is non-fatal for the response, but the user must know:
    // an unsaved test silently vanishing from "My Tests" is exactly the
    // "the app lost my tests" failure mode. surfaced via `saved: false`.
    const savedToLibrary = writeResults[0].status === 'fulfilled';

    return NextResponse.json({
      success: true,
      test,
      questionCount: questions.length,
      totalPoints,
      totalTime,
      fromCache: false,
      saved: savedToLibrary,
      inspiredBy: {
        name: examSourceName,
        level: examSource.level,
        topic: examSource.topic,
      },
      disclaimer: 'This test contains completely original questions generated by AI.',
    });

  } catch (error: any) {
    console.error('PDF-inspired generation error:', error);

    return NextResponse.json(
      {
        error: 'Failed to generate test',
        details: error?.message || 'Unknown error',
      },
      { status: 500 }
    );
  }
}

// GET endpoint to retrieve available exam sources (dynamically from scraped_tests)
export async function GET() {
  try {
    const sources = await getAvailableExamSources();

    return NextResponse.json({
      sources: sources.map(s => ({
        id: s.id,
        name: `${s.topic} - ${s.level}`,
        topic: s.topic,
        level: s.level,
        testCount: s.testCount,
        years: s.years,
        description: `${s.level}-level ${s.topic} (${s.testCount} test${s.testCount > 1 ? 's' : ''} available)`,
      })),
    });
  } catch (error: any) {
    console.error('Error fetching exam sources:', error);
    return NextResponse.json(
      { error: 'Failed to fetch exam sources', sources: [] },
      { status: 500 }
    );
  }
}
