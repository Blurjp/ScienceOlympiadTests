/**
 * Tests for app/api/history/route.ts
 */
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/history/route';

// Mock the auth module
jest.mock('@/auth', () => ({
  auth: jest.fn(),
}));

// Mock the database module
jest.mock('@/lib/database', () => ({
  getUserTestResults: jest.fn(),
  getTestSummaries: jest.fn(),
}));

import { auth } from '@/auth';
import { getUserTestResults, getTestSummaries } from '@/lib/database';

const mockAuth = auth as unknown as jest.MockedFunction<() => Promise<any>>;
const mockGetUserTestResults = getUserTestResults as jest.MockedFunction<typeof getUserTestResults>;
const mockGetTestSummaries = getTestSummaries as jest.MockedFunction<typeof getTestSummaries>;

describe('GET /api/history', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const sampleResults = [
    {
      id: 'result-1',
      testId: 'test-1',
      score: 85,
      totalPoints: 100,
      percentage: 85,
      correctAnswers: 17,
      totalQuestions: 20,
      timeSpent: 1800,
      completedAt: '2023-01-01T00:00:00Z',
    },
  ];

  describe('authenticated user', () => {
    test('returns test history with test details', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as any);
      mockGetUserTestResults.mockResolvedValue(sampleResults as any);
      mockGetTestSummaries.mockResolvedValue(
        new Map([['test-1', { title: 'Anatomy Test', topic: 'Anatomy and Physiology' }]])
      );

      const request = new NextRequest('http://localhost:3000/api/history');
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.results).toHaveLength(1);
      expect(data.results[0].testTitle).toBe('Anatomy Test');
      expect(data.results[0].testTopic).toBe('Anatomy and Physiology');
    });

    test('handles missing test gracefully', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as any);
      mockGetUserTestResults.mockResolvedValue(sampleResults as any);
      mockGetTestSummaries.mockResolvedValue(new Map());

      const request = new NextRequest('http://localhost:3000/api/history');
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.results[0].testTitle).toBe('Unknown Test');
      expect(data.results[0].testTopic).toBe('Unknown');
      expect(data.results[0].quickPractice).toBe(false);
    });

    test('files a quick practice under the event named in its title', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as any);
      mockGetUserTestResults.mockResolvedValue([
        {
          ...sampleResults[0],
          id: 'result-quick',
          testId: 'quick-abc-1',
          testTitle: 'Quick practice: Anatomy and Physiology (Division B)',
          answers: [{ questionId: 'q-1', answer: 'Skin' }],
        },
      ] as any);
      // A quick practice is never stored as a test
      mockGetTestSummaries.mockResolvedValue(new Map());

      const data = await (await GET(new NextRequest('http://localhost:3000/api/history'))).json();

      expect(data.results[0]).toMatchObject({
        testTitle: 'Quick practice: Anatomy and Physiology (Division B)',
        testTopic: 'Anatomy and Physiology',
        // Nothing is stored to export from here
        quickPractice: true,
        hasAnswers: true,
      });
    });

    test('names a shared or deleted test by the title saved with the attempt', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as any);
      mockGetUserTestResults.mockResolvedValue([
        {
          ...sampleResults[0],
          testTitle: 'Mistake review: Astronomy',
          answers: [{ questionId: 'q-1', answer: 'wrong' }],
        },
      ] as any);
      // The test itself is not visible to the summaries lookup
      mockGetTestSummaries.mockResolvedValue(new Map());

      const response = await GET(new NextRequest('http://localhost:3000/api/history'));
      const data = await response.json();

      expect(data.results[0]).toMatchObject({
        testTitle: 'Mistake review: Astronomy',
        hasAnswers: true,
      });
    });

    test('the live title is preferred over the saved one', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as any);
      mockGetUserTestResults.mockResolvedValue([
        { ...sampleResults[0], testTitle: 'Old name' },
      ] as any);
      mockGetTestSummaries.mockResolvedValue(new Map([['test-1', { title: 'Renamed', topic: 'Astronomy' }]]));

      const response = await GET(new NextRequest('http://localhost:3000/api/history'));
      const data = await response.json();

      expect(data.results[0].testTitle).toBe('Renamed');
      // Recorded before per-question answers existed: no mistake review
      expect(data.results[0].hasAnswers).toBe(false);
    });

    test('returns empty array when no results', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as any);
      mockGetUserTestResults.mockResolvedValue([]);

      const request = new NextRequest('http://localhost:3000/api/history');
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.results).toEqual([]);
    });

    test('returns the practice streak over the stored timestamps', async () => {
      // Today and yesterday, written the way SQLite stores them (UTC, no zone)
      const utcDay = (offset: number) =>
        new Date(Date.now() - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as any);
      mockGetUserTestResults.mockResolvedValue([
        { ...sampleResults[0], id: 'r-today', completedAt: `${utcDay(0)} 09:00:00` },
        { ...sampleResults[0], id: 'r-yesterday', completedAt: `${utcDay(1)} 18:00:00` },
      ] as any);
      mockGetTestSummaries.mockResolvedValue(new Map());

      const data = await (await GET(new NextRequest('http://localhost:3000/api/history'))).json();

      expect(data.streak).toEqual({ current: 2, longest: 2, activeDays: 2 });
    });

    test('does not turn an undated attempt into a day of practice', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as any);
      mockGetUserTestResults.mockResolvedValue([
        { ...sampleResults[0], completedAt: null },
      ] as any);
      mockGetTestSummaries.mockResolvedValue(new Map());

      const data = await (await GET(new NextRequest('http://localhost:3000/api/history'))).json();

      // The list shows the attempt with a display date; the streak does not count it
      expect(data.results[0].completedAt).toBeTruthy();
      expect(data.streak).toEqual({ current: 0, longest: 0, activeDays: 0 });
    });
  });

  describe('unauthenticated user', () => {
    test('returns 401 when not logged in', async () => {
      mockAuth.mockResolvedValue(null);

      const request = new NextRequest('http://localhost:3000/api/history');
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe('Unauthorized');
    });

    test('returns 401 when user has no ID', async () => {
      mockAuth.mockResolvedValue({ user: {} } as any);

      const request = new NextRequest('http://localhost:3000/api/history');
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe('Unauthorized');
    });
  });

  describe('error handling', () => {
    test('returns 500 on database error', async () => {
      mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as any);
      mockGetUserTestResults.mockRejectedValue(new Error('Database error'));

      const request = new NextRequest('http://localhost:3000/api/history');
      const response = await GET(request);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe('Failed to fetch history');
    });
  });
});
