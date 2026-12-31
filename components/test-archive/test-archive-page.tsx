'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Archive, FolderOpen } from 'lucide-react';
import type { ScrapedArchiveFacets } from '@/lib/test-archive';
import { useUrlState } from '@/lib/use-url-state';
import { DriveArchivePanel } from './drive-archive-panel';
import { PdfArchivePanel } from './pdf-archive-panel';

type Tab = 'tournaments' | 'older';

// Real tournament tests only. The AI-generated library is on the home page:
// listed here, it read as past exams.
const TABS: { id: Tab; label: string; hint: string; icon: typeof Archive }[] = [
  { id: 'tournaments', label: 'Tournament tests', hint: 'Tests and keys on Google Drive', icon: FolderOpen },
  { id: 'older', label: 'Older PDF archive', hint: 'Files on scioly.org', icon: Archive },
];

export function TestArchivePage({ initialFacets }: { initialFacets: ScrapedArchiveFacets | null }) {
  const [tab, setTab] = useUrlState<Tab>('tab', 'tournaments', (v) => TABS.some((t) => t.id === v));
  // Each panel fetches on mount, so a tab only loads once it is opened; after
  // that it stays mounted so its filters survive switching back and forth.
  const [visited, setVisited] = useState<Tab[]>([tab]);

  const selectTab = (next: Tab) => {
    setTab(next);
    setVisited((v) => (v.includes(next) ? v : [...v, next]));
  };

  return (
    <div>
      <div role="tablist" aria-label="Test archive views" className="flex flex-wrap gap-1 border-b border-gray-200">
        {TABS.map(({ id, label, hint, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`archive-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`archive-panel-${id}`}
            onClick={() => selectTab(id)}
            className={`-mb-px flex items-center gap-2 border-b-2 px-2 py-2.5 text-sm font-medium transition-colors sm:px-4 ${
              tab === id ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {label}
            <span className="hidden text-xs font-normal text-gray-400 lg:inline">{hint}</span>
          </button>
        ))}
      </div>

      {TABS.map(({ id }) => (
        <div
          key={id}
          role="tabpanel"
          id={`archive-panel-${id}`}
          aria-labelledby={`archive-tab-${id}`}
          hidden={tab !== id}
          className="pt-6"
        >
          {visited.includes(id) &&
            (id === 'tournaments' ? <DriveArchivePanel /> : <PdfArchivePanel initialFacets={initialFacets} />)}
        </div>
      ))}

      <p className="mt-6 text-sm text-gray-600">
        Want a timed, scored test instead?{' '}
        <Link href="/" className="text-blue-700 underline hover:text-blue-900">
          Take an AI-generated practice test
        </Link>
        .
      </p>
    </div>
  );
}
