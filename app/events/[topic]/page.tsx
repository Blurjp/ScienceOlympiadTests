import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { JsonLd } from '@/components/seo/json-ld';
import { getSiteUrl } from '@/lib/site';
import { DEFAULT_TOPICS } from '@/lib/default-topics';
import { TOPIC_DESCRIPTIONS } from '@/lib/topic-descriptions';
import { SAMPLE_QUESTIONS, SAMPLE_QUESTION_SETS } from '@/lib/sample-questions';
import { slugifyTopic, unslugifyTopic, topicDescriptionBlocks, eventFaq } from '@/lib/event-pages';
import { getIndexableTestsByTopic, hasQuickPracticeQuestions } from '@/lib/database';
import { DEFAULT_QUICK_PRACTICE_COUNT } from '@/lib/quick-practice';
import { buildTestPath, difficultyLabel, difficultySlug } from '@/lib/test-pages';
import { SEASON_2027_DIVISIONS, SEASON_2027_THEMES } from '@/lib/divisions';
import { eventWikiUrl } from '@/lib/resources';
import { CheckCircle2, ExternalLink, FileText, Sparkles, Upload, BarChart3, Zap } from 'lucide-react';

interface EventPageProps {
  params: { topic: string };
}

// Event pages link to the admin-curated per-test pages, which can change
// without a deploy (admin toggle); hourly ISR keeps the links and the rest
// of this static content fresh.
export const revalidate = 3600;

export function generateStaticParams() {
  return DEFAULT_TOPICS.map((topic) => ({ topic: slugifyTopic(topic) }));
}

