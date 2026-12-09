import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getOrCreateTestShare, revokeTestShare } from '@/lib/database';
import { getSiteUrl } from '@/lib/site';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/tests/[id]/share — create (or return) a link that lets anyone
 * take this test without it appearing in the public library. Owner only.
 * DELETE — invalidate the link. Re-sharing issues a new token.
 */
export async function POST(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) {
      return NextResponse.json(
        { error: 'Sign in to share a test', signInRequired: true },
        { status: 401 }
      );
    }

    const rateLimit = checkRateLimit('test-share', userId, 20, 60 * 1000);
    if (!rateLimit.allowed) return rateLimitResponse(rateLimit.resetAt);

    const token = await getOrCreateTestShare(params.id, userId);
    if (!token) {
      return NextResponse.json({ error: 'Test not found' }, { status: 404 });
    }

    const url = `${getSiteUrl()}/?test=${encodeURIComponent(params.id)}&share=${encodeURIComponent(token)}`;
    return NextResponse.json({ success: true, token, url });
  } catch (error) {
    console.error('Error sharing test:', error);
    return NextResponse.json({ error: 'Failed to share test' }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const revoked = await revokeTestShare(params.id, userId);
    if (!revoked) {
      return NextResponse.json({ error: 'Test not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error revoking test share:', error);
    return NextResponse.json({ error: 'Failed to revoke share' }, { status: 500 });
  }
}
