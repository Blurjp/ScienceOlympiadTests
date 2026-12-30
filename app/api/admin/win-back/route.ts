import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_COOKIE_NAME, isAdminEmail, verifyAdminSessionCookie } from '@/lib/admin-auth';
import { auth } from '@/auth';
import {
  getWinBackCandidates,
  getPublicTestsSince,
  countWinBackSentSince,
  recordWinBackEmail,
  getRecentWinBackEmails,
  getRecentFeedback,
  getScrapedArchiveFacets,
  WinBackCandidate,
} from '@/lib/database';
import {
  buildWinBackEmail,
  createUnsubscribeToken,
  selectNewTestsForUser,
  sendEmailViaResend,
  NewTestLink,
  NewTestRow,
} from '@/lib/win-back';
import {
  WIN_BACK_CAMPAIGNS,
  parseWinBackCampaign,
  type WinBackCampaign,
} from '@/lib/win-back-campaigns';

export const dynamic = 'force-dynamic';

// Admin access is granted via the signed admin session cookie OR the site's
// NextAuth session when signed in as the admin Google account.
async function verifyAdmin(request: NextRequest): Promise<boolean> {
  if (verifyAdminSessionCookie(request.cookies.get(ADMIN_COOKIE_NAME)?.value) !== null) {
    return true;
  }
  try {
    const session = await auth();
    if (session?.user?.email && isAdminEmail(session.user.email)) {
      return true;
    }
  } catch {
    // NextAuth unavailable, fall through
  }
  return false;
}

function dailyCap(): number {
  const n = parseInt(process.env.WINBACK_DAILY_CAP || '90', 10);
  return Number.isFinite(n) && n > 0 ? n : 90;
}

function siteUrl(): string {
  return (
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.NEXTAUTH_URL ||
    'https://sciolyprep.com'
  ).replace(/\/$/, '');
}

interface EnrichedCandidate extends WinBackCandidate {
  newTestsCount: number;
  newTestTitles: string[];
  newTests: NewTestLink[];
}

type ArchiveSize = { total: number; events: number } | null;

async function buildAudience(inactiveDays: number, cooldownDays: number, limit: number) {
  const [candidates, publicTests] = await Promise.all([
    getWinBackCandidates({ inactiveDays, cooldownDays, limit }),
    getPublicTestsSince(365),
  ]);
  const enriched: EnrichedCandidate[] = candidates.map((c) => {
    const { links, totalCount } = selectNewTestsForUser(
      publicTests as unknown as NewTestRow[],
      c.lastActive
    );
    return {
      ...c,
      newTestsCount: totalCount,
      newTestTitles: links.map((l) => l.title),
      newTests: links,
    };
  });
  return { enriched, publicTests };
}

/** The Test Archive's size, which only the Test Archive email states. Best
 * effort: without it that email leaves the numbers out. */
async function archiveSize(campaign: WinBackCampaign): Promise<ArchiveSize> {
  if (campaign !== 'test-archive') return null;
  try {
    const facets = await getScrapedArchiveFacets();
    return facets.total > 0 ? { total: facets.total, events: facets.topics.length } : null;
  } catch (error) {
    console.error('Win-back: could not read the size of the Test Archive:', error);
    return null;
  }
}

/** The email one audience member would get in this campaign. */
function renderFor(
  c: EnrichedCandidate,
  campaign: WinBackCampaign,
  archive: ArchiveSize,
  base: string,
  note: string | null
) {
  return buildWinBackEmail({
    userName: c.name,
    newTests: c.newTests,
    newTestsCount: c.newTestsCount,
    siteUrl: base,
    note,
    unsubscribeToken: createUnsubscribeToken(c.id),
    campaign,
    archive,
  });
}

