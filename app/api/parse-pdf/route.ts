import { NextRequest, NextResponse } from 'next/server';
import { extractText } from 'unpdf';
import { auth } from '@/auth';
import { logApiUsage } from '@/lib/database';
import { PARSING_MODEL, createChatCompletion, computeCostUsd } from '@/lib/openai';
import { checkRateLimit, getClientIp, rateLimitResponse } from '@/lib/rate-limit';
import { normalizeParsedQuestions } from '@/lib/question-parser';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const PDF_EXTRACT_TIMEOUT = 120000; // 2 minutes timeout for PDF extraction
const MAX_LLM_TEXT_CHARS = 300_000;

// Extend serverless function timeout
export const maxDuration = 300; // 5 minutes (Vercel Pro max)

function log(step: string, data?: any) {
  const timestamp = new Date().toISOString();
  console.log(`[PDF-PARSE ${timestamp}] ${step}`, data ? JSON.stringify(data, null, 2) : '');
}

// Wrapper to add timeout to any promise
function withTimeout<T>(promise: Promise<T>, ms: number, errorMsg: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(errorMsg)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function POST(request: NextRequest) {
  const startTime = Date.now();
  log('START', { timestamp: startTime });

  try {
    // Cost-abuse protection: 10 uploads per IP per 5 minutes
    const rateLimit = checkRateLimit('parse-pdf', getClientIp(request), 10, 5 * 60 * 1000);
    if (!rateLimit.allowed) return rateLimitResponse(rateLimit.resetAt);

    // Attribute usage to the signed-in user when available (best-effort)
    const session = await auth();
    const userId = session?.user?.id;

    // Parsing spends LLM budget, so it is for signed-in users only: the
    // per-IP limiter lives in instance memory and cannot cap anonymous spend.
    if (!userId && process.env.NODE_ENV !== 'development') {
      return NextResponse.json(
        { error: 'Sign in to parse a PDF', signInRequired: true },
        { status: 401 }
      );
    }

    log('Step 1: Reading form data');
    const formData = await request.formData();
    const file = formData.get('file') as File;

    if (!file) {
      log('ERROR: No file provided');
      return NextResponse.json(
        { error: 'No file provided', step: 'file-check' },
        { status: 400 }
      );
    }

    log('Step 2: File received', {
      name: file.name,
      type: file.type,
      size: file.size,
      sizeKB: (file.size / 1024).toFixed(2) + ' KB'
    });

    // Validate file type
    if (file.type && file.type !== 'application/pdf' && file.type !== 'application/octet-stream') {
      log('ERROR: Invalid file type', { type: file.type });
      return NextResponse.json(
        { error: 'Invalid file type. Please upload a PDF file.', step: 'type-check', receivedType: file.type },
        { status: 400 }
      );
    }

    // Validate file size
    if (file.size > MAX_FILE_SIZE) {
      log('ERROR: File too large', { size: file.size, max: MAX_FILE_SIZE });
      return NextResponse.json(
        { error: 'File size exceeds 10MB limit.', step: 'size-check', size: file.size },
        { status: 400 }
      );
    }

    // Convert file to buffer
    log('Step 3: Converting file to buffer');
    const buffer = await file.arrayBuffer();
    const uint8Array = new Uint8Array(buffer);
    log('Step 3 complete', { bufferSize: uint8Array.length });

    // Check if it's actually a PDF (should start with %PDF)
    const headerBytes = new TextDecoder().decode(uint8Array.slice(0, 100));
    log('Step 4: Checking PDF header', { header: headerBytes.substring(0, 20) });

    // Check if we got HTML instead of PDF
    if (headerBytes.toLowerCase().includes('<html') || headerBytes.toLowerCase().includes('<!doctype')) {
      log('ERROR: File is HTML, not PDF');
      return NextResponse.json(
        {
          error: 'The uploaded file appears to be an HTML file, not a PDF.',
          details: 'Please upload a valid PDF file.',
          step: 'header-check'
        },
        { status: 400 }
      );
    }

    if (!headerBytes.startsWith('%PDF')) {
      log('ERROR: Invalid PDF header', { header: headerBytes.substring(0, 20) });
      return NextResponse.json(
        {
          error: 'The uploaded file is not a valid PDF.',
          details: `File header: ${headerBytes.substring(0, 20)}...`,
          step: 'header-check'
        },
        { status: 400 }
      );
    }

    // Parse PDF using unpdf with timeout
    log('Step 5: Extracting text with unpdf');
    let text: string;
    let numPages: number;
    try {
      const result = await withTimeout(
        extractText(uint8Array, { mergePages: true }),
        PDF_EXTRACT_TIMEOUT,
        `PDF text extraction timed out after ${PDF_EXTRACT_TIMEOUT / 1000} seconds`
      );
      text = result.text as string;
      numPages = result.totalPages;
      log('Step 5 complete', {
        textLength: text?.length || 0,
        numPages,
        textPreview: text?.substring(0, 200) || 'empty'
      });
    } catch (pdfError: any) {
      log('ERROR: PDF extraction failed', {
        message: pdfError?.message,
        stack: pdfError?.stack?.substring(0, 500)
      });

      const errorMsg = pdfError?.message?.toLowerCase() || '';
      let userMessage = 'Failed to parse PDF.';
      let suggestVision = false;

      if (errorMsg.includes('timeout') || errorMsg.includes('timed out')) {
        userMessage = 'PDF text extraction timed out. This PDF may be too complex for text extraction.';
        suggestVision = true;
      } else if (errorMsg.includes('password') || errorMsg.includes('encrypted')) {
        userMessage = 'This PDF is password-protected. Please use an unprotected PDF.';
      } else if (errorMsg.includes('corrupt') || errorMsg.includes('invalid')) {
        userMessage = 'This PDF appears to be corrupted or in an unsupported format.';
      } else {
        userMessage = 'Failed to parse PDF. The file may be corrupted or in an unsupported format.';
        suggestVision = true;
      }

      return NextResponse.json(
        {
          error: userMessage,
          details: pdfError?.message || 'Unknown parsing error',
          step: 'pdf-extraction',
          suggestVision
        },
        { status: suggestVision ? 422 : 500 }
      );
    }

    // Check if we got any text - detect scanned PDFs
    const textLength = text?.trim().length || 0;
    const charsPerPage = numPages > 0 ? textLength / numPages : 0;
    log('Step 6: Analyzing extracted text', { textLength, charsPerPage, numPages });

    // Heuristic: digital PDFs typically have 500+ chars per page
    // Scanned PDFs have very little or garbled text
    const isLikelyScanned = textLength < 50 || charsPerPage < 100;

    if (isLikelyScanned) {
      log('WARN: PDF appears to be scanned', { textLength, charsPerPage });
      return NextResponse.json(
        {
          error: 'This PDF appears to be scanned or image-based.',
          details: 'Very little text could be extracted. Try using Vision AI mode for better results.',
          suggestVision: true,
          extractedChars: textLength,
          pages: numPages,
          step: 'scanned-detection'
        },
        { status: 422 } // Unprocessable - suggest different method
      );
    }

    // Check if we have OpenAI API key for LLM parsing
    log('Step 7: Checking OpenAI API key');
    if (!process.env.OPENAI_API_KEY) {
      log('ERROR: OpenAI API key not configured');
      return NextResponse.json(
        { error: 'OpenAI API key not configured. Please add OPENAI_API_KEY to environment variables.', step: 'api-key-check' },
        { status: 500 }
      );
    }
    log('Step 7 complete: API key present');

    // Use LLM to extract questions
    log('Step 8: Calling OpenAI API');

    if (text.length > MAX_LLM_TEXT_CHARS) {
      log('ERROR: PDF text exceeds safe single-request limit', { textLength: text.length });
      return NextResponse.json(
        {
          error: 'This PDF contains too much text to parse safely in one pass.',
          details: 'The document was not truncated. Split it into smaller PDFs and try again.',
          step: 'text-size-check',
          code: 'PDF_TEXT_TOO_LONG',
        },
        { status: 422 }
      );
    }
    log('Step 8a: Text prepared', { textLength: text.length });

    const prompt = `You MUST extract EVERY SINGLE question from this Science Olympiad test. Do not skip any questions. Do not summarize. Extract ALL of them, even if there are many.

IMPORTANT RULES:
1. Extract EVERY numbered item (1, 2, 3, etc.)
2. Extract EVERY lettered sub-question (a, b, c, 1a, 1b, 2a, etc.) as SEPARATE questions
3. Extract EVERY question that asks something, even if it's part of a larger question
4. If a question has parts like "a) ... b) ... c) ...", each part is a SEPARATE question
5. Include ALL fill-in-the-blank, matching, true/false, calculation, and short answer questions

For each question found:
- type: "multiple-choice" if it has options A/B/C/D, otherwise "short-answer"
- question: the COMPLETE question text (include any context needed to understand it)
- options: array of options for multiple choice, null for short-answer
- correctAnswer: the answer if shown, empty string if not
- points: point value if shown, default 1
- category: topic/category if identifiable

Return JSON: {
  "questions":[...],
  "totalFound": <number>,
  "metadata": {
    "title": "detected test title or null",
    "topic": "Science Olympiad event name (e.g., Biology, Chemistry, Astronomy)",
    "year": <year if found, or null>,
    "difficulty": "Invitational|Regional|State|National based on content"
  }
}

CRITICAL: Science Olympiad tests typically have 30-100 questions/sub-questions. If you're finding fewer than 25, you're likely missing sub-questions. Go back and check for lettered sub-parts (a, b, c, etc.).

PDF TEXT:
${text}`;

    const completion = await createChatCompletion({
      model: PARSING_MODEL,
      messages: [
        {
          role: 'system',
          content: 'You are a meticulous document parser that extracts EVERY question from Science Olympiad tests. You NEVER skip questions. You extract ALL questions completely, no matter how many there are. Output valid JSON only.',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
      // Room for reasoning tokens (counted against the completion budget
      // on gpt-5-family models) plus the long JSON extraction
      maxCompletionTokens: 16000,
      reasoningEffort: 'low',
      responseFormatJson: true,
    });

    log('Step 8 complete: OpenAI response received', {
      finishReason: completion.choices[0]?.finish_reason,
      contentLength: completion.choices[0]?.message?.content?.length || 0
    });

    // Usage/cost of the parse call (available for all outcomes below)
    const usage = completion.usage;
    const promptTokens = usage?.prompt_tokens || 0;
    const completionTokens = usage?.completion_tokens || 0;
    const totalTokens = usage?.total_tokens || 0;
    const costUsd = computeCostUsd(usage, { model: PARSING_MODEL });

    // Non-fatal usage logging helper (never blocks the response)
    const logUsage = async (opts: {
      success: boolean;
      errorMessage?: string;
      questionCount?: number;
      topic?: string;
    }) => {
      try {
        await logApiUsage({
          userId,
          endpoint: 'parse-pdf',
          model: PARSING_MODEL,
          promptTokens,
          completionTokens,
          totalTokens,
          costUsd,
          topic: opts.topic,
          questionCount: opts.questionCount,
          success: opts.success,
          errorMessage: opts.errorMessage,
        });
      } catch (logError) {
        console.error('Failed to log API usage:', logError);
      }
    };

    if (completion.choices[0]?.finish_reason === 'length') {
      log('ERROR: AI response exceeded output token limit');
      await logUsage({ success: false, errorMessage: 'AI output truncated (finish_reason=length)' });
      return NextResponse.json(
        {
          error: 'The extracted test was too long for the AI response limit.',
          details: 'No partial result was returned. Split the PDF into smaller sections and try again.',
          step: 'ai-response',
          code: 'AI_OUTPUT_TRUNCATED',
        },
        { status: 422 }
      );
    }

    const content = completion.choices[0]?.message?.content;
    if (!content) {
      log('ERROR: Empty AI response');
      await logUsage({ success: false, errorMessage: 'Empty response from AI' });
      return NextResponse.json(
        { error: 'Failed to parse questions - empty response from AI', step: 'ai-response' },
        { status: 500 }
      );
    }

    // Parse the JSON response
    log('Step 9: Parsing AI response');
    let questions;
    let extractedMetadata: any = {};
    try {
      const parsed = JSON.parse(content);

      // Handle both array and object with questions key
      const questionArray = Array.isArray(parsed) ? parsed : (parsed.questions || []);
      extractedMetadata = parsed.metadata || {};
      log('Step 9a: Questions array extracted', { questionCount: questionArray.length, metadata: extractedMetadata });

      if (!Array.isArray(questionArray) || questionArray.length === 0) {
        log('WARN: No questions found in AI response');
        await logUsage({ success: false, errorMessage: 'No questions found in AI response', questionCount: 0, topic: extractedMetadata.topic });
        return NextResponse.json(
          {
            error: 'No questions could be extracted from the PDF.',
            details: 'The AI could not identify any questions in the document.',
            rawText: text,
            step: 'question-extraction'
          },
          { status: 400 }
        );
      }

      // Add IDs to questions
      questions = normalizeParsedQuestions(questionArray, extractedMetadata.topic || 'General');
      log('Step 9 complete', { questionsProcessed: questions.length });
    } catch (parseError: any) {
      log('ERROR: JSON parse failed', {
        error: parseError?.message,
        contentPreview: content?.substring(0, 500)
      });
      await logUsage({ success: false, errorMessage: `JSON parse failed: ${parseError?.message || 'unknown'}`, topic: extractedMetadata?.topic });
      return NextResponse.json(
        {
          error: 'Failed to parse AI response. Please try again.',
          details: parseError?.message || 'JSON parse failed',
          rawText: text,
          step: 'json-parse'
        },
        { status: 500 }
      );
    }

    const totalTime = Date.now() - startTime;
    log('SUCCESS', {
      questionsExtracted: questions.length,
      totalTimeMs: totalTime,
      pages: numPages
    });

    await logUsage({
      success: true,
      questionCount: questions.length,
      topic: extractedMetadata.topic,
    });

    return NextResponse.json({
      success: true,
      questions,
      rawText: text,
      pages: numPages,
      metadata: {
        fileName: file.name,
        fileSize: file.size,
        parsedAt: new Date().toISOString(),
        parsedWithAI: true,
        processingTimeMs: totalTime,
      },
      testInfo: {
        title: extractedMetadata.title || null,
        topic: extractedMetadata.topic || null,
        year: extractedMetadata.year || null,
        difficulty: extractedMetadata.difficulty || 'Regional',
      }
    });
  } catch (error: any) {
    const totalTime = Date.now() - startTime;
    log('FATAL ERROR', {
      message: error?.message,
      name: error?.name,
      code: error?.code,
      status: error?.status,
      stack: error?.stack?.substring(0, 1000),
      totalTimeMs: totalTime
    });

    // The LLM call either failed or threw before usage was available
    try {
      await logApiUsage({
        endpoint: 'parse-pdf',
        model: PARSING_MODEL,
        success: false,
        errorMessage: `${error?.code || error?.name || 'error'}: ${error?.message || 'unknown'}`.substring(0, 500),
      });
    } catch (logError) {
      console.error('Failed to log API usage:', logError);
    }

    // Handle OpenAI specific errors
    if (error?.status === 401 || error?.code === 'invalid_api_key') {
      return NextResponse.json(
        { error: 'Invalid OpenAI API key. Please check your API key configuration.', step: 'openai-auth' },
        { status: 401 }
      );
    }

    if (error?.status === 429) {
      return NextResponse.json(
        { error: 'Rate limit exceeded. Please try again in a moment.', step: 'openai-rate-limit' },
        { status: 429 }
      );
    }

    if (error?.code === 'insufficient_quota' || error?.status === 402) {
      return NextResponse.json(
        { error: 'OpenAI API quota exceeded. Please check your billing.', step: 'openai-quota' },
        { status: 402 }
      );
    }

    return NextResponse.json(
      {
        error: 'An unexpected error occurred while processing the PDF.',
        details: error?.message || (error instanceof Error ? error.message : 'Unknown error'),
        step: 'unknown',
        errorType: error?.name || 'Unknown'
      },
      { status: 500 }
    );
  }
}
