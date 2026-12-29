import { NextRequest, NextResponse } from 'next/server';
import {
  getScrapedArchiveFacets,
  getScrapedTestById,
  getScrapedTestsForEvent,
  getScrapedEventGroups,
} from '@/lib/database';

export const dynamic = 'force-dynamic';

// The archive is identical for every visitor (public metadata only), so the
// CDN may hold it briefly. Edits made through the admin scraper show up
// within a minute.
const CACHE_HEADERS = {
  'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
};

function parseYear(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const year = Number(value);
  return Number.isInteger(year) ? year : undefined;
}

function parseDivision(value: string | null): 'B' | 'C' | undefined {
  return value === 'B' || value === 'C' ? value : undefined;
}

/**
 * GET /api/test-archive — the public PDF archive over scraped_tests.
 *
 *   ?mode=facets
 *       { facets: { topics, total, years, divisions, withYear, withDivision } }
 *   ?mode=events[&search=&year=&division=B|C]
 *       { events: [{ topic, total, tests, keys, sheets, other }] }
 *   ?mode=entries&topic=<event>[&search=&year=&division=B|C]
 *       { entries: ScrapedTest[] }   (absolute URLs)
 *   ?mode=entry&id=<scrapedTestId>
 *       { entry: ScrapedTest }
 *
 * `search` matches the link text, the event, and the file name in the URL,
 * which is where tournaments and seasons are recorded when they are at all.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const mode = searchParams.get('mode') || 'events';
    const filters = {
      search: searchParams.get('search')?.trim() || undefined,
      year: parseYear(searchParams.get('year')),
      division: parseDivision(searchParams.get('division')),
    };

    if (mode === 'facets') {
      const facets = await getScrapedArchiveFacets();
      return NextResponse.json({ facets }, { headers: CACHE_HEADERS });
    }

    if (mode === 'entry') {
      const entry = await getScrapedTestById(Number(searchParams.get('id')));
      if (!entry) {
        return NextResponse.json({ error: 'Archive entry not found' }, { status: 404 });
      }
      return NextResponse.json({ entry }, { headers: CACHE_HEADERS });
    }

    if (mode === 'entries') {
      const topic = searchParams.get('topic')?.trim();
      if (!topic) {
        return NextResponse.json({ error: 'A topic is required' }, { status: 400 });
      }
      const entries = await getScrapedTestsForEvent(topic, filters);
      return NextResponse.json({ entries }, { headers: CACHE_HEADERS });
    }

    const events = await getScrapedEventGroups(filters);
    return NextResponse.json({ events }, { headers: CACHE_HEADERS });
  } catch (error) {
    console.error('Test archive error:', error);
    return NextResponse.json({ error: 'Failed to load the test archive' }, { status: 500 });
  }
}
