/**
 * Tests for app/api/save-test/route.ts
 */
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/save-test/route';

const mockSession: { user: { id: string; email: string } } | null = null;

// Mock the auth module (signed in as user-1 unless a test says otherwise)
jest.mock('@/auth', () => ({
  auth: jest.fn(() => Promise.resolve(mockSession)),
}));

// Mock the database module
jest.mock('@/lib/database', () => {
  class TestWriteForbiddenError extends Error {}
  return {
    saveTest: jest.fn(),
    TestWriteForbiddenError,
    getScrapedTestById: jest.fn(),
    applyTestArchiveMetadata: jest.fn(),
  };
});

import {
  saveTest,
  TestWriteForbiddenError,
  getScrapedTestById,
  applyTestArchiveMetadata,
} from '@/lib/database';
import { auth } from '@/auth';

const mockSaveTest = saveTest as jest.MockedFunction<typeof saveTest>;
const mockAuth = auth as jest.MockedFunction<typeof auth>;
const mockGetScrapedTestById = getScrapedTestById as jest.MockedFunction<typeof getScrapedTestById>;
const mockApplyTestArchiveMetadata = applyTestArchiveMetadata as jest.MockedFunction<
  typeof applyTestArchiveMetadata
>;

const signedIn = { user: { id: 'user-1', email: 'user-1@example.com' } };

function createMockRequest(body: object): NextRequest {
  return new NextRequest('http://localhost:3000/api/save-test', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: {
      'Content-Type': 'application/json',
    },
  });
}

