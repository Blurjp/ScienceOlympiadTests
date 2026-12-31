'use client';

import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileImage, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { QuestionSource } from '@/lib/types';

const pageUrl = (file: string, page: number) =>
  `/api/drive-archive/page?file=${encodeURIComponent(file)}&page=${page}`;

function PageImage({ src, label }: { src: string; label: string }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const url = attempt ? `${src}&retry=${attempt}` : src;

  if (state === 'failed') {
    return (
      <div className="p-6 text-center text-sm text-gray-600">
        <p>This page could not be loaded.</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2"
          onClick={() => {
            setState('loading');
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  return (
    <div className="relative min-h-[12rem]">
      {state === 'loading' && (
        <p role="status" className="absolute inset-x-0 top-16 flex items-center justify-center gap-2 text-sm text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Loading the page…
        </p>
      )}
      <a href={url} target="_blank" rel="noopener noreferrer" title="Open full size in a new tab">
        {/* Drawn on request by our own route, so next/image has nothing to add */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt={label}
          onLoad={() => setState('ready')}
          onError={() => setState('failed')}
          className={`w-full ${state === 'ready' ? '' : 'opacity-0'}`}
        />
      </a>
    </div>
  );
}

/**
 * The page a converted question is printed on, for its pictures and for
 * checking the AI's reading. Open from the start when the question needs one.
 */
export function OriginalPage({ source, defaultOpen }: { source: QuestionSource; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen ?? Boolean(source.figure));
  // A picture question reads its picture from the image sheet, when there is one
  const needsSheet = Boolean(source.figure && source.images);
  const [showImages, setShowImages] = useState(needsSheet);
  const [page, setPage] = useState(source.page);
  const [imagePage, setImagePage] = useState(1);

  // The next question is often on the same page; then nothing moves
  useEffect(() => {
    setPage(source.page);
    setShowImages(needsSheet);
    if (source.figure && defaultOpen === undefined) setOpen(true);
  }, [source.file, source.page, source.figure, needsSheet, defaultOpen]);

  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" className="gap-2" onClick={() => setOpen(true)}>
        <FileImage className="h-4 w-4" aria-hidden="true" />
        Show the original page
      </Button>
    );
  }

  const images = showImages ? source.images : undefined;
  const file = images?.file ?? source.file;
  const count = images?.pages ?? source.pages;
  const current = images ? imagePage : page;
  const turn = images ? setImagePage : setPage;
  const name = images ? 'Image sheet' : 'Original test';

  return (
    <section aria-label="Original page" className="overflow-hidden rounded-lg border border-gray-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 p-2">
        {source.images && (
          <div className="flex gap-1">
            {[false, true].map((value) => (
              <Button
                key={String(value)}
                type="button"
                size="sm"
                variant={showImages === value ? 'default' : 'ghost'}
                aria-pressed={showImages === value}
                onClick={() => setShowImages(value)}
              >
                {value ? 'Image sheet' : 'Test'}
              </Button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-1 text-sm text-gray-600">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Previous page"
            disabled={current <= 1}
            onClick={() => turn(current - 1)}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          Page {current} of {count}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Next page"
            disabled={current >= count}
            onClick={() => turn(current + 1)}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => setOpen(false)}>
          Hide
        </Button>
      </div>
      <PageImage key={`${file}-${current}`} src={pageUrl(file, current)} label={`${name}, page ${current}`} />
    </section>
  );
}
