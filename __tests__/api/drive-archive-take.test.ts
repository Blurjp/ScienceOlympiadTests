/**
 * Tests for app/api/drive-archive/take and /page
 */
import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/api/drive-archive/take/route';
import { GET as getPage } from '@/app/api/drive-archive/page/route';
import { auth } from '@/auth';
import * as db from '@/lib/database';
import { DriveFileError, getDrivePdf } from '@/lib/drive-file';
import { convertExam, ExamRefusedError } from '@/lib/exam-converter';
import { openPdf } from '@/lib/pdf-pages';
import { clearRateLimits } from '@/lib/rate-limit';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/database', () => ({
  applyTestArchiveMetadata: jest.fn().mockResolvedValue(undefined),
  getCachedPdfParse: jest.fn(),
  getSubscriptionStatus: jest.fn(),
  getUserMonthlyArchiveTests: jest.fn(),
  getUserTestIdBySource: jest.fn(),
  logApiUsage: jest.fn().mockResolvedValue(undefined),
  savePdfParseCache: jest.fn().mockResolvedValue(undefined),
  saveTest: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/lib/drive-file', () => ({
  ...jest.requireActual('@/lib/drive-file'),
  getDrivePdf: jest.fn(),
}));
jest.mock('@/lib/pdf-pages', () => ({ openPdf: jest.fn() }));
jest.mock('@/lib/exam-converter', () => ({
  ...jest.requireActual('@/lib/exam-converter'),
  convertExam: jest.fn(),
}));

const FILE = '1bQgZqxv6nmJzh4lYv9IHM5dSlleDBzA1';
const mocked = db as jest.Mocked<typeof db>;
const mockAuth = auth as unknown as jest.Mock;
const mockConvert = convertExam as jest.Mock;
const mockPdf = getDrivePdf as jest.Mock;
const close = jest.fn().mockResolvedValue(undefined);
const questions = [
  { id: 'q1', type: 'short-answer', question: 'Q1', correctAnswer: 'x', points: 2, category: 'c', source: { file: FILE, page: 1, pages: 9 } },
  { id: 'q2', type: 'short-answer', question: 'Q2', correctAnswer: '', points: 1, category: 'c' },
];
const take = (file: unknown = FILE) =>
  POST(new NextRequest('http://localhost/api/drive-archive/take', { method: 'POST', body: JSON.stringify({ file }) }));

beforeEach(() => {
  jest.clearAllMocks();
  clearRateLimits();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockAuth.mockResolvedValue({ user: { id: 'u1' } });
  mocked.getCachedPdfParse.mockResolvedValue(null);
  mocked.getSubscriptionStatus.mockResolvedValue('free');
  mocked.getUserMonthlyArchiveTests.mockResolvedValue(0);
  mocked.getUserTestIdBySource.mockResolvedValue(null);
  mockPdf.mockResolvedValue(new Uint8Array());
  (openPdf as jest.Mock).mockResolvedValue({ count: 9, close, render: async () => Buffer.from('jpeg') });
  mockConvert.mockImplementation(async ({ usage }) => {
    usage.costUsd += 0.07;
    return { questions, scored: 1 };
  });
});
afterEach(() => jest.restoreAllMocks());

