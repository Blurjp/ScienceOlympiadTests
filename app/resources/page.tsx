import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { getSiteUrl } from '@/lib/site';
import { RESOURCE_CATEGORIES } from '@/lib/resources';
import { Archive, ExternalLink, Info, Landmark, MapPin, Upload, Users } from 'lucide-react';

const canonical = `${getSiteUrl()}/resources`;

export const metadata: Metadata = {
  title: 'Past Test Resources',
  description:
    'Where to find real past Science Olympiad tests and answer keys - the Scioly.org Test Exchange, official Science Olympiad releases, and community archives, organized by source.',
  alternates: { canonical },
  openGraph: {
    url: canonical,
    images: [
      {
        url: `${getSiteUrl()}/opengraph-image`,
        width: 1200,
        height: 630,
        alt: 'SciolyPrep - AI-generated Science Olympiad practice tests',
      },
    ],
  },
};

const CATEGORY_ICONS = {
  'test-archives': Archive,
  official: Landmark,
  community: Users,
  regional: MapPin,
} as const;

export default function ResourcesPage() {
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-4xl px-4 py-12">
        {/* Hero */}
        <div className="mb-10">
          <h1 className="text-3xl font-bold text-gray-900 mb-3">
            Past Test Resources
          </h1>
          <p className="text-lg text-gray-600 leading-relaxed">
            Practicing with real past tournament tests is one of the best ways
            to prepare - you learn the question style, the real difficulty,
            and the topics that actually show up. These are the best places
            to find genuine tests and answer keys from past seasons.
          </p>
        </div>

        {/* Categories */}
        {RESOURCE_CATEGORIES.map((category) => {
          const Icon = CATEGORY_ICONS[category.id as keyof typeof CATEGORY_ICONS] ?? Archive;
          return (
            <section key={category.id} id={category.id} className="mb-12">
              <h2 className="text-2xl font-bold text-gray-900 mb-2 flex items-center gap-2">
                <Icon className="h-6 w-6 text-blue-600" />
                {category.title}
              </h2>
              <p className="text-gray-600 mb-6">{category.blurb}</p>
              <div className="space-y-4">
                {category.links.map((link) => (
                  <Card key={link.url}>
                    <CardContent className="py-4">
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener"
                        className="font-semibold text-gray-900 hover:text-blue-600 transition-colors inline-flex items-center gap-1.5 mb-1"
                      >
                        {link.name}
                        <ExternalLink className="h-4 w-4 flex-shrink-0" />
                      </a>
                      <p className="text-sm text-gray-600 mb-2">{link.description}</p>
                      <Badge variant={link.cost === 'Paid' ? 'warning' : 'success'}>
                        {link.cost}
                      </Badge>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </section>
          );
        })}

        {/* Usage note */}
        <Card className="mb-12 border-amber-200 bg-amber-50">
          <CardContent className="py-4 flex gap-3">
            <Info className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
            <p className="text-sm text-gray-600 leading-relaxed">
              <strong className="text-gray-900">Use for training only.</strong>{' '}
              Community archives like the Scioly.org Test Exchange share tests
              for practice purposes. Event supervisors should not copy them
              for new tournaments, and the tests remain the property of their
              authors and tournaments.
            </p>
          </CardContent>
        </Card>

        {/* CTA */}
        <Card className="border-blue-200 bg-gradient-to-r from-blue-50 to-indigo-50">
          <CardContent className="py-8 text-center">
            <h2 className="text-2xl font-bold text-gray-900 mb-2">
              Found a test? Take it here.
            </h2>
            <p className="text-gray-600 mb-6">
              Import any practice test PDF and get a timer, automatic scoring,
              and full answer review - no printer required.
            </p>
            <Link
              href="/import"
              className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-6 py-3 text-white font-medium hover:bg-blue-700 transition-colors"
            >
              <Upload className="h-4 w-4" />
              Import a Test PDF
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
