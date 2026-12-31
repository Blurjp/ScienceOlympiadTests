'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ArrowLeft, ExternalLink, Play, Upload } from 'lucide-react';
import {
  TEST_TYPE_GROUP_LABELS,
  TEST_TYPE_LABELS,
  archiveFileName,
  hasDivisionFilter,
  hasYearFilter,
  importModeFor,
  isImportableEntry,
  takeOnlineHref,
  type ArchiveEntry,
  type ArchiveFileType,
  type ScrapedArchiveFacets,
  type ScrapedEventGroup,
} from '@/lib/test-archive';
import { useUrlState } from '@/lib/use-url-state';
import { DivisionPills, SearchInput, SelectField, type DivisionFilter } from './archive-filters';

type TypeFilter = 'all' | ArchiveFileType;

// Listed in the order students want them: the test first, then its key
const TYPE_ORDER: ArchiveFileType[] = ['test', 'unknown', 'key', 'answer_sheet'];

const TYPE_FILTERS: { value: TypeFilter; label: string }[] = [
  { value: 'all', label: 'All files' },
  { value: 'test', label: 'Tests' },
  { value: 'key', label: 'Answer keys' },
  { value: 'answer_sheet', label: 'Answer sheets' },
  { value: 'unknown', label: 'Other' },
];

/** The link text is often a bare "Test" or "Key". It is only worth showing
 * when it says something the file name does not. */
function supplementaryTitle(entry: ArchiveEntry, fileName: string): string | null {
  const title = (entry.title || '').trim();
  if (!title) return null;
  return fileName.toLowerCase().includes(title.toLowerCase()) ? null : title;
}

