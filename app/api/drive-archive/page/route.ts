import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getDriveFile } from '@/lib/drive-archive-data';
import { getDrivePdf } from '@/lib/drive-file';
import { openPdf } from '@/lib/pdf-pages';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET ?file=<id>&page=<n>: one page of a listed file as an image, drawn from
 * the tournament's own Drive each time. We keep no copy; the student's
 * browser may, so paging back is instant.
 */
export async function GET(request: NextRequest) {
  const userId = (await auth())?.user?.id;
  if (!userId) return NextResponse.json({ error: 'Please sign in' }, { status: 401 });
  const rate = checkRateLimit('archive-page', userId, 60, 60 * 1000);
  if (!rate.allowed) return rateLimitResponse(rate.resetAt);

  const params = new URL(request.url).searchParams;
  const file = getDriveFile(params.get('file') ?? '');
  const page = Number(params.get('page'));
  if (!file || file.kind === 'file' || !Number.isInteger(page) || page < 1) {
    return NextResponse.json({ error: 'Page not found' }, { status: 404 });
  }

  try {
    const pdf = await openPdf(await getDrivePdf(file));
    try {
      if (page > pdf.count) return NextResponse.json({ error: 'Page not found' }, { status: 404 });
      return new NextResponse(new Uint8Array(await pdf.render(page)), {
        headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' },
      });
    } finally {
      await pdf.close();
    }
  } catch (error) {
    console.error(`Could not draw page ${page} of ${file.id}:`, error);
    return NextResponse.json({ error: 'This page could not be loaded' }, { status: 502 });
  }
}
