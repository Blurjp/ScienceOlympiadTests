/**
 * /api/admin/question-reports — the admin review queue for reported questions.
 */
import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/api/admin/question-reports/route';
import {
  ADMIN_COOKIE_NAME,
  SESSION_DURATION,
  createAdminSessionCookieValue,
} from '@/lib/admin-auth';

jest.mock('@/auth', () => ({ auth: jest.fn().mockResolvedValue(null) }));
jest.mock('@/lib/database', () => ({
  getQuestionReports: jest.fn().mockResolvedValue([]),
  resolveQuestionReport: jest.fn(),
}));

import { getQuestionReports, resolveQuestionReport } from '@/lib/database';

const mockList = getQuestionReports as jest.MockedFunction<typeof getQuestionReports>;
const mockResolve = resolveQuestionReport as jest.MockedFunction<typeof resolveQuestionReport>;

function authedRequest(init?: ConstructorParameters<typeof NextRequest>[1]): NextRequest {
  const request = new NextRequest('http://localhost/api/admin/question-reports', init);
  request.cookies.set(ADMIN_COOKIE_NAME, createAdminSessionCookieValue({
    email: process.env.ADMIN_EMAIL!,
    authenticated: true,
    expiresAt: Date.now() + SESSION_DURATION,
  }));
  return request;
}

describe('GET /api/admin/question-reports', () => {
  beforeEach(() => jest.clearAllMocks());

  test('is closed to non-admins', async () => {
    const response = await GET(new NextRequest('http://localhost/api/admin/question-reports'));

    expect(response.status).toBe(401);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('lists open reports by default', async () => {
    mockList.mockResolvedValue([{
      id: 'report-1', testId: 'test-1', questionId: 'q-1', userId: 'user-1', reason: 'typo',
      comment: null, questionText: 'Q?', testTitle: 'T', status: 'open', createdAt: null, resolvedAt: null,
    }]);

    const response = await GET(authedRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith(50, 'open');
    expect(data.reports[0]).toMatchObject({ id: 'report-1', status: 'open' });
  });

  test('clamps the limit and ignores an unknown status', async () => {
    const request = new NextRequest('http://localhost/api/admin/question-reports?status=bogus&limit=9999');
    request.cookies.set(ADMIN_COOKIE_NAME, createAdminSessionCookieValue({
      email: process.env.ADMIN_EMAIL!, authenticated: true, expiresAt: Date.now() + SESSION_DURATION,
    }));

    await GET(request);

    expect(mockList).toHaveBeenCalledWith(200, 'open');
  });
});

describe('POST /api/admin/question-reports', () => {
  beforeEach(() => jest.clearAllMocks());

  test('is closed to non-admins', async () => {
    const response = await POST(new NextRequest('http://localhost/api/admin/question-reports', {
      method: 'POST', body: JSON.stringify({ id: 'report-1' }),
    }));

    expect(response.status).toBe(401);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  test('resolves an open report', async () => {
    mockResolve.mockResolvedValue(true);

    const response = await POST(authedRequest({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'report-1' }),
    }));

    expect(response.status).toBe(200);
    expect(mockResolve).toHaveBeenCalledWith('report-1');
  });

  test('a report that is missing or already resolved is a 404', async () => {
    mockResolve.mockResolvedValue(false);

    const response = await POST(authedRequest({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'gone' }),
    }));

    expect(response.status).toBe(404);
  });

  test('rejects a request without an id', async () => {
    const response = await POST(authedRequest({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }));

    expect(response.status).toBe(400);
    expect(mockResolve).not.toHaveBeenCalled();
  });
});