export async function generateMetadata({ params }: EventPageProps): Promise<Metadata> {
  const topic = unslugifyTopic(params.topic);
  if (!topic) return {};
  const base = getSiteUrl();
  const title = `${topic} Practice Tests - Free AI Generator`;
  // Keep ≤155 chars so it isn't truncated in SERPs (151 at the longest topic name).
  const description = `Free ${topic} practice tests for Science Olympiad, Invitational to National level. AI-generated questions, PDF import, progress tracking.`;
  return {
    title,
    description,
    alternates: { canonical: `${base}/events/${params.topic}` },
    openGraph: {
      title,
      description,
      url: `${base}/events/${params.topic}`,
      type: 'website',
      siteName: 'Science Olympiad Tests',
      images: [
        {
          url: `${base}/opengraph-image`,
          width: 1200,
          height: 630,
          alt: `${topic} practice tests on SciolyPrep`,
        },
      ],
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default async function EventPage({ params }: EventPageProps) {
  const topic = unslugifyTopic(params.topic);
  if (!topic) notFound();

  const base = getSiteUrl();
  const description = TOPIC_DESCRIPTIONS[topic] || `Practice questions for ${topic}.`;
  const blocks = topicDescriptionBlocks(description);
  const faq = eventFaq(topic);
  // Deeper sets for high-traffic events; other events fall back to their
  // single featured question.
  const sampleQuestions =
    SAMPLE_QUESTION_SETS[topic] ??
    (SAMPLE_QUESTIONS[topic] ? [SAMPLE_QUESTIONS[topic]] : []);

  // Verified 2027 season context (lib/divisions.ts, from the official
  // soinc.org slate) - differentiates each event page with facts instead of
  // leaving 32 structurally identical templates for Google to hedge on.
  const division = SEASON_2027_DIVISIONS[topic] ?? 'past';
  const theme = SEASON_2027_THEMES[topic];
  const seasonNote =
    division === 'past'
      ? `${topic} is not part of the 2027 event lineup - it ran in recent seasons, and retired events like this often return in later years. This guide and its practice tests remain open, and invitationals sometimes choose to run retired events.`
      : division === 'BC'
        ? `${topic} runs in both Division B and Division C for the 2027 season.`
        : `${topic} runs in Division ${division} for the 2027 season.`;

  // Admin-indexed per-test pages for this event, grouped by difficulty.
  // Difficulties with no indexed test render nothing (no placeholders).
  // Group by URL slug (difficultySlug) so stored values from either CHECK
  // vocabulary ('State' on wide-check DBs, 'Medium' on narrow) land together.
  const indexed = await getIndexableTestsByTopic(topic);
  // Quick practice draws on questions that already exist, so the entry point
  // is only offered for an event that has some
  const quickPractice = await hasQuickPracticeQuestions(topic);
  const indexedByDifficulty = (['easy', 'medium', 'hard'] as const)
    .map((slug) => ({
      difficulty: difficultyLabel(slug),
      tests: indexed.filter((t) => difficultySlug(t.difficulty) === slug),
    }))
    .filter((g) => g.tests.length > 0);

  // Circular neighbors: every event page gets exactly 6 outbound links and,
  // symmetrically, 6 inbound links from other event pages. The old
  // `.slice(0, 6)` linked the same alphabetical head from every page, leaving
  // later events (Water Quality, Wind Power, ...) with zero internal links.
  const idx = DEFAULT_TOPICS.indexOf(topic);
  const related =
    idx === -1
      ? DEFAULT_TOPICS.slice(0, 6)
      : Array.from({ length: 6 }, (_, k) => DEFAULT_TOPICS[(idx + 1 + k) % DEFAULT_TOPICS.length]);

  // Scioly.org wiki page for this event - links to its past tests on
  // the Test Exchange. Undefined for unmapped topics; the section below
  // then shows only the generic resources link.
  const wikiUrl = eventWikiUrl(topic);

  const faqJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    })),
  };

  const breadcrumbJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: base },
      { '@type': 'ListItem', position: 2, name: 'Events', item: `${base}/events` },
      { '@type': 'ListItem', position: 3, name: topic, item: `${base}/events/${params.topic}` },
    ],
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <JsonLd data={faqJsonLd} />
      <JsonLd data={breadcrumbJsonLd} />

      <div className="mx-auto max-w-4xl px-4 py-12">
        {/* Breadcrumb */}
        <nav aria-label="Breadcrumb" className="text-sm text-gray-500 mb-4">
          <Link href="/" className="hover:text-blue-600">Home</Link>
          <span className="mx-2">/</span>
          <Link href="/events" className="hover:text-blue-600">Events</Link>
          <span className="mx-2">/</span>
          <span className="text-gray-900">{topic}</span>
        </nav>

        <h1 className="text-4xl font-bold text-gray-900">{topic} Practice Tests</h1>
        <p className="mt-4 text-lg text-gray-600">
          Free, AI-generated {topic} practice tests for Science Olympiad. Choose
          Invitational, Regional, State, or National difficulty, import past exam PDFs, and
          track your scores over time.
        </p>
        <p className="mt-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm text-gray-700">
          {seasonNote}
          {theme ? ` 2027 rules focus: ${theme}.` : ''}
        </p>

        <div className="mt-6 flex flex-wrap gap-3">
          {quickPractice && (
            <Link href={`/?quick=${encodeURIComponent(topic)}`}>
              <Button className="gap-2 bg-purple-600 hover:bg-purple-700">
                <Zap className="h-4 w-4" />
                Practice {DEFAULT_QUICK_PRACTICE_COUNT} random questions
              </Button>
            </Link>
          )}
          <Link href="/">
            <Button variant={quickPractice ? 'outline' : 'default'} className={`gap-2 ${quickPractice ? '' : 'bg-purple-600 hover:bg-purple-700'}`}>
              <Sparkles className="h-4 w-4" />
              Generate a {topic} test
            </Button>
          </Link>
          <Link href="/import">
            <Button variant="outline" className="gap-2">
              <Upload className="h-4 w-4" />
              Import an exam PDF
            </Button>
          </Link>
        </div>

        {sampleQuestions.length > 0 && (
          <section className="mt-12 rounded-xl border border-blue-200 bg-white p-6 shadow-sm" aria-labelledby="sample-heading">
            <p className="text-sm font-semibold uppercase tracking-wider text-blue-700">Try {sampleQuestions.length === 1 ? 'a question' : 'some questions'} · No sign-in required</p>
            <h2 id="sample-heading" className="mt-2 text-2xl font-bold text-gray-900">
              {topic} Sample Practice {sampleQuestions.length === 1 ? 'Question' : 'Questions'}
            </h2>
            <div className="mt-5 space-y-6">
              {sampleQuestions.map((sample, i) => (
                <div key={sample.question}>
                  <p className="font-medium text-gray-900">
                    <span className="text-blue-700">{i + 1}.</span> {sample.question}
                  </p>
                  <ol className="mt-3 list-inside list-[upper-alpha] space-y-1.5 text-gray-700">
                    {sample.options.map((option) => <li key={option}>{option}</li>)}
                  </ol>
                  <details className="mt-3 rounded-lg bg-blue-50 p-3 text-gray-800">
                    <summary className="cursor-pointer font-semibold text-blue-800">Show answer and explanation</summary>
                    <p className="mt-2"><strong>Answer:</strong> {sample.answer}</p>
                    <p className="mt-1">{sample.explanation}</p>
                  </details>
                </div>
              ))}
            </div>
            <p className="mt-5 text-sm text-gray-600">
              Want the full timed version with scoring?{' '}
              <Link href="/" className="text-blue-700 underline hover:text-blue-900">
                Generate a free {topic} practice test
              </Link>{' '}
              at Invitational, Regional, State, or National difficulty.
            </p>
          </section>
        )}

        {indexedByDifficulty.length > 0 && (
          <section className="mt-12" aria-labelledby="indexed-tests-heading">
            <h2 id="indexed-tests-heading" className="text-2xl font-bold text-gray-900">
              Indexed {topic} Practice Tests by Difficulty
            </h2>
            <p className="mt-2 text-gray-600">
              Reviewed full-length {topic} practice tests, each with every
              question and answer choice listed on its own page.
            </p>
            <div className="mt-4 space-y-3">
              {indexedByDifficulty.map((group) => (
                <div key={group.difficulty} className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-gray-700">
                    {group.difficulty}:
                  </span>
                  {group.tests.map((t) => (
                    <Link
                      key={t.id}
                      href={buildTestPath(slugifyTopic(t.topic), t.id, t.difficulty)}
                      className="rounded-full border bg-white px-4 py-2 text-sm text-gray-700 hover:border-blue-400 hover:text-blue-600 transition-colors"
                    >
                      {t.questionCount} questions · {t.year}
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Real past tests */}
        <section className="mt-12 rounded-xl border border-blue-200 bg-white p-6 shadow-sm" aria-labelledby="past-tests-heading">
          <h2 id="past-tests-heading" className="text-2xl font-bold text-gray-900">
            Find Real Past {topic} Tests
          </h2>
          <p className="mt-2 text-gray-600">
            Actual tournament tests are the best way to learn {topic} question
            style and real difficulty. The community wiki event page links to
            past {topic} tests and answer keys from every archived season.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            {wikiUrl && (
              <a
                href={wikiUrl}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-1.5 rounded-full border bg-gray-50 px-4 py-2 text-sm text-gray-700 hover:border-blue-400 hover:text-blue-600 transition-colors"
              >
                {topic} on Scioly.org
                <ExternalLink className="h-4 w-4" />
              </a>
            )}
            <Link
              href="/resources"
              className="inline-flex items-center gap-1.5 rounded-full border bg-gray-50 px-4 py-2 text-sm text-gray-700 hover:border-blue-400 hover:text-blue-600 transition-colors"
            >
              All past-test resources
            </Link>
          </div>
          <p className="mt-3 text-xs text-gray-500">
            Community-shared tests are for training use only and remain the
            property of their authors and tournaments.
          </p>
        </section>

        {/* What's tested */}
        <section className="mt-12">
          <h2 className="text-2xl font-bold text-gray-900">What {topic} Tests Cover</h2>
          <div className="mt-4 prose prose-gray max-w-none text-gray-700">
            {blocks.map((block, i) => {
              if (block.kind === 'h3') {
                return (
                  <h3 key={i} className="text-lg font-semibold text-gray-900 mt-6 mb-2">
                    {block.text.charAt(0) + block.text.slice(1).toLowerCase()}
                  </h3>
                );
              }
              if (block.kind === 'ul') {
                return (
                  <ul key={i} className="list-disc pl-6 space-y-1 mt-2">
                    {block.items.map((item, j) => (
                      <li key={j}>{item}</li>
                    ))}
                  </ul>
                );
              }
              return (
                <p key={i} className="mt-3">
                  {block.text}
                </p>
              );
            })}
          </div>
        </section>

        {/* How the app helps */}
        <section className="mt-12">
          <h2 className="text-2xl font-bold text-gray-900">How SciolyPrep Helps You Practice</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <Card>
              <CardHeader className="pb-2">
                <Sparkles className="h-6 w-6 text-purple-600" />
                <CardTitle className="text-base mt-2">AI Test Generator</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-gray-600">
                Generate original {topic} questions at your chosen difficulty. AI-generated
                questions and answers can contain mistakes, so check them against reliable sources.
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <FileText className="h-6 w-6 text-blue-600" />
                <CardTitle className="text-base mt-2">Real Exam Structures</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-gray-600">
                Import past {topic} exam PDFs, or use the Exam-Inspired Generator to get new
                questions modeled on real exam formats.
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <BarChart3 className="h-6 w-6 text-green-600" />
                <CardTitle className="text-base mt-2">Progress Tracking</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-gray-600">
                Scores, timing, and weak-area insights for every attempt, so you know exactly
                what to review before competition day.
              </CardContent>
            </Card>
          </div>
        </section>

        {/* FAQ */}
        <section className="mt-12">
          <h2 className="text-2xl font-bold text-gray-900">
            Frequently Asked Questions About {topic}
          </h2>
          <div className="mt-4 space-y-4">
            {faq.map((item) => (
              <Card key={item.q}>
                <CardHeader className="pb-2">
                  <h3 className="text-base font-semibold text-gray-900 flex items-start gap-2">
                    <CheckCircle2 className="h-4 w-4 text-blue-600 mt-1 shrink-0" />
                    {item.q}
                  </h3>
                </CardHeader>
                <CardContent className="text-sm text-gray-600">{item.a}</CardContent>
              </Card>
            ))}
          </div>
        </section>

        {/* Related events */}
        <section className="mt-12">
          <h2 className="text-2xl font-bold text-gray-900">Practice Other Science Olympiad Events</h2>
          <div className="mt-4 flex flex-wrap gap-2">
            {related.map((t) => (
              <Link
                key={t}
                href={`/events/${slugifyTopic(t)}`}
                className="rounded-full border bg-white px-4 py-2 text-sm text-gray-700 hover:border-blue-400 hover:text-blue-600 transition-colors"
              >
                {t}
              </Link>
            ))}
            <Link
              href="/events"
              className="rounded-full border bg-white px-4 py-2 text-sm text-gray-700 hover:border-blue-400 hover:text-blue-600 transition-colors"
            >
              All events →
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
