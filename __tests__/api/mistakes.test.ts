/**
 * GET /api/mistakes — builds a review test from the questions a user got
 * wrong, without storing anything.
 */
import { NextRequest } from 'next/server';
import { clearRateLimits } from '@/lib/rate-limit';

jest.mock('@/auth', () => ({ auth: jest.fn() }));

jest.mock('@/lib/database', () => ({
  getUserTestResults: jest.fn(),
  getQuestionsByTestIds: jest.fn(),
  getTestTopicsByIds: jest.fn(),
  getQuestionsWithTopicByIds: jest.fn(),
}));

import { GET } from '@/app/api/mistakes/route';
import { auth } from '@/auth';
import {
  getQuestionsByTestIds,
  getQuestionsWithTopicByIds,
  getTestTopicsByIds,
  getUserTestResults,
} from '@/lib/database';

const mockAuth = auth as unknown as jest.MockedFunction<() => Promise<any>>;
const mockResults = getUserTestResults as jest.MockedFunction<typeof getUserTestResults>;
const mockQuestions = getQuestionsByTestIds as jest.MockedFunction<typeof getQuestionsByTestIds>;
const mockTopics = getTestTopicsByIds as jest.MockedFunction<typeof getTestTopicsByIds>;
const mockQuestionsById = getQuestionsWithTopicByIds as jest.MockedFunction<typeof getQuestionsWithTopicByIds>;

const question = (id: string, correctAnswer: string) => ({
  id, type: 'short-answer' as const, question: `Question ${id}?`,
  correctAnswer, points: 1, category: 'Astronomy',
});

const signedIn = { user: { id: 'user-1' } };

