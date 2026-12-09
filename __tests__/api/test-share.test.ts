/**
 * /api/tests/[id]/share — owner-only links that open one private test.
 */
import { NextRequest } from 'next/server';
import { clearRateLimits } from '@/lib/rate-limit';

jest.mock('@/auth', () => ({ auth: jest.fn() }));
jest.mock('@/lib/database', () => ({
  getOrCreateTestShare: jest.fn(),
  revokeTestShare: jest.fn(),
}));
jest.mock('@/lib/site', () => ({ getSiteUrl: () => 'https://example.com' }));

import { DELETE, POST } from '@/app/api/tests/[id]/share/route';
import { auth } from '@/auth';
import { getOrCreateTestShare, revokeTestShare } from '@/lib/database';

const mockAuth = auth as unknown as jest.MockedFunction<() => Promise<any>>;
const mockCreate = getOrCreateTestShare as jest.MockedFunction<typeof getOrCreateTestShare>;
const mockRevoke = revokeTestShare as jest.MockedFunction<typeof revokeTestShare>;

const request = () => new NextRequest('http://localhost/api/tests/test-1/share');
const params = { params: { id: 'test-1' } };

describe('POST /api/tests/[id]/share', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clearRateLimits();
  });

  test('requires a signed-in user', async () => {
    mockAuth.mockResolvedValue(null as never);

    const response = await POST(request(), params);

    expect(response.status).toBe(401);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test('returns a link carrying the token for the owner', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'owner' } } as never);
    mockCreate.mockResolvedValue('tok_abc');

    const response = await POST(request(), params);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(mockCreate).toHaveBeenCalledWith('test-1', 'owner');
    expect(data.token).toBe('tok_abc');
    expect(data.url).toBe('https://example.com/?test=test-1&share=tok_abc');
  });

  test('is indistinguishable from a missing test for anyone but the owner', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'someone-else' } } as never);
    mockCreate.mockResolvedValue(null);

    const response = await POST(request(), params);

    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe('Test not found');
  });
});

describe('DELETE /api/tests/[id]/share', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('requires a signed-in user', async () => {
    mockAuth.mockResolvedValue(null as never);

    const response = await DELETE(request(), params);

    expect(response.status).toBe(401);
    expect(mockRevoke).not.toHaveBeenCalled();
  });

  test('revokes the link for the owner', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'owner' } } as never);
    mockRevoke.mockResolvedValue(true);

    const response = await DELETE(request(), params);

    expect(response.status).toBe(200);
    expect(mockRevoke).toHaveBeenCalledWith('test-1', 'owner');
  });

  test('does not reveal whether the test exists to others', async () => {
    mockAuth.mockResolvedValue({ user: { id: 'someone-else' } } as never);
    mockRevoke.mockResolvedValue(false);

    const response = await DELETE(request(), params);

    expect(response.status).toBe(404);
  });
});
