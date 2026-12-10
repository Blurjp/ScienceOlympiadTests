/**
 * POST /api/question-reports — students report a wrong or unclear question
 * from the results screen.
 */
import { NextRequest } from 'next/server';
import { clearRateLimits } from '@/lib/rate-limit';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/database', () => ({
  QUESTION_REPORT_REASONS: ['wrong-answer', 'unclear', 'typo', 'other'],
  saveQuestionReport: jest.fn(),
}));

import { POST } from '@/app/api/question-reports/route';
import { auth } from '@/auth';
import { saveQuestionReport } from '@/lib/database';

const mockAuth = auth as unknown as jest.MockedFunction<() => Promise<any>>;
const mockSave = saveQuestionReport as jest.MockedFunction<typeof saveQuestionReport>;

const post = (body: unknown) =>
  POST(new NextRequest('http://localhost/api/question-reports', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  }));

const valid = {
  testId: 'test-1',
  questionId: 'q-1',
  reason: 'wrong-answer',
  comment: 'The key says A but B is correct',
};

describe('POST /api/question-reports', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearRateLimits();
    mockAuth.mockResolvedValue({ user: { id: 'user-1' } } as never);
    mockSave.mockResolvedValue({ id: 'report-1', duplicate: false });
  });

  test('requires a signed-in user', async () => {
    mockAuth.mockResolvedValue(null as never);

    const response = await post(valid);

    expect(response.status).toBe(401);
    expect((await response.json()).signInRequired).toBe(true);
    expect(mockSave).not.toHaveBeenCalled();
  });

  test('saves the report for the signed-in user', async () => {
    const response = await post(valid);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ success: true, duplicate: false });
    expect(mockSave).toHaveBeenCalledWith({
      testId: 'test-1',
      questionId: 'q-1',
      userId: 'user-1',
      reason: 'wrong-answer',
      comment: 'The key says A but B is correct',
    });
  });

  test('reports a repeat as a duplicate instead of storing a second one', async () => {
    mockSave.mockResolvedValue({ id: 'report-1', duplicate: true });

    const data = await (await post(valid)).json();

    expect(data.duplicate).toBe(true);
  });

  test('rejects an unknown reason', async () => {
    const response = await post({ ...valid, reason: 'spam' });

    expect(response.status).toBe(400);
    expect(mockSave).not.toHaveBeenCalled();
  });

  test('rejects missing ids and an over-long comment', async () => {
    expect((await post({ ...valid, questionId: '' })).status).toBe(400);
    expect((await post({ ...valid, testId: 42 })).status).toBe(400);
    expect((await post({ ...valid, comment: 'x'.repeat(1001) })).status).toBe(400);
    expect(mockSave).not.toHaveBeenCalled();
  });

  test('limits a user to ten reports an hour', async () => {
    for (let index = 0; index < 10; index++) {
      expect((await post({ ...valid, questionId: `q-${index}` })).status).toBe(200);
    }

    const response = await post({ ...valid, questionId: 'q-overflow' });

    expect(response.status).toBe(429);
    expect(mockSave).toHaveBeenCalledTimes(10);
  });
});
