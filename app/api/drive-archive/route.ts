import { NextRequest, NextResponse } from 'next/server';
import { getDriveEventFiles, getDriveTournamentFiles, getDriveTournaments } from '@/lib/drive-archive-data';

export const dynamic = 'force-dynamic';

// The index ships with the deployment, so it only changes with a release
const CACHE_HEADERS = { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400' };

/**
 * GET /api/drive-archive — tests that tournaments publish on Google Drive.
 *
 *   (no parameters)                   { tournaments: DriveTournamentSummary[] }
 *   ?tournament=<id>[&division=B|C]   { events: DriveEventFiles[] }
 *   ?event=<name>[&division=B|C]      { tournaments: { [id]: DriveEventFiles[] } }
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const wanted = searchParams.get('division');
  const division = wanted === 'B' || wanted === 'C' ? wanted : undefined;

  const id = searchParams.get('tournament');
  if (id) {
    const events = getDriveTournamentFiles(id, division);
    if (!events) return NextResponse.json({ error: 'Tournament not found' }, { status: 404 });
    return NextResponse.json({ events }, { headers: CACHE_HEADERS });
  }

  const event = searchParams.get('event');
  if (event) {
    return NextResponse.json({ tournaments: getDriveEventFiles(event, division) }, { headers: CACHE_HEADERS });
  }

  return NextResponse.json({ tournaments: getDriveTournaments() }, { headers: CACHE_HEADERS });
}
