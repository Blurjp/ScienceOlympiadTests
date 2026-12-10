'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Flag, Loader2 } from 'lucide-react';
import {
  MAX_QUESTION_REPORT_COMMENT_LENGTH,
  QUESTION_REPORT_REASON_LABELS,
  QUESTION_REPORT_REASONS,
  type QuestionReportReason,
} from '@/lib/question-reports';

interface ReportQuestionButtonProps {
  questionId: string;
  className?: string;
}

type Outcome = 'sent' | 'duplicate' | 'signin' | null;

/**
 * "Report" on a reviewed question. Opens a small inline form; the report
 * lands in the admin review queue with a snapshot of the question, so it
 * stays readable after the test is edited or deleted. Signed-in only, and
 * one open report per user and question. The server finds the question and
 * its test from the id alone.
 */
export function ReportQuestionButton({ questionId, className }: ReportQuestionButtonProps) {
  const { status: sessionStatus } = useSession();
  const signedIn = sessionStatus === 'authenticated';
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<QuestionReportReason>('wrong-answer');
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const wasSignedIn = useRef(signedIn);
  const latestOutcome = useRef<Outcome>(null);
  const returnFocusToTrigger = useRef(false);

  // The status line to move focus to when it appears: a submitted report,
  // the sign-in prompt, or a form that a lapsed session has just closed
  const focusStatus = outcome ?? (open && sessionStatus === 'unauthenticated' ? true : null);
  const lastFocusStatus = useRef<unknown>(undefined);

  // Swapping the form for a status line would drop focus onto the document
  // body; move it to the line that says what happened instead.
  useEffect(() => {
    if (focusStatus === null) {
      // The line is gone, so the next one to appear is news to the user
      lastFocusStatus.current = null;
      return;
    }
    if (focusStatus === lastFocusStatus.current) return;
    lastFocusStatus.current = focusStatus;
    statusRef.current?.focus();
  }, [focusStatus]);

  // "Sign in to report" is not a dead end: once the session says signed in
  // (another tab, or the link followed), the form is offered again, with
  // focus back on its trigger
  useEffect(() => {
    latestOutcome.current = outcome;
  }, [outcome]);

  useEffect(() => {
    if (signedIn && !wasSignedIn.current && latestOutcome.current === 'signin') {
      setOutcome(null);
      returnFocusToTrigger.current = true;
    }
    wasSignedIn.current = signedIn;
  }, [signedIn]);

  useEffect(() => {
    if (returnFocusToTrigger.current && triggerRef.current) {
      returnFocusToTrigger.current = false;
      triggerRef.current.focus();
    }
  });

  const submit = async () => {
    if (sending) return;
    setSending(true);
    try {
      const response = await fetch('/api/question-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId,
          reason,
          comment: comment.trim() || undefined,
        }),
      });
      if (response.status === 401) {
        setOutcome('signin');
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        window.alert(data.error || 'Could not send the report');
        return;
      }
      setOutcome(data.duplicate ? 'duplicate' : 'sent');
    } catch {
      window.alert('Could not send the report. Please try again.');
    } finally {
      setSending(false);
    }
  };

  // A visitor who is not signed in cannot report, so say so up front rather
  // than letting them fill the form in and discarding it after a 401
  if (sessionStatus === 'unauthenticated' || outcome === 'signin') {
    return (
      <p
        ref={statusRef}
        tabIndex={-1}
        className={`text-sm text-gray-600 ${className ?? ''}`}
        role="status"
      >
        <Link href="/login" className="text-blue-600 hover:underline">Sign in</Link> to report questions.
      </p>
    );
  }

  if (outcome === 'sent' || outcome === 'duplicate') {
    return (
      <p
        ref={statusRef}
        tabIndex={-1}
        className={`text-sm text-gray-600 ${className ?? ''}`}
        role="status"
      >
        {outcome === 'duplicate'
          ? 'You already reported this question — thanks.'
          : 'Thanks — our team will review this question.'}
      </p>
    );
  }

  return (
    <div className={className}>
      <Button
        ref={triggerRef}
        onClick={() => setOpen((value) => !value)}
        // Nothing can be reported until it is known whether the visitor is signed in
        disabled={sessionStatus === 'loading'}
        variant="ghost"
        size="sm"
        aria-expanded={open}
        className="gap-2 text-gray-500 hover:bg-red-50 hover:text-red-700"
      >
        <Flag className="h-4 w-4" />
        Report
      </Button>

      {open && (
        <div className="mt-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-left">
          <Label htmlFor={`report-reason-${questionId}`} className="text-sm">What is wrong?</Label>
          <select
            id={`report-reason-${questionId}`}
            value={reason}
            onChange={(event) => setReason(event.target.value as QuestionReportReason)}
            className="mt-1 flex h-9 w-full rounded-md border border-gray-300 bg-white px-2 py-1 text-sm"
          >
            {QUESTION_REPORT_REASONS.map((value) => (
              <option key={value} value={value}>{QUESTION_REPORT_REASON_LABELS[value]}</option>
            ))}
          </select>

          <Label htmlFor={`report-comment-${questionId}`} className="mt-3 text-sm">
            Details <span className="text-xs text-gray-500">(optional)</span>
          </Label>
          <Textarea
            id={`report-comment-${questionId}`}
            value={comment}
            onChange={(event) =>
              setComment(event.target.value.slice(0, MAX_QUESTION_REPORT_COMMENT_LENGTH))
            }
            rows={2}
            maxLength={MAX_QUESTION_REPORT_COMMENT_LENGTH}
            placeholder="e.g. the key should be B because…"
            className="mt-1 bg-white"
          />

          <div className="mt-2 flex gap-2">
            <Button onClick={submit} disabled={sending} size="sm" className="gap-1.5">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Flag className="h-4 w-4" />}
              Send report
            </Button>
            <Button
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
              disabled={sending}
              variant="ghost"
              size="sm"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
