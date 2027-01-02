/**
 * POST /api/quick-practice — a short test of random questions from the public library.
 */
import { NextRequest } from 'next/server';
import { clearRateLimits } from '@/lib/rate-limit';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/database', () => ({
  getQuickPracticeCandidates: jest.fn().mockResolvedValue([]),
  getAnsweredQuestionIds: jest.fn().mockResolvedValue(new Set()),
}));

import { POST } from '@/app/api/quick-practice/route';
import { auth } from '@/auth';
import { getAnsweredQuestionIds, getQuickPracticeCandidates } from '@/lib/database';
import type { Question } from '@/lib/types';

const mockAuth = auth as unknown as jest.MockedFunction<() => Promise<any>>;
const mockCandidates = getQuickPracticeCandidates as jest.MockedFunction<typeof getQuickPracticeCandidates>;
const mockAnswered = getAnsweredQuestionIds as jest.MockedFunction<typeof getAnsweredQuestionIds>;

const url = 'http://localhost/api/quick-practice';

function post(body: unknown) {
  return POST(new NextRequest(url, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  }));
}

function question(id: string): Question {
  return { id, type: 'short-answer', question: `Question ${id}?`, correctAnswer: 'A', points: 1, category: 'General' };
}

const candidates = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => question(id));

// A stored choice whose key names neither of its options: the scorer has no
// answer to mark against
const ungradableChoice: Question = {
  id: 'broken', type: 'multiple-choice', question: 'Which organ pumps blood?',
  options: ['Lung', 'Heart'], correctAnswer: 'D', points: 1, category: 'General',
};

describe('POST /api/quick-practice', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearRateLimits();
    mockAuth.mockResolvedValue(null);
    mockCandidates.mockResolvedValue([]);
    mockAnswered.mockResolvedValue(new Set());
  });

  test('treats a body that is not JSON as a bad request', async () => {
    const response = await post('{not json');

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('Invalid request body');
  });

  test('rejects a request that does not name an event', async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ topic: '  ' })).status).toBe(400);
    expect(mockCandidates).not.toHaveBeenCalled();
  });

  test('says so when the event does not run in the chosen division', async () => {
    const response = await post({ topic: 'Astronomy', division: 'B' });
    const data = await response.json();

    expect(response.status).toBe(404);
    expect(data.error).toContain('Division B');
    expect(mockCandidates).not.toHaveBeenCalled();
  });

  test('builds a quick practice for a visitor, without asking for any history', async () => {
    mockCandidates.mockResolvedValue(candidates);

    const response = await post({ topic: 'Astronomy', division: 'C', count: 5 });
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.test.id).toMatch(/^quick-/);
    expect(data.test.title).toBe('Quick practice: Astronomy (Division C)');
    // Exactly as many as asked for
    expect(data.test.questions).toHaveLength(5);
    // A wide draw, so the pick can favour what the student has not seen
    expect(mockCandidates).toHaveBeenCalledWith('Astronomy', 120);
    expect(mockAnswered).not.toHaveBeenCalled();
  });

  test('gives a signed-in student the questions they have not answered first', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } });
    mockCandidates.mockResolvedValue(candidates);
    mockAnswered.mockResolvedValue(new Set(['a', 'b', 'c']));

    const response = await post({ topic: 'Astronomy', count: 5 });

    const data = await response.json();
    const picked: string[] = data.test.questions.map((q: Question) => q.id);
    expect(picked).toHaveLength(5);
    // The three unseen ones lead, in a random order; two of the seen ones fill
    // up, whichever the shuffle picks
    expect(picked.slice(0, 3).sort()).toEqual(['d', 'e', 'f']);
    expect(picked.slice(3)).toHaveLength(2);
    expect(picked.slice(3).every((id) => ['a', 'b', 'c'].includes(id))).toBe(true);
    expect(mockAnswered).toHaveBeenCalledWith('user-1');
  });

  test('falls back to the defaults for the division and the count', async () => {
    mockCandidates.mockResolvedValue(candidates);

    const data = await (await post({ topic: 'Astronomy' })).json();

    expect(data.test.title).toBe('Quick practice: Astronomy');
    // Asked for the default 10, of which six exist
    expect(data.test.questions).toHaveLength(6);
  });

  test('answers 404 when the event has nothing to serve', async () => {
    const response = await post({ topic: 'Optics' });

    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe('No practice questions are available for this event yet.');
  });

  test('never serves a choice whose key names none of its options', async () => {
    mockCandidates.mockResolvedValue([ungradableChoice, ...candidates]);

    const data = await (await post({ topic: 'Astronomy', count: 20 })).json();

    expect(data.test.questions.map((q: Question) => q.id).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  test('has nothing to serve when every stored choice cannot be graded', async () => {
    mockCandidates.mockResolvedValue([ungradableChoice]);

    expect((await post({ topic: 'Astronomy' })).status).toBe(404);
  });

  test('answers 500 when the questions cannot be read', async () => {
    mockCandidates.mockRejectedValue(new Error('database down'));

    expect((await post({ topic: 'Astronomy' })).status).toBe(500);
  });

  test('limits how often one address can draw a set', async () => {
    mockCandidates.mockResolvedValue(candidates);
    for (let index = 0; index < 60; index++) {
      expect((await post({ topic: 'Astronomy' })).status).toBe(200);
    }

    expect((await post({ topic: 'Astronomy' })).status).toBe(429);
    expect(mockCandidates).toHaveBeenCalledTimes(60);
  });

  test('gives a signed-in student a bucket of their own', async () => {
    mockCandidates.mockResolvedValue(candidates);
    mockAuth.mockResolvedValue({ user: { id: 'student-1' } });
    for (let index = 0; index < 60; index++) {
      expect((await post({ topic: 'Astronomy' })).status).toBe(200);
    }
    expect((await post({ topic: 'Astronomy' })).status).toBe(429);

    // That limit is the first student's: another one at the same address, and
    // a visitor there, are not held to it
    mockAuth.mockResolvedValue({ user: { id: 'student-2' } });
    expect((await post({ topic: 'Astronomy' })).status).toBe(200);
    mockAuth.mockResolvedValue(null);
    expect((await post({ topic: 'Astronomy' })).status).toBe(200);
  });

  test('a session that cannot be read only costs the student their own bucket', async () => {
    mockCandidates.mockResolvedValue(candidates);
    mockAuth.mockRejectedValue(new Error('session lookup failed'));

    const response = await post({ topic: 'Astronomy' });

    expect(response.status).toBe(200);
    // Signed out as far as this request is concerned
    expect(mockAnswered).not.toHaveBeenCalled();
  });
});
