import type { Metadata } from 'next';
import Link from 'next/link';
import { Info } from 'lucide-react';
import { getSiteUrl } from '@/lib/site';
import { slugifyTopic } from '@/lib/event-pages';
import { getScrapedArchiveFacets } from '@/lib/database';
import { getDriveArchiveTotals } from '@/lib/drive-archive-data';
import { TestArchivePage } from '@/components/test-archive/test-archive-page';

export const dynamic = 'force-dynamic';

const canonical = `${getSiteUrl()}/test-archive`;

export const metadata: Metadata = {
  title: 'Science Olympiad Test Archive: Past Tournament Tests',
  description:
    'Browse past Science Olympiad tests by season, tournament and event. Take them online, timed and scored, or open the originals that tournaments share on Google Drive.',
  alternates: { canonical },
  openGraph: {
    url: canonical,
    images: [
      {
        url: `${getSiteUrl()}/opengraph-image`,
        width: 1200,
        height: 630,
        alt: 'Science Olympiad test archive on SciolyPrep',
      },
    ],
  },
};

export default async function TestArchiveRoute() {
  // Facets are read server-side so the page ships with real, crawler-visible
  // coverage text and the older archive skips its first request.
  let pdf: Awaited<ReturnType<typeof getScrapedArchiveFacets>> | null = null;
  try {
    pdf = await getScrapedArchiveFacets();
  } catch (error) {
    console.error('Failed to load test archive facets:', error);
  }

  const topics = pdf?.topics ?? [];
  const drive = getDriveArchiveTotals();

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-6xl px-4 py-12">
        <header className="mb-8 border-b border-gray-200 pb-6">
          <p className="mb-1 text-sm text-gray-500">
            {drive.files.toLocaleString()} files from {drive.tournaments} tournaments · Shared by the Science Olympiad community
          </p>
          <h1 className="text-3xl font-bold text-gray-900">Test archive</h1>
          <p className="mt-2 max-w-3xl text-lg leading-relaxed text-gray-600">
            Real past tournament tests, organized by season, tournament, and event. Take a test
            online, timed and scored, or open the original on the tournament&apos;s own Google Drive.
          </p>
        </header>

        <TestArchivePage initialFacets={pdf} />

        {topics.length > 0 && (
          <section className="mt-12 rounded-lg border border-gray-200 bg-white p-6">
            <h2 className="text-xl font-semibold text-gray-900">Study guides by event</h2>
            <p className="mt-1 text-sm text-gray-600">
              Each event links to its study guide and AI practice tests.
            </p>
            <ul className="mt-4 flex flex-wrap gap-2">
              {topics.map((topic) => (
                <li key={topic}>
                  <Link
                    href={`/events/${slugifyTopic(topic)}`}
                    className="inline-block rounded-md border border-gray-200 bg-white px-3 py-1 text-sm text-gray-700 transition-colors hover:border-blue-400 hover:text-blue-700"
                  >
                    {topic}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="mt-6 flex items-start gap-3 rounded-lg border border-gray-200 bg-white p-6 text-sm text-gray-600">
          <Info className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" aria-hidden="true" />
          <div>
            <p className="font-medium text-gray-900">For training and practice only</p>
            <p className="mt-1">
              These tests are shared by the community for practice. Event supervisors should not
              reuse the questions. Tournament directors can{' '}
              <Link href="/contact" className="text-blue-700 underline hover:text-blue-900">
                contact us
              </Link>{' '}
              to have a test removed. Tests you take online are saved privately to your account
              and are never published to the public library.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
