'use client';

import { useState } from 'react';
import { Archive, Play } from 'lucide-react';
import type { OnlineTestFacets, ScrapedArchiveFacets } from '@/lib/test-archive';
import { OnlineTestsPanel } from './online-tests-panel';
import { PdfArchivePanel } from './pdf-archive-panel';

type Tab = 'online' | 'pdf';

const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: 'online', label: 'Take online', hint: 'Interactive, timed, scored' },
  { id: 'pdf', label: 'PDF archive', hint: 'Original tests and keys' },
];

export function TestArchivePage({
  initialFacets,
}: {
  initialFacets: { online: OnlineTestFacets | null; pdf: ScrapedArchiveFacets | null };
}) {
  const [tab, setTab] = useState<Tab>('online');
  // Each panel fetches on mount, so the PDF tab only loads once it is opened;
  // after that it stays mounted so its filters survive switching back and forth.
  const [visited, setVisited] = useState<Record<Tab, boolean>>({ online: true, pdf: false });

  const selectTab = (next: Tab) => {
    setTab(next);
    setVisited((v) => (v[next] ? v : { ...v, [next]: true }));
  };

  return (
    <div>
      <div role="tablist" aria-label="Test archive views" className="flex gap-1 border-b border-gray-200">
        {TABS.map(({ id, label, hint }) => {
          const Icon = id === 'online' ? Play : Archive;
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`archive-tab-${id}`}
              aria-selected={active}
              aria-controls={`archive-panel-${id}`}
              onClick={() => selectTab(id)}
              className={`-mb-px flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                active
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {label}
              <span className="hidden text-xs font-normal text-gray-400 sm:inline">{hint}</span>
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id="archive-panel-online"
        aria-labelledby="archive-tab-online"
        hidden={tab !== 'online'}
        className="pt-6"
      >
        <OnlineTestsPanel initialFacets={initialFacets.online} />
      </div>

      <div
        role="tabpanel"
        id="archive-panel-pdf"
        aria-labelledby="archive-tab-pdf"
        hidden={tab !== 'pdf'}
        className="pt-6"
      >
        {visited.pdf && <PdfArchivePanel initialFacets={initialFacets.pdf} />}
      </div>
    </div>
  );
}