describe('POST /api/save-test', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.mockResolvedValue(signedIn as never);
    mockSaveTest.mockResolvedValue(undefined);
  });

  const validTest = {
    id: 'test-1',
    title: 'Anatomy Test',
    year: 2023,
    topic: 'Anatomy and Physiology',
    difficulty: 'Invitational',
    totalTime: 3600,
    totalPoints: 100,
    description: 'Test description',
    questions: [
      {
        id: 'q-1',
        question: 'What is the heart?',
        type: 'short-answer',
        correctAnswer: 'An organ',
        points: 10,
        category: 'General',
      },
    ],
  };

  describe('successful save', () => {
    test('saves valid test', async () => {
      mockSaveTest.mockResolvedValue(undefined);

      const request = createMockRequest({ test: validTest });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.testId).toBe('test-1');
      // The API maps competition levels to database-compatible difficulty values
      // 'Invitational' -> 'Easy', 'Regional'/'State' -> 'Medium', 'National' -> 'Hard'
      expect(mockSaveTest).toHaveBeenCalledWith({
        ...validTest,
        difficulty: 'Easy', // Mapped from 'Invitational'
      }, undefined, undefined, 'user-1', false, { isAdmin: false });
    });

    test('rejects anonymous saves with 401 so tests always have an owner', async () => {
      mockAuth.mockResolvedValue(null as never);

      const response = await POST(createMockRequest({ test: validTest }));

      expect(response.status).toBe(401);
      expect(mockSaveTest).not.toHaveBeenCalled();
    });
  });

  describe('ownership protection', () => {
    test('returns 403 when overwriting a test owned by someone else', async () => {
      // Ownership is enforced inside saveTest's transaction (atomically with
      // the write), so the route only has to surface its rejection.
      mockSaveTest.mockRejectedValue(
        new TestWriteForbiddenError('You do not have permission to modify this test')
      );

      const request = createMockRequest({ test: validTest });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toBe('You do not have permission to modify this test');
    });

    test('tells the database when the caller is an admin', async () => {
      process.env.ADMIN_EMAIL = 'admin@example.com';
      mockAuth.mockResolvedValue({
        user: { id: 'admin-1', email: 'admin@example.com' },
      } as never);

      const response = await POST(createMockRequest({ test: validTest }));

      expect(response.status).toBe(200);
      expect(mockSaveTest).toHaveBeenCalledWith(
        expect.anything(), undefined, undefined, 'admin-1', false, { isAdmin: true }
      );
      delete process.env.ADMIN_EMAIL;
    });
  });

  describe('validation errors', () => {
    test('returns 400 when test is missing', async () => {
      const request = createMockRequest({});
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe('No test data provided');
    });

    test('returns 400 when test.id is missing', async () => {
      const invalidTest = { ...validTest, id: undefined };
      const request = createMockRequest({ test: invalidTest });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe('Invalid test data structure');
    });

    test('returns 400 when test.title is missing', async () => {
      const invalidTest = { ...validTest, title: undefined };
      const request = createMockRequest({ test: invalidTest });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe('Invalid test data structure');
    });

    test('returns 400 when test.questions is missing', async () => {
      const invalidTest = { ...validTest, questions: undefined };
      const request = createMockRequest({ test: invalidTest });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe('Invalid test data structure');
    });

    test('returns 400 when test.questions is not an array', async () => {
      const invalidTest = { ...validTest, questions: 'not an array' };
      const request = createMockRequest({ test: invalidTest });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe('Invalid test data structure');
    });

    test('returns 400 when test.questions is empty', async () => {
      const request = createMockRequest({ test: { ...validTest, questions: [] } });
      const response = await POST(request);

      expect(response.status).toBe(400);
    });
  });

  describe('error handling', () => {
    test('returns 500 on database error', async () => {
      mockSaveTest.mockRejectedValue(new Error('Database error'));

      const request = createMockRequest({ test: validTest });
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe('Failed to save test to database');
    });

    test('returns 500 on malformed JSON', async () => {
      const request = new NextRequest('http://localhost:3000/api/save-test', {
        method: 'POST',
        body: 'not valid json',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe('An unexpected error occurred');
    });
  });

  describe('Test Archive hand-off (scrapedTestId)', () => {
    const archiveEntry = {
      id: 42,
      topic: 'Astronomy',
      year: 2019,
      tournament: 'MIT Invitational',
      division: 'C',
      testType: 'test' as const,
      url: 'https://example.com/x.pdf',
      title: 'Test',
    };

    test('tags the saved test with the archived file tournament, division, and season', async () => {
      mockGetScrapedTestById.mockResolvedValue(archiveEntry as never);

      const response = await POST(createMockRequest({ test: validTest, scrapedTestId: 42 }));

      expect(response.status).toBe(200);
      expect(mockSaveTest).toHaveBeenCalledTimes(1);
      expect(mockGetScrapedTestById).toHaveBeenCalledWith(42);
      expect(mockApplyTestArchiveMetadata).toHaveBeenCalledWith('test-1', {
        tournament: 'MIT Invitational',
        division: 'C',
        year: 2019,
      });
    });

    test('ignores missing or malformed ids', async () => {
      await POST(createMockRequest({ test: validTest }));
      await POST(createMockRequest({ test: validTest, scrapedTestId: 'abc' }));
      await POST(createMockRequest({ test: validTest, scrapedTestId: -1 }));

      expect(mockGetScrapedTestById).not.toHaveBeenCalled();
      expect(mockApplyTestArchiveMetadata).not.toHaveBeenCalled();
      expect(mockSaveTest).toHaveBeenCalledTimes(3);
    });

    test('an unknown id still saves the test, just without provenance', async () => {
      mockGetScrapedTestById.mockResolvedValue(null);

      const response = await POST(createMockRequest({ test: validTest, scrapedTestId: 999 }));

      expect(response.status).toBe(200);
      expect(mockSaveTest).toHaveBeenCalledTimes(1);
      expect(mockApplyTestArchiveMetadata).not.toHaveBeenCalled();
    });

    test('a stamping failure never fails the save', async () => {
      mockGetScrapedTestById.mockResolvedValue(archiveEntry as never);
      mockApplyTestArchiveMetadata.mockRejectedValue(new Error('boom'));

      const response = await POST(createMockRequest({ test: validTest, scrapedTestId: 42 }));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.testId).toBe('test-1');
    });
  });
});