export function PdfArchivePanel({ initialFacets }: { initialFacets: ScrapedArchiveFacets | null }) {
  const [facets, setFacets] = useState<ScrapedArchiveFacets | null>(initialFacets);
  const [events, setEvents] = useState<ScrapedEventGroup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const signedOut = useSession().status === 'unauthenticated';
  const [searchInput, setSearchInput] = useUrlState<string>('pdfq', '');
  const [debouncedSearch, setDebouncedSearch] = useState(searchInput.trim());
  // Season and division filters only appear once enough archived files
  // record them (see hasYearFilter / hasDivisionFilter)
  const [year, setYear] = useUrlState<string>('pdfseason', '');
  const [division, setDivision] = useUrlState<DivisionFilter>('pdfdivision', 'all', (v) => v === 'B' || v === 'C');

  const [selected, setSelected] = useState<ScrapedEventGroup | null>(null);
  const [openTopic, setOpenTopic] = useUrlState<string>('pdfevent', '');
  // Read once the event grid has loaded, without reloading it on each change
  const openTopicRef = useRef(openTopic);
  const openEvent = (group: ScrapedEventGroup | null) => {
    setSelected(group);
    openTopicRef.current = group?.topic ?? '';
    setOpenTopic(openTopicRef.current);
  };
  const [entries, setEntries] = useState<ArchiveEntry[]>([]);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [entriesError, setEntriesError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');

  const eventsRequestId = useRef(0);
  const entriesRequestId = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput.trim()), 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (initialFacets) return;
    let cancelled = false;
    fetch('/api/test-archive?mode=facets')
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('failed'))))
      .then((data) => {
        if (!cancelled) setFacets(data.facets as ScrapedArchiveFacets);
      })
      .catch(() => {
        // The header simply stays without counts
      });
    return () => {
      cancelled = true;
    };
  }, [initialFacets]);

  // Event grid. A search narrows it to the events with matching files.
  useEffect(() => {
    const current = ++eventsRequestId.current;
    setIsLoading(true);
    setError(null);
    // A new filter means the open event may no longer be in the grid
    setSelected(null);
    setEntries([]);

    const params = new URLSearchParams();
    params.set('mode', 'events');
    if (debouncedSearch) params.set('search', debouncedSearch);
    if (year) params.set('year', year);
    if (division !== 'all') params.set('division', division);

    fetch(`/api/test-archive?${params.toString()}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Failed to load the archive');
        return data.events as ScrapedEventGroup[];
      })
      .then((rows) => {
        if (current !== eventsRequestId.current) return;
        setEvents(rows);
        // Reopen the event the address names, if it still has files
        setSelected(rows.find((row) => row.topic === openTopicRef.current) ?? null);
      })
      .catch((e: Error) => {
        if (current !== eventsRequestId.current) return;
        setError(e.message);
        setEvents([]);
      })
      .finally(() => {
        if (current === eventsRequestId.current) setIsLoading(false);
      });
  }, [debouncedSearch, year, division, reloadKey]);

  // Files inside the open event
  useEffect(() => {
    if (!selected) return;
    const current = ++entriesRequestId.current;
    setEntriesLoading(true);
    setEntriesError(null);
    setTypeFilter('all');

    const params = new URLSearchParams();
    params.set('mode', 'entries');
    params.set('topic', selected.topic);
    if (debouncedSearch) params.set('search', debouncedSearch);
    if (year) params.set('year', year);
    if (division !== 'all') params.set('division', division);

    fetch(`/api/test-archive?${params.toString()}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Failed to load these files');
        return data.entries as ArchiveEntry[];
      })
      .then((rows) => {
        if (current !== entriesRequestId.current) return;
        setEntries(rows);
      })
      .catch((e: Error) => {
        if (current !== entriesRequestId.current) return;
        setEntriesError(e.message);
        setEntries([]);
      })
      .finally(() => {
        if (current === entriesRequestId.current) setEntriesLoading(false);
      });
  }, [selected, debouncedSearch, year, division]);

  const fileTotal = events.reduce((sum, event) => sum + event.total, 0);
  const showYearFilter = hasYearFilter(facets);
  const showDivisionFilter = hasDivisionFilter(facets);
  const hasFilters = debouncedSearch !== '' || year !== '' || division !== 'all';
  const clearFilters = () => {
    setSearchInput('');
    setYear('');
    setDivision('all');
  };
  const countsByType = entries.reduce<Record<string, number>>((acc, entry) => {
    acc[entry.testType] = (acc[entry.testType] || 0) + 1;
    return acc;
  }, {});
  const visibleEntries = typeFilter === 'all' ? entries : entries.filter((e) => e.testType === typeFilter);
  const groupedEntries = TYPE_ORDER.map((type) => ({
    type,
    label: TEST_TYPE_GROUP_LABELS[type],
    items: visibleEntries.filter((e) => e.testType === type),
  })).filter((group) => group.items.length > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <SearchInput
          label="Search archived files"
          value={searchInput}
          onChange={setSearchInput}
          placeholder={
            facets && facets.total > 0
              ? `Search ${facets.total.toLocaleString()} files by event, tournament, or file name…`
              : 'Search by event, tournament, or file name…'
          }
        />
        {showYearFilter && (
          <SelectField
            label="Season"
            value={year}
            onChange={setYear}
            options={[
              { value: '', label: 'All seasons' },
              ...(facets?.years ?? []).map((y) => ({ value: String(y.year), label: String(y.year) })),
            ]}
            className="max-w-[150px]"
          />
        )}
        {hasFilters && (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </div>
      {showDivisionFilter && (
        <DivisionPills
          value={division}
          onChange={setDivision}
          available={(facets?.divisions ?? []).map((d) => d.division)}
        />
      )}

      {selected ? (
        <div className="space-y-4">
          <Button type="button" variant="ghost" size="sm" className="gap-1" onClick={() => openEvent(null)}>
            <ArrowLeft className="h-4 w-4" />
            All events
          </Button>

          <div className="rounded-lg border border-gray-200 bg-white p-5">
            <h2 className="text-xl font-semibold text-gray-900">{selected.topic}</h2>
            <p className="mt-1 text-sm text-gray-600">
              {selected.tests} {selected.tests === 1 ? 'test' : 'tests'} · {selected.keys}{' '}
              {selected.keys === 1 ? 'answer key' : 'answer keys'} · {selected.total}{' '}
              {selected.total === 1 ? 'file' : 'files'}
            </p>
          </div>

          <div role="group" aria-label="Filter by file type" className="flex flex-wrap gap-2">
            {TYPE_FILTERS.map(({ value, label }) => {
              const count = value === 'all' ? entries.length : countsByType[value] || 0;
              if (value !== 'all' && count === 0) return null;
              const active = typeFilter === value;
              return (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={active ? 'default' : 'outline'}
                  aria-pressed={active}
                  onClick={() => setTypeFilter(value)}
                >
                  {label}
                  <span className={`ml-1.5 text-xs ${active ? 'text-blue-100' : 'text-gray-400'}`}>{count}</span>
                </Button>
              );
            })}
          </div>

          <p className="text-sm text-gray-500" aria-live="polite">
            {entriesLoading ? 'Loading files…' : `${visibleEntries.length} of ${selected.total} files`}
          </p>

          {entriesError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              <p>{entriesError}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() => setSelected({ ...selected })}
              >
                Try again
              </Button>
            </div>
          )}

          {!entriesError && !entriesLoading && visibleEntries.length === 0 && (
            <div className="rounded-lg border border-gray-200 bg-white p-8 text-center">
              <p className="font-medium text-gray-900">No files in this event match.</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => {
                  setTypeFilter('all');
                  setSearchInput('');
                }}
              >
                Clear filters
              </Button>
            </div>
          )}

          {signedOut && entries.some(isImportableEntry) && (
            <p className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
              Opening a PDF is free with no account. Taking one online needs a free account, because the test
              and your score are saved privately to it. You sign in with Google and come back to that test.
            </p>
          )}

          <div className="space-y-6">
            {groupedEntries.map((group) => (
              <section key={group.type} aria-labelledby={`archive-type-${group.type}`}>
                <h3
                  id={`archive-type-${group.type}`}
                  className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500"
                >
                  {group.label}
                </h3>
                <ul className="space-y-3">
                  {group.items.map((entry) => {
                    const fileName = archiveFileName(entry);
                    const title = supplementaryTitle(entry, fileName);
                    const upload = importModeFor(entry.url) === 'upload';
                    return (
                      <li
                        key={entry.id}
                        className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-gray-900" title={fileName}>
                            {fileName}
                          </p>
                          {title && <p className="truncate text-sm text-gray-600">{title}</p>}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <Badge variant={entry.testType === 'test' ? 'default' : 'outline'}>
                            {TEST_TYPE_LABELS[entry.testType] ?? entry.testType}
                          </Badge>
                          <a href={entry.url} target="_blank" rel="noopener noreferrer">
                            <Button type="button" variant="outline" size="sm" className="gap-2">
                              <ExternalLink className="h-4 w-4" />
                              Open PDF
                            </Button>
                          </a>
                          {isImportableEntry(entry) && (
                            <Link
                              href={
                                signedOut
                                  ? `/login?callbackUrl=${encodeURIComponent(takeOnlineHref(entry))}`
                                  : takeOnlineHref(entry)
                              }
                            >
                              <Button type="button" size="sm" className="gap-2">
                                {upload ? <Upload className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                                {signedOut ? 'Sign in to take online' : 'Take online'}
                              </Button>
                            </Link>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        </div>
      ) : (
        <>
          <p className="text-sm text-gray-500" aria-live="polite">
            {isLoading
              ? 'Loading events…'
              : `${events.length} ${events.length === 1 ? 'event' : 'events'} · ${fileTotal.toLocaleString()} ${fileTotal === 1 ? 'file' : 'files'}`}
          </p>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              <p>{error}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() => setReloadKey((k) => k + 1)}
              >
                Try again
              </Button>
            </div>
          )}

          {!error && !isLoading && events.length === 0 && (
            <div className="rounded-lg border border-gray-200 bg-white p-8 text-center">
              <p className="font-medium text-gray-900">
                {hasFilters ? 'No archived files match these filters.' : 'The PDF archive is empty right now.'}
              </p>
              <p className="mt-1 text-sm text-gray-600">
                {hasFilters
                  ? 'Try a shorter search, or a different season or division.'
                  : 'Past tests are still available through the community archives on the resources page.'}
              </p>
              {hasFilters ? (
                <Button type="button" variant="outline" size="sm" className="mt-3" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : (
                <Link href="/resources" className="mt-3 inline-block">
                  <Button type="button" variant="outline" size="sm">
                    Browse past test resources
                  </Button>
                </Link>
              )}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {events.map((event) => (
              <button
                key={event.topic}
                type="button"
                onClick={() => openEvent(event)}
                className="w-full rounded-lg border border-gray-200 bg-white p-4 text-left transition-colors hover:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-200"
              >
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 truncate font-semibold text-gray-900">{event.topic}</p>
                  <Badge variant="outline">{event.total}</Badge>
                </div>
                <p className="mt-1 text-sm text-gray-600">
                  {event.tests} {event.tests === 1 ? 'test' : 'tests'} · {event.keys}{' '}
                  {event.keys === 1 ? 'key' : 'keys'}
                </p>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
