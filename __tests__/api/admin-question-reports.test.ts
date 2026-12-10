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
  countOpenQuestionReports: jest.fn().mockResolvedValue(0),
}));

import { auth } from '@/auth';
import {
  countOpenQuestionReports,
  getQuestionReports,
  resolveQuestionReport,
} from '@/lib/database';

const mockAuth = auth as unknown as jest.Mock;

const mockList = getQuestionReports as jest.MockedFunction<typeof getQuestionReports>;
const mockResolve = resolveQuestionReport as jest.MockedFunction<typeof resolveQuestionReport>;
const mockCount = countOpenQuestionReports as jest.MockedFunction<typeof countOpenQuestionReports>;

const URL_UNDER_TEST = 'http://localhost/api/admin/question-reports';

function authedRequest(
  init?: ConstructorParameters<typeof NextRequest>[1],
  url: string = URL_UNDER_TEST
): NextRequest {
  const request = new NextRequest(url, init);
  request.cookies.set(ADMIN_COOKIE_NAME, createAdminSessionCookieValue({
    email: process.env.ADMIN_EMAIL!,
    authenticated: true,
    expiresAt: Date.now() + SESSION_DURATION,
  }));
  return request;
}

function postBody(body: string): NextRequest {
  return authedRequest({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
}

describe('the admin gate', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => mockAuth.mockResolvedValue(null));

  test('admits a signed-in session whose email is the admin address, without a cookie', async () => {
    mockAuth.mockResolvedValueOnce({ user: { email: process.env.ADMIN_EMAIL } });

    const response = await GET(new NextRequest(URL_UNDER_TEST));

    expect(response.status).toBe(200);
  });

  test('refuses a signed-in session with any other email, for both methods', async () => {
    mockAuth.mockResolvedValue({ user: { email: 'student@example.com' } });

    const list = await GET(new NextRequest(URL_UNDER_TEST));
    const resolve = await POST(new NextRequest(URL_UNDER_TEST, {
      method: 'POST', body: JSON.stringify({ id: 'report-1' }),
    }));

    expect(list.status).toBe(401);
    expect(resolve.status).toBe(401);
    expect(mockList).not.toHaveBeenCalled();
    expect(mockResolve).not.toHaveBeenCalled();
  });

  test('refuses the request when the session cannot be read', async () => {
    mockAuth.mockRejectedValueOnce(new Error('auth unavailable'));

    const response = await GET(new NextRequest(URL_UNDER_TEST));

    expect(response.status).toBe(401);
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe('GET /api/admin/question-reports', () => {
  beforeEach(() => jest.clearAllMocks());

  test('is closed to non-admins', async () => {
    const response = await GET(new NextRequest(URL_UNDER_TEST));

    expect(response.status).toBe(401);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('lists open reports by default, with how many are open in total', async () => {
    mockList.mockResolvedValueOnce([{
      id: 'report-1', testId: 'test-1', questionId: 'q-1', userId: 'user-1', reason: 'typo',
      comment: null, questionText: 'Q?', options: ['A', 'B'], correctAnswer: 'B',
      testTitle: 'T', status: 'open', createdAt: null, resolvedAt: null,
    }]);
    mockCount.mockResolvedValueOnce(137);

    const response = await GET(authedRequest());
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith(50, 'open');
    expect(data.reports[0]).toMatchObject({ id: 'report-1', status: 'open', options: ['A', 'B'] });
    // The list is bounded, so the total is what says that more remain
    expect(data.total).toBe(137);
  });

  test('does not claim a total for a listing that is not the open queue', async () => {
    const response = await GET(authedRequest(undefined, `${URL_UNDER_TEST}?status=all`));

    expect(await response.json()).not.toHaveProperty('total');
    expect(mockCount).not.toHaveBeenCalled();
  });

  test('clamps the limit and ignores an unknown status', async () => {
    await GET(authedRequest(undefined, `${URL_UNDER_TEST}?status=bogus&limit=9999`));

    expect(mockList).toHaveBeenCalledWith(200, 'open');
  });

  test('answers 500 when the queue cannot be read', async () => {
    mockList.mockRejectedValueOnce(new Error('database down'));

    expect((await GET(authedRequest())).status).toBe(500);
  });
});

describe('POST /api/admin/question-reports', () => {
  beforeEach(() => jest.clearAllMocks());

  test('is closed to non-admins', async () => {
    const response = await POST(new NextRequest(URL_UNDER_TEST, {
      method: 'POST', body: JSON.stringify({ id: 'report-1' }),
    }));

    expect(response.status).toBe(401);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  test('resolves an open report', async () => {
    mockResolve.mockResolvedValue(true);

    const response = await POST(postBody(JSON.stringify({ id: 'report-1' })));

    expect(response.status).toBe(200);
    expect(mockResolve).toHaveBeenCalledWith('report-1');
  });

  test('a report that is missing or already resolved is a 404', async () => {
    mockResolve.mockResolvedValue(false);

    const response = await POST(postBody(JSON.stringify({ id: 'gone' })));

    expect(response.status).toBe(404);
  });

  test('rejects a request without an id', async () => {
    const response = await POST(postBody(JSON.stringify({})));

    expect(response.status).toBe(400);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  test('treats a body that is not JSON as a bad request, not a server error', async () => {
    const response = await POST(postBody('{not json'));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('Invalid request body');
    expect(mockResolve).not.toHaveBeenCalled();
  });

  test('answers 500 when the report cannot be resolved', async () => {
    mockResolve.mockRejectedValueOnce(new Error('database down'));

    expect((await POST(postBody(JSON.stringify({ id: 'report-1' })))).status).toBe(500);
  });
});
