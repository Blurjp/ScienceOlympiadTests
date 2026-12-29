/**
 * Tests for the Test Archive hand-off in app/api/download-pdf/route.ts.
 *
 * Covers the cached-parse path: when an import is launched from an archived
 * file (/import?scraped=<id>), the saved test must carry that file's
 * tournament, division, and season — but only when the archived URL matches
 * the requested one, so an id can never label an unrelated import.
 */
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/download-pdf/route';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('unpdf', () => ({ extractText: jest.fn() }));
jest.mock('@/lib/openai', () => ({
  PARSING_MODEL: 'test-model',
  createChatCompletion: jest.fn(),
  computeCostUsd: jest.fn(() => 0),
}));
jest.mock('@/lib/rate-limit', () => ({
  checkRateLimit: jest.fn(() => ({ allowed: true, resetAt: 0 })),
  getClientIp: jest.fn(() => '127.0.0.1'),
  rateLimitResponse: jest.fn(),
}));
jest.mock('@/lib/question-parser', () => ({
  normalizeParsedQuestions: jest.fn((questions: unknown[]) => questions),
}));
jest.mock('@/lib/database', () => ({
  saveTest: jest.fn(),
  getCachedPdfParse: jest.fn(),
  savePdfParseCache: jest.fn(),
  logApiUsage: jest.fn(),
  applyTestArchiveMetadata: jest.fn(),
  getScrapedTestById: jest.fn(),
}));

import { auth } from '@/auth';
import {
  saveTest,
  getCachedPdfParse,
  applyTestArchiveMetadata,
  getScrapedTestById,
} from '@/lib/database';

const mockAuth = auth as unknown as jest.MockedFunction<() => Promise<any>>;
const mockSaveTest = saveTest as jest.Mock;
const mockGetCachedPdfParse = getCachedPdfParse as jest.Mock;
const mockApplyTestArchiveMetadata = applyTestArchiveMetadata as jest.Mock;
const mockGetScrapedTestById = getScrapedTestById as jest.Mock;

const PDF_URL = 'https://example.com/mit-2019-astronomy.pdf';
const ARCHIVE_ENTRY = {
  id: 42,
  topic: 'Astronomy',
  year: 2019,
  tournament: 'MIT Invitational',
  division: 'C',
  testType: 'test' as const,
  url: PDF_URL,
  title: 'Astronomy Test',
};

// Matches the cache shape written by savePdfParseCache for the current parser
const cachedParse = {
  questions: [
    { question: 'Q1', correctAnswer: 'A', points: 2 },
    { question: 'Q2', correctAnswer: 'B', points: 3 },
  ],
  metadata: { parserVersion: 2, topic: 'General', title: 'Cached Astronomy Test' },
};

function post(body: Record<string, unknown>) {
  return POST(
    new NextRequest('http://localhost:3000/api/download-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
}

describe('POST /api/download-pdf — archive hand-off (cached parse)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } });
    mockGetCachedPdfParse.mockResolvedValue(cachedParse);
    mockSaveTest.mockResolvedValue(undefined);
    mockApplyTestArchiveMetadata.mockResolvedValue(undefined);
    mockGetScrapedTestById.mockResolvedValue(ARCHIVE_ENTRY);
  });

  test('a matching archive id stamps tournament, division, and season onto the test', async () => {
    const response = await post({ url: PDF_URL, scrapedTestId: 42 });
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.fromCache).toBe(true);
    expect(mockGetScrapedTestById).toHaveBeenCalledWith(42);

    const saved = mockSaveTest.mock.calls[0][0];
    // The archive records the event and season canonically
    expect(saved.topic).toBe('Astronomy');
    expect(saved.year).toBe(2019);

    expect(mockApplyTestArchiveMetadata).toHaveBeenCalledWith(saved.id, {
      tournament: 'MIT Invitational',
      division: 'C',
      year: 2019,
    });
    expect(data.source).toEqual({ tournament: 'MIT Invitational', division: 'C', year: 2019, topic: 'Astronomy' });
  });

  test('an archive id whose URL does not match is ignored', async () => {
    const otherUrl = 'https://example.com/someone-elses-test.pdf';
    const response = await post({ url: otherUrl, scrapedTestId: 42 });
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(mockSaveTest).toHaveBeenCalledTimes(1);
    const saved = mockSaveTest.mock.calls[0][0];
    // Falls back to what the parse recorded
    expect(saved.topic).toBe('General');
    expect(mockApplyTestArchiveMetadata).not.toHaveBeenCalled();
    expect(data.source).toBeUndefined();
  });

  test('no archive id means no archive lookup at all', async () => {
    await post({ url: PDF_URL });

    expect(mockGetScrapedTestById).not.toHaveBeenCalled();
    expect(mockApplyTestArchiveMetadata).not.toHaveBeenCalled();
    expect(mockSaveTest).toHaveBeenCalledTimes(1);
  });

  test('malformed archive ids are treated as absent', async () => {
    await post({ url: PDF_URL, scrapedTestId: 'abc' });
    await post({ url: PDF_URL, scrapedTestId: -1 });

    expect(mockGetScrapedTestById).not.toHaveBeenCalled();
  });

  test('an unknown archive id still imports the test, just without provenance', async () => {
    mockGetScrapedTestById.mockResolvedValue(null);

    const response = await post({ url: PDF_URL, scrapedTestId: 999 });
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(mockSaveTest).toHaveBeenCalledTimes(1);
    expect(mockApplyTestArchiveMetadata).not.toHaveBeenCalled();
  });

  test('a failed archive lookup still imports the test, without provenance', async () => {
    mockGetScrapedTestById.mockRejectedValue(new Error('database is offline'));
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});

    const response = await post({ url: PDF_URL, scrapedTestId: 42 });
    const data = await response.json();

    // The parse is already paid for; losing it behind an error would make the
    // user pay again
    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(mockSaveTest).toHaveBeenCalledTimes(1);
    expect(data.source).toBeUndefined();
    expect(mockApplyTestArchiveMetadata).not.toHaveBeenCalled();
    error.mockRestore();
  });

  test('a failed archive stamp is not an error for a test that was saved', async () => {
    mockApplyTestArchiveMetadata.mockRejectedValue(new Error('database is offline'));
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});

    const response = await post({ url: PDF_URL, scrapedTestId: 42 });
    const data = await response.json();

    // A 500 here would show a failure for a saved test, and the retry would
    // save a second copy from the cache
    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(mockSaveTest).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
