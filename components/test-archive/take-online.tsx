'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { takeOnlineHref } from '@/lib/drive-archive';
import { buildStartTestHref } from '@/lib/test-archive';

interface Allowance {
  testId: string | null;
  isPro: boolean;
  used: number;
  limit: number;
}
interface Ready {
  testId: string;
  questions?: number;
  scored?: number;
}
interface Problem {
  message: string;
  /** Trying again would give the same result. */
  final?: boolean;
  upgrade?: boolean;
}

/** Turns one archive test into the student's own online test, then starts it. */
export function TakeOnline({
  file,
  testName,
  keyName,
  testUrl,
}: {
  file: string;
  testName: string;
  keyName: string;
  testUrl: string;
}) {
  const { status } = useSession();
  const [allowance, setAllowance] = useState<Allowance | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [ready, setReady] = useState<Ready | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  const loadAllowance = useCallback(async () => {
    setProblem(null);
    try {
      const response = await fetch(`/api/drive-archive/take?file=${encodeURIComponent(file)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setAllowance(data);
      if (data.testId) setReady({ testId: data.testId });
    } catch (error) {
      setProblem({ message: (error instanceof Error && error.message) || 'Something went wrong. Please try again.' });
    }
  }, [file]);

  useEffect(() => {
    if (status === 'authenticated') void loadAllowance();
  }, [status, loadAllowance]);

  const prepare = async () => {
    setPreparing(true);
    setProblem(null);
    try {
      const response = await fetch('/api/drive-archive/take', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file }),
      });
      // A timeout answers with a web page rather than JSON
      const data = await response.json().catch(() => null);
      if (response.ok && data?.testId) setReady(data);
      else {
        setProblem({
          message: data?.error || 'The test could not be prepared this time. Please try again in a minute.',
          final: data?.final,
          upgrade: data?.limitReached,
        });
      }
    } catch {
      setProblem({ message: 'The connection was lost. Please try again: a test that finished is kept for you.' });
    } finally {
      setPreparing(false);
    }
  };

  const left = allowance && !allowance.isPro ? Math.max(allowance.limit - allowance.used, 0) : null;

  return (
    <div className="mt-6 space-y-4">
      <div className="rounded-lg border border-gray-200 bg-white p-6">
        {status === 'loading' ? (
          <p className="text-gray-600">Loading…</p>
        ) : status === 'unauthenticated' ? (
          <>
            <p className="text-gray-700">
              Taking a test online needs a free account, because the test and your score are saved privately to it.
            </p>
            <Link href={`/login?callbackUrl=${encodeURIComponent(takeOnlineHref(file))}`} className={buttonVariants({ className: 'mt-4' })}>
              Sign in to take online
            </Link>
          </>
        ) : ready ? (
          <>
            <p className="font-medium text-gray-900">
              {ready.questions ? `Ready: ${ready.questions} questions, 50 minutes` : 'This test is already in your account'}
            </p>
            {ready.questions !== undefined && ready.scored !== undefined && ready.scored < ready.questions && (
              <p className="mt-1 text-sm text-gray-600">
                {ready.scored} of them are scored. The answer key had no clear answer for the rest.
              </p>
            )}
            <Link href={buildStartTestHref(ready.testId)} className={buttonVariants({ className: 'mt-4' })}>
              Start the test
            </Link>
          </>
        ) : preparing ? (
          <div role="status">
            <p className="flex items-center gap-2 font-medium text-gray-900">
              <Loader2 className="h-5 w-5 animate-spin text-blue-600" aria-hidden="true" />
              Preparing your test…
            </p>
            <p className="mt-1 text-sm text-gray-600">
              AI is reading the test and its answer key. This usually takes under a minute, and longer for a long test.
              The clock starts only when you do.
            </p>
          </div>
        ) : (
          <>
            <p className="text-gray-700">
              AI reads this test and its answer key and sets it up as a timed, scored test. Questions with a picture show
              the original page beside them.
            </p>
            {allowance && !problem?.final && !problem?.upgrade && left !== 0 && (
              <Button type="button" className="mt-4" onClick={prepare}>
                {problem ? 'Try again' : 'Prepare the test'}
              </Button>
            )}
            {left !== null && allowance && (
              <p className="mt-3 text-sm text-gray-600">
                {left} of {allowance.limit} free archive tests left this month. Retaking one you already added is always
                free.
              </p>
            )}
            {(left === 0 || problem?.upgrade) && (
              <Link href="/pricing" className={buttonVariants({ className: 'mt-3' })}>
              See Pro, with no monthly limit
            </Link>
            )}
          </>
        )}
        {problem && !ready && (
          <div role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            <p>{problem.message}</p>
            {!allowance && (
              <Button type="button" variant="outline" size="sm" className="mt-2" onClick={loadAllowance}>
                Try again
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="text-sm text-gray-600">
        <p className="[overflow-wrap:anywhere]">
          Test: {testName}
          <br />
          Answer key: {keyName}
        </p>
        <p className="mt-2">
          AI can misread a question or an answer. The online copy is private to your account and is never published.
        </p>
        <a
          href={testUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1 text-blue-700 underline hover:text-blue-900"
        >
          Open the original test on Google Drive
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}