describe('POST /api/drive-archive/take', () => {
  test('saves a private copy with the tournament, event and pages', async () => {
    const res = await take();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ questions: 2, scored: 1 });
    const [test, source, , owner, isPublic] = mocked.saveTest.mock.calls[0];
    expect(test).toMatchObject({ title: 'Meteorology – 2024 BirdSO In-Person Invitational', totalTime: 3000, totalPoints: 3 });
    expect(test.description).toContain('1 of 2 questions are not scored');
    expect(test.questions[0].source).toEqual(questions[0].source);
    expect([source?.includes(FILE), owner, isPublic]).toEqual([true, 'u1', undefined]);
    expect(mocked.applyTestArchiveMetadata).toHaveBeenCalledWith(test.id, { tournament: 'BirdSO In-Person Invitational', division: 'B' });
    expect(mocked.logApiUsage).toHaveBeenCalledWith(expect.objectContaining({ success: true, costUsd: 0.07 }));
    expect(close).toHaveBeenCalledTimes(3);
  });

  test('needs a signed-in student and a listed test', async () => {
    expect((await take('https://example.com/a.pdf')).status).toBe(404);
    expect((await take({ $ne: 1 })).status).toBe(404);
    mockAuth.mockResolvedValue(null);
    expect((await take()).status).toBe(401);
    expect(mockPdf).not.toHaveBeenCalled();
  });

  test('a test the student already has is opened, not converted again', async () => {
    mocked.getUserTestIdBySource.mockResolvedValue('t1');
    mocked.getUserMonthlyArchiveTests.mockResolvedValue(5);
    expect(await (await take()).json()).toEqual({ testId: 't1' });
    expect(mockConvert).not.toHaveBeenCalled();
  });

  test('an earlier conversion is reused under new question ids', async () => {
    await take();
    const [, saved, metadata] = mocked.savePdfParseCache.mock.calls[0];
    mocked.getCachedPdfParse.mockResolvedValue({ questions: saved, metadata, pageCount: 9 });
    mockConvert.mockClear();
    expect((await take()).status).toBe(200);
    expect(mockConvert).not.toHaveBeenCalled();
    expect(mocked.saveTest.mock.calls[1][0].questions[0].id).not.toBe('q1');
  });

  test('two requests at once share one conversion', async () => {
    mockAuth.mockResolvedValueOnce({ user: { id: 'u2' } });
    const both = await Promise.all([take(), take()]);
    expect(both.map((res) => res.status)).toEqual([200, 200]);
    expect(mockConvert).toHaveBeenCalledTimes(1);
    expect(mocked.saveTest).toHaveBeenCalledTimes(2);
    expect(mocked.logApiUsage.mock.calls.map(([entry]) => entry.costUsd).sort()).toEqual([0, 0.07]);
  });

  test('free accounts stop at the monthly limit; Pro does not', async () => {
    mocked.getUserMonthlyArchiveTests.mockResolvedValue(5);
    const res = await take();
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ limitReached: true });
    mocked.getSubscriptionStatus.mockResolvedValue('active');
    expect((await take()).status).toBe(200);
  });

  test('nothing is spent when the allowance cannot be read', async () => {
    mocked.getUserMonthlyArchiveTests.mockRejectedValue(new Error('down'));
    expect((await take()).status).toBe(500);
    expect(mockConvert).not.toHaveBeenCalled();
  });

  test('a refusal is explained, remembered and not counted', async () => {
    mockConvert.mockImplementation(async ({ usage }) => {
      usage.costUsd += 0.05;
      throw new ExamRefusedError('No key');
    });
    const res = await take();
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'No key', final: true });
    expect(mocked.logApiUsage).toHaveBeenCalledWith(expect.objectContaining({ success: false, costUsd: 0.05 }));
    const [, saved, metadata] = mocked.savePdfParseCache.mock.calls[0];
    mocked.getCachedPdfParse.mockResolvedValue({ questions: saved, metadata, pageCount: 0 });
    mockConvert.mockClear();
    expect((await take()).status).toBe(422);
    expect(mockConvert).not.toHaveBeenCalled();
  });

  test('a passing failure can be tried again and is not remembered', async () => {
    mockConvert.mockRejectedValue(new Error('timeout'));
    expect((await take()).status).toBe(502);
    mockPdf.mockRejectedValue(new DriveFileError('Moved'));
    expect((await take()).status).toBe(422);
    expect(mocked.savePdfParseCache).not.toHaveBeenCalled();
    expect(mocked.saveTest).not.toHaveBeenCalled();
  });

  test('a test is still taken when only its image sheet is missing', async () => {
    mockPdf.mockImplementation(async (file) => {
      if (/image/i.test(file.name)) throw new DriveFileError('Moved');
      return new Uint8Array();
    });
    expect((await take()).status).toBe(200);
    expect(mockConvert.mock.calls[0][0].source).toEqual({ file: FILE });
  });
});

describe('GET /api/drive-archive/take', () => {
  const get = (file: string) => GET(new NextRequest(`http://localhost/api/drive-archive/take?file=${file}`));
  test('tells the student what is left', async () => {
    mocked.getUserMonthlyArchiveTests.mockResolvedValue(2);
    expect(await (await get(FILE)).json()).toEqual({ testId: null, isPro: false, used: 2, limit: 5 });
    expect((await get('nope')).status).toBe(404);
    mockAuth.mockResolvedValue(null);
    expect((await get(FILE)).status).toBe(401);
  });
});

describe('GET /api/drive-archive/page', () => {
  const page = (query: string) => getPage(new NextRequest(`http://localhost/api/drive-archive/page?${query}`));
  test('draws a page of a listed file for a signed-in student', async () => {
    const res = await page(`file=${FILE}&page=2`);
    expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([
      200,
      'image/jpeg',
      'private, max-age=86400',
    ]);
    for (const query of [`file=${FILE}&page=10`, `file=${FILE}&page=0`, `file=${FILE}&page=x`, 'file=nope&page=1']) {
      expect((await page(query)).status).toBe(404);
    }
    mockPdf.mockRejectedValue(new Error('down'));
    expect((await page(`file=${FILE}&page=2`)).status).toBe(502);
    mockAuth.mockResolvedValue(null);
    expect((await page(`file=${FILE}&page=2`)).status).toBe(401);
  });
});
