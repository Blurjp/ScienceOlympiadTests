'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Flag, Loader2 } from 'lucide-react';

interface ReportQuestionButtonProps {
  testId: string;
  questionId: string;
  className?: string;
}

const REASONS = [
  { value: 'wrong-answer', label: 'The answer key is wrong' },
  { value: 'unclear', label: 'The question is unclear or ambiguous' },
  { value: 'typo', label: 'Typo or formatting problem' },
  { value: 'other', label: 'Something else' },
] as const;

type Reason = (typeof REASONS)[number]['value'];

/**
 * "Report" on a reviewed question. Opens a small inline form; the report
 * lands in the admin review queue with a snapshot of the question, so it
 * stays readable after the test is edited or deleted. Signed-in only, and
 * one open report per user and question.
 */
export function ReportQuestionButton({ testId, questionId, className }: ReportQuestionButtonProps) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Reason>('wrong-answer');
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<'sent' | 'duplicate' | 'signin' | null>(null);

  const submit = async () => {
    if (sending) return;
    setSending(true);
    try {
      const response = await fetch('/api/question-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          testId,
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

  if (outcome === 'sent' || outcome === 'duplicate') {
    return (
      <p className={`text-sm text-gray-600 ${className ?? ''}`} role="status">
        {outcome === 'duplicate'
          ? 'You already reported this question — thanks.'
          : 'Thanks — our team will review this question.'}
      </p>
    );
  }

  if (outcome === 'signin') {
    return (
      <p className={`text-sm text-gray-600 ${className ?? ''}`} role="status">
        <Link href="/login" className="text-blue-600 hover:underline">Sign in</Link> to report questions.
      </p>
    );
  }

  return (
    <div className={className}>
      <Button
        onClick={() => setOpen((value) => !value)}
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
            onChange={(event) => setReason(event.target.value as Reason)}
            className="mt-1 flex h-9 w-full rounded-md border border-gray-300 bg-white px-2 py-1 text-sm"
          >
            {REASONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>

          <Label htmlFor={`report-comment-${questionId}`} className="mt-3 text-sm">
            Details <span className="text-xs text-gray-500">(optional)</span>
          </Label>
          <Textarea
            id={`report-comment-${questionId}`}
            value={comment}
            onChange={(event) => setComment(event.target.value.slice(0, 1000))}
            rows={2}
            maxLength={1000}
            placeholder="e.g. the key should be B because…"
            className="mt-1 bg-white"
          />

          <div className="mt-2 flex gap-2">
            <Button onClick={submit} disabled={sending} size="sm" className="gap-1.5">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Flag className="h-4 w-4" />}
              Send report
            </Button>
            <Button onClick={() => setOpen(false)} disabled={sending} variant="ghost" size="sm">
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