describe('GET /api/mistakes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearRateLimits();
    mockAuth.mockResolvedValue(signedIn as never);
    mockQuestions.mockResolvedValue(new Map([
      ['test-1', [question('q1', 'Mars'), question('q2', 'Venus'), question('q3', 'Pluto')]],
    ]));
    mockTopics.mockResolvedValue(new Map([['test-1', { topic: 'Astronomy', title: 'Astronomy Test' }]]));
    mockQuestionsById.mockResolvedValue(new Map());
  });

  test('requires a signed-in user', async () => {
    mockAuth.mockResolvedValue(null as never);

    const response = await GET(new NextRequest('http://localhost/api/mistakes'));

    expect(response.status).toBe(401);
    expect((await response.json()).signInRequired).toBe(true);
  });

  test('builds a test from the wrong, blank and unreached questions', async () => {
    mockResults.mockResolvedValue([{
      id: 'result-1', testId: 'test-1', score: 1, totalPoints: 3, percentage: 33,
      correctAnswers: 1, totalQuestions: 3, timeSpent: 60,
      answers: [{ questionId: 'q1', answer: 'Mars' }, { questionId: 'q2', answer: ' ' }],
    }] as never);

    const response = await GET(new NextRequest('http://localhost/api/mistakes'));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toMatchObject({ available: true, reviewedAttempts: 1, mistakes: 2 });
    expect(data.test.questions.map((q: { id: string }) => q.id)).toEqual(['q2', 'q3']);
    expect(data.test.title).toBe('Mistake review: All topics');
    expect(mockQuestions).toHaveBeenCalledWith(['test-1']);
  });

  test('a question missed in a quick practice is found by its id and reviewed too', async () => {
    // A quick practice is never stored as a test: only the saved answers name its questions
    mockResults.mockResolvedValue([{
      id: 'result-quick', testId: 'quick-abc-1', score: 1, totalPoints: 2, percentage: 50,
      correctAnswers: 1, totalQuestions: 2, timeSpent: 120,
      answers: [{ questionId: 'k1', answer: 'Mars' }, { questionId: 'k2', answer: 'Pluto' }],
    }] as never);
    mockQuestionsById.mockResolvedValue(new Map([
      ['k1', { question: question('k1', 'Mars'), topic: 'Astronomy' }],
      ['k2', { question: question('k2', 'Venus'), topic: 'Astronomy' }],
    ]));

    const response = await GET(new NextRequest('http://localhost/api/mistakes'));
    const data = await response.json();

    expect(mockQuestionsById).toHaveBeenCalledWith(['k1', 'k2']);
    expect(data).toMatchObject({ available: true, reviewedAttempts: 1, mistakes: 1 });
    expect(data.test.questions.map((q: { id: string }) => q.id)).toEqual(['k2']);
  });

  test('a question left blank in a quick practice, or never reached, is reviewed too', async () => {
    mockResults.mockResolvedValue([{
      id: 'result-quick', testId: 'quick-abc-1', score: 1, totalPoints: 3, percentage: 33,
      correctAnswers: 1, totalQuestions: 3, timeSpent: 300,
      answers: [{ questionId: 'k1', answer: 'Mars' }, { questionId: 'k2', answer: '' }, { questionId: 'k3', answer: '  ' }],
    }] as never);
    mockQuestionsById.mockResolvedValue(new Map([
      ['k1', { question: question('k1', 'Mars'), topic: 'Astronomy' }],
      ['k2', { question: question('k2', 'Venus'), topic: 'Astronomy' }],
      ['k3', { question: question('k3', 'Sun'), topic: 'Astronomy' }],
    ]));

    const data = await (await GET(new NextRequest('http://localhost/api/mistakes'))).json();

    expect(data.test.questions.map((q: { id: string }) => q.id)).toEqual(['k2', 'k3']);
  });

  test('reads at most a thousand quick-practice questions, however many ids the attempts carry', async () => {
    const ids = Array.from({ length: 1500 }, (_, index) => `k${index}`);
    mockResults.mockResolvedValue([{
      id: 'result-quick', testId: 'quick-abc-1', score: 0, totalPoints: 1, percentage: 0,
      correctAnswers: 0, totalQuestions: 1, timeSpent: 10,
      answers: ids.map((questionId) => ({ questionId, answer: 'x' })),
    }] as never);
    mockQuestionsById.mockResolvedValue(new Map());

    const data = await (await GET(new NextRequest('http://localhost/api/mistakes'))).json();

    const lookedUp = mockQuestionsById.mock.calls[0][0];
    expect(lookedUp).toHaveLength(1000);
    expect(lookedUp[0]).toBe('k0');
    expect(data.available).toBe(false);
  });

  test('a mistake review of its own adds nothing, so its questions are not looked up', async () => {
    mockResults.mockResolvedValue([{
      id: 'result-review', testId: 'mistakes-abc-1', score: 0, totalPoints: 1, percentage: 0,
      correctAnswers: 0, totalQuestions: 1, timeSpent: 30,
      answers: [{ questionId: 'q1', answer: 'Pluto' }],
    }] as never);

    const data = await (await GET(new NextRequest('http://localhost/api/mistakes'))).json();

    expect(mockQuestionsById).toHaveBeenCalledWith([]);
    expect(data.available).toBe(false);
  });

  test('says so when every recorded answer was right', async () => {
    mockResults.mockResolvedValue([{
      id: 'result-1', testId: 'test-1', score: 3, totalPoints: 3, percentage: 100,
      correctAnswers: 3, totalQuestions: 3, timeSpent: 60,
      answers: [{ questionId: 'q1', answer: 'Mars' }, { questionId: 'q2', answer: 'Venus' }, { questionId: 'q3', answer: 'Pluto' }],
    }] as never);

    const data = await (await GET(new NextRequest('http://localhost/api/mistakes'))).json();

    expect(data).toMatchObject({ available: false, test: null, reviewedAttempts: 1, mistakes: 0 });
  });

  test('attempts saved before answers were recorded are reported as nothing to review', async () => {
    mockResults.mockResolvedValue([{
      id: 'old', testId: 'test-1', score: 1, totalPoints: 3, percentage: 33,
      correctAnswers: 1, totalQuestions: 3, timeSpent: 60,
    }] as never);

    const data = await (await GET(new NextRequest('http://localhost/api/mistakes'))).json();

    expect(data).toEqual({ available: false, test: null, reviewedAttempts: 0, mistakes: 0 });
    // No point loading questions for an attempt that cannot be reviewed
    expect(mockQuestions).not.toHaveBeenCalled();
  });

  test('resultId limits the review to that one attempt', async () => {
    mockResults.mockResolvedValue([
      {
        id: 'newest', testId: 'test-1', score: 0, totalPoints: 3, percentage: 0,
        correctAnswers: 0, totalQuestions: 3, timeSpent: 60,
        answers: [{ questionId: 'q1', answer: 'x' }],
      },
      {
        id: 'older', testId: 'test-1', score: 0, totalPoints: 3, percentage: 0,
        correctAnswers: 0, totalQuestions: 3, timeSpent: 60,
        answers: [{ questionId: 'q1', answer: 'wrong' }, { questionId: 'q2', answer: 'wrong' }],
      },
    ] as never);

    const response = await GET(new NextRequest('http://localhost/api/mistakes?resultId=older'));
    const data = await response.json();

    expect(data.reviewedAttempts).toBe(1);
    expect(data.test.questions.map((q: { id: string }) => q.id)).toEqual(['q1', 'q2', 'q3']);
  });

  test('a topic filter is passed through to the selection', async () => {
    mockResults.mockResolvedValue([{
      id: 'result-1', testId: 'test-1', score: 0, totalPoints: 3, percentage: 0,
      correctAnswers: 0, totalQuestions: 3, timeSpent: 60,
      answers: [{ questionId: 'q1', answer: 'x' }],
    }] as never);

    const response = await GET(new NextRequest('http://localhost/api/mistakes?topic=Astronomy'));
    const data = await response.json();

    expect(data.test.title).toBe('Mistake review: Astronomy');
    expect(data.test.topic).toBe('Astronomy');

    const other = await (await GET(new NextRequest('http://localhost/api/mistakes?topic=Meteorology'))).json();
    expect(other.available).toBe(false);
  });
});