// GET — preview the win-back audience for a campaign: who would get an email,
// what's new since each user left, cap status, and recent send history.
export async function GET(request: NextRequest) {
  if (!(await verifyAdmin(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const asked = parseWinBackCampaign(searchParams.get('campaign'));
    if (!asked.ok) {
      return NextResponse.json({ error: asked.error }, { status: 400 });
    }
    const inactiveDays = parseInt(searchParams.get('inactiveDays') || '30', 10) || 30;
    const cooldownDays = parseInt(searchParams.get('cooldownDays') || '30', 10) || 30;
    const limit = Math.min(500, Math.max(1, parseInt(searchParams.get('limit') || '200', 10) || 200));

    const [{ enriched }, sentLast24h, recentSends, recentFeedback] = await Promise.all([
      buildAudience(inactiveDays, cooldownDays, limit),
      countWinBackSentSince(24),
      getRecentWinBackEmails(20),
      getRecentFeedback(50),
    ]);

    return NextResponse.json({
      campaign: asked.campaign,
      campaigns: WIN_BACK_CAMPAIGNS,
      inactiveDays,
      cooldownDays,
      dailyCap: dailyCap(),
      sentLast24h,
      resendConfigured: Boolean(process.env.RESEND_API_KEY),
      audienceCount: enriched.length,
      candidates: enriched,
      recentSends,
      recentFeedback,
    });
  } catch (error) {
    console.error('Win-back preview error:', error);
    return NextResponse.json({ error: 'Failed to build win-back preview' }, { status: 500 });
  }
}

// POST — send win-back emails. dryRun defaults to true so the button in the
// admin dashboard can never accidentally fire a real campaign.
export async function POST(request: NextRequest) {
  if (!(await verifyAdmin(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: {
    dryRun?: boolean;
    note?: string;
    limit?: number;
    /** Send only to these audience member ids (cherry-pick from the admin UI). */
    userIds?: string[];
    /** When set, render (not send) the email for this user and return it. */
    previewUserId?: string;
    /** Which email to send. Absent means the "new tests" email. */
    campaign?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const dryRun = body.dryRun !== false;
  const note = (body.note || '').trim().slice(0, 500) || null;
  const previewUserId =
    typeof body.previewUserId === 'string' && body.previewUserId ? body.previewUserId : null;
  // A campaign that names no email is refused: a send must never fall back to
  // a different email than the one the admin chose.
  const asked = parseWinBackCampaign(body.campaign);
  if (!asked.ok) {
    return NextResponse.json({ error: asked.error }, { status: 400 });
  }
  const campaign = asked.campaign;

  // A named recipient (a preview, or a cherry-picked send) can sit anywhere in
  // the audience the admin was shown, so look through the whole audience
  // instead of its first rows. `limit` then only caps an unfiltered send.
  const namesRecipients = Boolean(previewUserId) || Array.isArray(body.userIds);
  const requestedLimit = namesRecipients
    ? 500
    : Math.min(500, Math.max(1, Math.floor(Number(body.limit) || 50)));

  try {
    const [{ enriched }, archive] = await Promise.all([
      buildAudience(30, 30, requestedLimit),
      archiveSize(campaign),
    ]);
    const base = siteUrl();

    // Preview mode: return the fully rendered email for one user, no send.
    if (previewUserId) {
      const c = enriched.find((x) => x.id === previewUserId);
      if (!c) {
        return NextResponse.json(
          {
            error:
              'User is not in the current win-back audience (they may have returned, been emailed recently, or unsubscribed).',
          },
          { status: 404 }
        );
      }
      const email = renderFor(c, campaign, archive, base, note);
      return NextResponse.json({
        preview: true,
        campaign,
        email: c.email,
        subject: email.subject,
        html: email.html,
        text: email.text,
      });
    }

    const sentLast24h = await countWinBackSentSince(24);
    const cap = dailyCap();
    const remaining = Math.max(0, cap - sentLast24h);
    if (remaining === 0) {
      return NextResponse.json(
        {
          error: `Daily cap reached (${cap} emails in the last 24h). Try again tomorrow or raise WINBACK_DAILY_CAP.`,
        },
        { status: 429 }
      );
    }

    // Optional cherry-pick: when the admin selected specific recipients,
    // filter the audience down to them. Unknown ids (user returned, already
    // emailed, unsubscribed since the preview loaded) are skipped and counted.
    const requestedIds = Array.isArray(body.userIds)
      ? body.userIds.filter((u): u is string => typeof u === 'string').slice(0, 500)
      : null;
    let pool = enriched;
    let skippedUnknown = 0;
    if (requestedIds) {
      const idSet = new Set(requestedIds);
      pool = enriched.filter((c) => idSet.has(c.id));
      skippedUnknown = requestedIds.length - pool.length;
    }

    const toSend = pool.slice(0, remaining);

    if (dryRun) {
      return NextResponse.json({
        dryRun: true,
        campaign,
        wouldSend: toSend.length,
        remainingCap: remaining,
        skippedByCap: pool.length - toSend.length,
        skippedUnknown,
        note,
        sample: toSend.slice(0, 3).map((c) => ({
          email: c.email,
          subject: renderFor(c, campaign, archive, base, note).subject,
        })),
      });
    }

    if (!process.env.RESEND_API_KEY) {
      return NextResponse.json(
        { error: 'RESEND_API_KEY is not configured. Set it in your environment first.' },
        { status: 503 }
      );
    }

    let sent = 0;
    let failed = 0;
    const failures: { email: string; error: string }[] = [];

    for (const c of toSend) {
      const email = renderFor(c, campaign, archive, base, note);
      const result = await sendEmailViaResend(c.email, email);
      await recordWinBackEmail({
        userId: c.id,
        email: c.email,
        newTestsCount: c.newTestsCount,
        note,
        status: result.ok ? 'sent' : 'failed',
        campaign,
      });
      if (result.ok) sent += 1;
      else {
        failed += 1;
        failures.push({ email: c.email, error: result.error });
      }
    }

    return NextResponse.json({
      dryRun: false,
      campaign,
      attempted: toSend.length,
      sent,
      failed,
      skippedUnknown,
      remainingCap: Math.max(0, remaining - sent),
      failures: failures.slice(0, 10),
    });
  } catch (error) {
    console.error('Win-back send error:', error);
    return NextResponse.json({ error: 'Failed to send win-back emails' }, { status: 500 });
  }
}
