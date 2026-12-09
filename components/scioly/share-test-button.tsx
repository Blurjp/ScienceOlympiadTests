'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Copy, Link2, Loader2, Unlink } from 'lucide-react';

interface ShareTestButtonProps {
  /** Stored test id. Only its owner can create or revoke a link. */
  testId: string;
  label?: string;
  variant?: 'default' | 'outline' | 'secondary' | 'ghost';
  size?: 'default' | 'sm' | 'lg';
  className?: string;
  disabled?: boolean;
}

/** Clipboard with a fallback for browsers that withhold the permission. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    window.prompt('Copy this link:', text);
    return false;
  }
}

/**
 * "Share" action for a test the user owns.
 *
 * Creates a link that lets anyone take the test without it appearing in the
 * public library, and copies it to the clipboard. Creating it again returns
 * the same link, so the button is safe to press repeatedly. After a link
 * exists it can be copied again or revoked; a revoked link stops working at
 * once. Answers and scores always stay with whoever takes the test.
 */
export function ShareTestButton({
  testId,
  label = 'Share',
  variant = 'outline',
  size = 'sm',
  className,
  disabled,
}: ShareTestButtonProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const flashCopied = () => {
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const share = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/tests/${encodeURIComponent(testId)}/share`, {
        method: 'POST',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.url) {
        window.alert(data.error || 'Could not create a share link');
        return;
      }
      setUrl(data.url as string);
      if (await copyText(data.url as string)) flashCopied();
    } catch {
      window.alert('Could not create a share link. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const copyAgain = async () => {
    if (url && (await copyText(url))) flashCopied();
  };

  const revoke = async () => {
    if (busy || !url) return;
    if (!window.confirm('Revoke this link? Anyone holding it will no longer be able to open the test.')) {
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/tests/${encodeURIComponent(testId)}/share`, {
        method: 'DELETE',
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        window.alert(data.error || 'Could not revoke the link');
        return;
      }
      setUrl(null);
      setCopied(false);
    } catch {
      window.alert('Could not revoke the link. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  if (url) {
    return (
      <span className={`flex flex-1 items-center gap-1 ${className ?? ''}`}>
        <Button onClick={copyAgain} variant={variant} size={size} className="flex-1 gap-1.5">
          <Copy className="h-4 w-4" />
          {copied ? 'Copied' : 'Copy link'}
        </Button>
        <Button
          onClick={revoke}
          disabled={busy}
          variant="ghost"
          size={size}
          aria-label="Revoke share link"
          title="Revoke share link"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Unlink className="h-4 w-4" />}
        </Button>
      </span>
    );
  }

  return (
    <Button
      onClick={share}
      disabled={disabled || busy}
      variant={variant}
      size={size}
      className={`gap-1.5 ${className ?? ''}`}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
      {label}
    </Button>
  );
}
