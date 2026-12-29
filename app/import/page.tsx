'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Archive,
  ArrowLeft,
  Download,
  Link as LinkIcon,
  Loader2,
  CheckCircle,
  AlertCircle,
  FileText,
  ExternalLink,
  Lock,
  Upload,
} from 'lucide-react';
import Link from 'next/link';
import {
  buildStartTestHref,
  divisionLabel,
  type ArchiveEntry,
} from '@/lib/test-archive';

export default function ImportPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const [url, setUrl] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<{
    success: boolean;
    message: string;
    details?: string;
    questionsFound?: number;
    testId?: string;
    fromCache?: boolean;
  } | null>(null);

  // Test Archive hand-off: /import?scraped=<id> pre-fills the archived
  // file's URL and starts the import as soon as the visitor is signed in.
  const [archiveEntry, setArchiveEntry] = useState<ArchiveEntry | null>(null);
  const archiveAutoStartedRef = useRef(false);

  useEffect(() => {
    const scraped = new URLSearchParams(window.location.search).get('scraped');
    if (!scraped) return;
    let cancelled = false;
    // The URL comes from the server, keyed by id, so the query string is
    // never trusted on its own.
    fetch(`/api/test-archive?mode=entry&id=${encodeURIComponent(scraped)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error('Archive entry not found');
        const data = await response.json();
        return data.entry as ArchiveEntry;
      })
      .then((entry) => {
        if (cancelled) return;
        setArchiveEntry(entry);
        setUrl(entry.url);
      })
      .catch(() => {
        if (cancelled) return;
        setResult({
          success: false,
          message: 'That archive entry could not be found. It may have been removed.',
        });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleImport = async (overrideUrl?: string, scrapedTestId?: number) => {
    const targetUrl = (overrideUrl ?? url).trim();
    if (!targetUrl) return;

    setIsLoading(true);
    setResult(null);

    try {
      const response = await fetch('/api/download-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: targetUrl,
          // Lets the server tag the saved test with the archived file's
          // tournament, division, and season
          ...(scrapedTestId ? { scrapedTestId } : {}),
        }),
      });

      const data = await response.json();

      if (response.ok && data.success) {
        setResult({
          success: true,
          message: data.message || `Successfully imported ${data.questionsFound} questions`,
          questionsFound: data.questionsFound,
          testId: data.test?.id,
          fromCache: data.fromCache,
        });
      } else {
        setResult({
          success: false,
          message: data.error || 'Failed to import test',
          details: data.details,
        });
      }
    } catch (error) {
      setResult({
        success: false,
        message: 'Network error - please check your connection',
      });
    } finally {
      setIsLoading(false);
    }
  };

  // "Take online" from the archive is an explicit request: once the session
  // resolves, run the import without a second click.
  useEffect(() => {
    if (status !== 'authenticated' || !archiveEntry || archiveAutoStartedRef.current) return;
    archiveAutoStartedRef.current = true;
    void handleImport(archiveEntry.url, archiveEntry.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, archiveEntry]);

  // Coming back from sign-in must land on the same archive entry, not the bare form
  const signInHref = archiveEntry
    ? `/api/auth/signin?callbackUrl=${encodeURIComponent(`/import?scraped=${archiveEntry.id}`)}`
    : '/api/auth/signin?callbackUrl=/import';

  const handleStartTest = () => {
    if (!result?.testId) return;
    // An archive import is a test the visitor just asked to take: open it
    router.push(archiveEntry ? buildStartTestHref(result.testId) : '/');
  };

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="mx-auto max-w-2xl px-4">
        {archiveEntry && (
          <div className="mb-6 flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900">
            <Archive className="mt-0.5 h-5 w-5 shrink-0 text-blue-700" />
            <div>
              <p className="font-medium">
                From the test archive
                {archiveEntry.tournament ? `: ${archiveEntry.tournament}` : ''}
                {archiveEntry.year ? ` ${archiveEntry.year}` : ''}
              </p>
              <p className="text-blue-700">
                {[archiveEntry.title || archiveEntry.topic, divisionLabel(archiveEntry.division)]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              <p className="mt-1 text-blue-700">
                The PDF is turned into a private, timed practice test. It is not added to the public library.
              </p>
            </div>
          </div>
        )}
        <div className="mb-6">
          <Link href="/">
            <Button variant="ghost" className="mb-4">
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to Home
            </Button>
          </Link>
          <h1 className="text-3xl font-bold text-gray-900">
            Turn Past Exam PDFs into Practice Tests
          </h1>
          <p className="mt-2 text-gray-600">
            Practice with the exams you already have: import a past Science
            Olympiad test PDF and every question becomes an interactive, timed
            test with instant scoring.
          </p>
        </div>

        {/* The landing explainer is the SSR default so crawlers (and
            anonymous visitors) get real content in the served HTML; the
            import form only appears once the session resolves as
            authenticated (the API rejects anonymous imports anyway). */}
        {status !== 'authenticated' ? (
          <>
            <Card className="mb-6">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Upload className="h-5 w-5" />
                  How PDF import works
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ol className="list-decimal space-y-2 pl-5 text-gray-700">
                  <li>Find a past test PDF on your computer or a Google Drive link (e.g. from a test exchange).</li>
                  <li>Sign in and paste the link, or upload the file from the PDF parser.</li>
                  <li>We extract every question into a timed, scored practice test.</li>
                  <li>Your scores and history are saved to your account automatically.</li>
                </ol>
              </CardContent>
            </Card>

            <Card className="mb-6">
              <CardContent className="flex items-start gap-3 pt-6">
                <Lock className="mt-0.5 h-5 w-5 text-emerald-700" />
                <div>
                  <p className="font-medium text-gray-900">Your imports stay private</p>
                  <p className="mt-1 text-sm text-gray-600">
                    Imported exams are copyright their authors, so they are never
                    published to the public library — only you can practice them
                    and see your results.
                  </p>
                </div>
              </CardContent>
            </Card>

            <div className="flex flex-wrap gap-3">
              <Button onClick={() => router.push(signInHref)}>
                {archiveEntry ? 'Sign in to take this test' : 'Sign in to import a test'}
              </Button>
              <Link href="/pdf-parser">
                <Button variant="outline" className="gap-2">
                  <FileText className="h-4 w-4" />
                  Try the PDF parser first
                </Button>
              </Link>
            </div>
          </>
        ) : (
          <>
            <div className="mb-6 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">
              <span className="font-medium text-gray-900">Signed in</span> — paste
              a PDF URL below. Imports stay private to your account.
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Download className="h-5 w-5" />
                  PDF URL
                </CardTitle>
                <CardDescription>
                  Enter the URL of a publicly accessible Science Olympiad test PDF. Google Drive links are supported!
                </CardDescription>
              </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <Label htmlFor="url" className="sr-only">PDF URL</Label>
              <div className="flex gap-2">
                <Input
                  id="url"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://drive.google.com/file/d/.../view or any PDF URL"
                  onKeyPress={(e) => e.key === 'Enter' && handleImport()}
                  disabled={isLoading}
                  className="flex-1"
                />
                <Button
                  onClick={() => handleImport()}
                  disabled={!url.trim() || isLoading}
                  className="gap-2"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Parsing...
                    </>
                  ) : (
                    <>
                      <FileText className="h-4 w-4" />
                      Import
                    </>
                  )}
                </Button>
              </div>
            </div>

            {/* Loading state */}
            {isLoading && (
              <div className="p-4 bg-blue-50 rounded-lg border border-blue-200">
                <div className="flex items-center gap-3">
                  <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
                  <div>
                    <p className="font-medium text-blue-900">Processing PDF...</p>
                    <p className="text-sm text-blue-700">
                      Downloading and extracting questions using AI. This may take a moment.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Result */}
            {result && (
              <div
                className={`p-4 rounded-lg border ${
                  result.success
                    ? 'bg-green-50 border-green-200'
                    : 'bg-red-50 border-red-200'
                }`}
              >
                <div className="flex items-start gap-3">
                  {result.success ? (
                    <CheckCircle className="h-5 w-5 text-green-600 mt-0.5" />
                  ) : (
                    <AlertCircle className="h-5 w-5 text-red-600 mt-0.5" />
                  )}
                  <div className="flex-1">
                    <p className={`font-medium ${result.success ? 'text-green-900' : 'text-red-900'}`}>
                      {result.success ? 'Import Successful!' : 'Import Failed'}
                    </p>
                    <p className={`text-sm ${result.success ? 'text-green-700' : 'text-red-700'}`}>
                      {result.message}
                    </p>
                    {result.details && !result.success && (
                      <p className="text-xs text-red-600 mt-1">
                        Details: {result.details}
                      </p>
                    )}
                    {result.fromCache && (
                      <p className="text-xs text-green-600 mt-1">
                        ✓ Loaded from cache (previously parsed)
                      </p>
                    )}
                    {result.success && (
                      <Button
                        onClick={handleStartTest}
                        className="mt-3 gap-2"
                        size="sm"
                      >
                        {archiveEntry ? 'Start test' : 'Go to Tests'}
                        <ExternalLink className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Info box */}
            <div className="p-4 bg-gray-50 rounded-lg border border-gray-200">
              <p className="text-sm font-medium text-gray-700 mb-2">How it works:</p>
              <ul className="text-sm text-gray-600 space-y-1">
                <li className="flex items-start gap-2">
                  <span className="text-gray-400">1.</span>
                  <span>We download the PDF from the URL you provide</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-gray-400">2.</span>
                  <span>AI extracts questions, answers, and metadata</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-gray-400">3.</span>
                  <span>The test is saved and ready to practice</span>
                </li>
              </ul>
              <div className="mt-3 pt-3 border-t border-gray-200">
                <p className="text-xs font-medium text-gray-600 mb-1">Supported URL formats:</p>
                <ul className="text-xs text-gray-500 space-y-0.5">
                  <li>• Direct PDF links (https://example.com/test.pdf)</li>
                  <li>• Google Drive sharing links (must be set to &quot;Anyone with link can view&quot;)</li>
                </ul>
              </div>
            </div>

            {/* URL display */}
            {url && (
              <div className="flex items-center gap-2 text-sm text-gray-500">
                <LinkIcon className="h-4 w-4" />
                <span className="truncate">{url}</span>
              </div>
            )}
          </CardContent>
        </Card>
          </>
        )}
      </div>
    </div>
  );
}
