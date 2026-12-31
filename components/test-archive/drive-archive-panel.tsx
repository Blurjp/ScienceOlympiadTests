'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChevronRight, ExternalLink, FolderOpen } from 'lucide-react';
import {
  DRIVE_TYPE_LABELS,
  matchesDivision,
  seasonLabel,
  takeOnlineHref,
  tournamentTitle,
  type DriveEventFiles,
  type DriveTournamentSummary,
} from '@/lib/drive-archive';
import { divisionLabel } from '@/lib/test-archive';
import { useUrlState } from '@/lib/use-url-state';
import { DivisionPills, SearchInput, SelectField, type DivisionFilter } from './archive-filters';

const PAGE_SIZE = 40;

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Failed to load the archive');
  return data as T;
}

function EventFiles({ groups }: { groups: DriveEventFiles[] }) {
  return (
    <ul className="divide-y divide-gray-100">
      {groups.map((group) => (
        <li key={`${group.event}-${group.division}`} className="py-3 sm:flex sm:gap-4">
          <p className="font-medium text-gray-900 sm:w-56 sm:shrink-0">
            {group.event}
            {group.division && (
              <span className="ml-2 text-xs font-normal text-gray-500">{divisionLabel(group.division)}</span>
            )}
          </p>
          <ul className="mt-1 min-w-0 flex-1 space-y-1.5 sm:mt-0">
            {group.files.map((file) => (
              <li key={file.url} className="flex items-start gap-2 text-sm">
                <Badge variant={file.type === 'test' ? 'default' : 'outline'} className="shrink-0">
                  {DRIVE_TYPE_LABELS[file.type]}
                </Badge>
                <a
                  href={file.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="relative min-w-0 text-blue-700 [overflow-wrap:anywhere] hover:underline"
                >
                  {file.name}
                  <ExternalLink className="ml-1 inline h-3 w-3" aria-hidden="true" />
                  <span className="sr-only"> (opens Google Drive)</span>
                </a>
                {file.onlineId && (
                  <Link
                    href={takeOnlineHref(file.onlineId)}
                    prefetch={false}
                    aria-label={`Take online: ${file.name}`}
                    className="ml-auto shrink-0 rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    Take online
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function TournamentRow({
  tournament,
  division,
  eventGroups,
}: {
  tournament: DriveTournamentSummary;
  division: DivisionFilter;
  /** Set while an event is chosen: only its files, shown without expanding. */
  eventGroups: DriveEventFiles[] | null;
}) {
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<DriveEventFiles[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const title = tournamentTitle(tournament.name);
  const expandable = tournament.files > 0 && !eventGroups;
  const panelId = `drive-tournament-${tournament.id}`;

  useEffect(() => {
    if (!open || !expandable) return;
    let cancelled = false;
    setGroups(null);
    setError(null);
    const params = new URLSearchParams({ tournament: tournament.id });
    if (division !== 'all') params.set('division', division);
    getJson<{ events: DriveEventFiles[] }>(`/api/drive-archive?${params}`)
      .then((data) => !cancelled && setGroups(data.events))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [open, expandable, tournament.id, division, attempt]);

  const details = (
    <span className="min-w-0">
      <span className="block font-semibold text-gray-900">{title}</span>
      <span className="block text-sm text-gray-600">
        {[
          divisionLabel(tournament.division),
          tournament.files > 0
            ? `${tournament.events.length} ${tournament.events.length === 1 ? 'event' : 'events'} · ${tournament.files} files`
            : 'Open the tournament’s page to see its files',
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </span>
  );

  return (
    <li className="rounded-lg border border-gray-200 bg-white">
      <div className="flex items-center justify-between gap-3 p-4">
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-3 rounded text-left focus:outline-none focus:ring-2 focus:ring-blue-200"
          >
            <ChevronRight
              className={`h-5 w-5 shrink-0 text-gray-400 transition-transform ${open ? 'rotate-90' : ''}`}
              aria-hidden="true"
            />
            {details}
          </button>
        ) : (
          details
        )}
        <a
          href={tournament.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open the source folder for ${tournament.name}`}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:border-blue-400 hover:text-blue-700"
        >
          <FolderOpen className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Folder</span>
        </a>
      </div>
      {eventGroups && (
        <div className="border-t border-gray-100 px-4">
          <EventFiles groups={eventGroups} />
        </div>
      )}
      {expandable && open && (
        <div id={panelId} className="border-t border-gray-100 px-4">
          {error ? (
            <div className="py-3 text-sm text-red-800">
              {error}{' '}
              <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            </div>
          ) : groups ? (
            <EventFiles groups={groups} />
          ) : (
            <p className="py-3 text-sm text-gray-500">Loading files…</p>
          )}
        </div>
      )}
    </li>
  );
}

/** Tests tournaments publish on Google Drive: season, tournament, event. */
export function DriveArchivePanel() {
  const [tournaments, setTournaments] = useState<DriveTournamentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [search, setSearch] = useUrlState<string>('q', '');
  const [year, setYear] = useUrlState<string>('season', '');
  const [event, setEvent] = useUrlState<string>('event', '');
  const [division, setDivision] = useUrlState<DivisionFilter>('division', 'all', (v) => v === 'B' || v === 'C');
  const [limit, setLimit] = useState(PAGE_SIZE);
  /** Files of the chosen event; null while none is chosen or it is loading. */
  const [byTournament, setByTournament] = useState<Record<string, DriveEventFiles[]> | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    getJson<{ tournaments: DriveTournamentSummary[] }>('/api/drive-archive')
      .then((data) => !cancelled && setTournaments(data.tournaments))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    setByTournament(null);
    if (!event) return;
    let cancelled = false;
    setError(null);
    const params = new URLSearchParams({ event });
    if (division !== 'all') params.set('division', division);
    getJson<{ tournaments: Record<string, DriveEventFiles[]> }>(`/api/drive-archive?${params}`)
      .then((data) => !cancelled && setByTournament(data.tournaments))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [event, division, reloadKey]);

  useEffect(() => setLimit(PAGE_SIZE), [search, year, event, division]);

  const years = useMemo(
    () => Array.from(new Set((tournaments ?? []).map((t) => t.year).filter((y): y is number => y !== null))).sort((a, b) => b - a),
    [tournaments]
  );
  const events = useMemo(() => Array.from(new Set((tournaments ?? []).flatMap((t) => t.events))).sort(), [tournaments]);

  const matching = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return (tournaments ?? []).filter((t) => {
      if (year && String(t.year) !== year) return false;
      if (division !== 'all' && !matchesDivision(t.division, division)) return false;
      if (event && !byTournament?.[t.id]) return false;
      const text = `${t.name} ${t.events.join(' ')}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [tournaments, search, year, division, event, byTournament]);

  const loading = !error && (!tournaments || (event !== '' && !byTournament));
  const hasFilters = search !== '' || year !== '' || event !== '' || division !== 'all';
  const clearFilters = () => {
    setSearch('');
    setYear('');
    setEvent('');
    setDivision('all');
  };

  const seasons: { year: number | null; items: DriveTournamentSummary[] }[] = [];
  for (const t of matching.slice(0, limit)) {
    const last = seasons[seasons.length - 1];
    if (last && last.year === t.year) last.items.push(t);
    else seasons.push({ year: t.year, items: [t] });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <SearchInput
          label="Search tournaments"
          value={search}
          onChange={setSearch}
          placeholder="Search by tournament or event…"
        />
        <SelectField
          label="Event"
          value={event}
          onChange={setEvent}
          options={[{ value: '', label: 'All events' }, ...events.map((e) => ({ value: e, label: e }))]}
          className="max-w-[240px]"
        />
        <SelectField
          label="Season"
          value={year}
          onChange={setYear}
          options={[
            { value: '', label: 'All seasons' },
            ...years.map((y) => ({ value: String(y), label: seasonLabel(y).replace(' season', '') })),
          ]}
          className="max-w-[150px]"
        />
        {hasFilters && (
          <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </div>
      <DivisionPills value={division} onChange={setDivision} available={['B', 'C']} />

      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p>{error}</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setReloadKey((k) => k + 1)}>
            Try again
          </Button>
        </div>
      ) : (
        <p className="text-sm text-gray-500" aria-live="polite">
          {loading
            ? 'Loading tournaments…'
            : `${matching.length} ${matching.length === 1 ? 'tournament' : 'tournaments'}${event ? ` with ${event}` : ''}`}
        </p>
      )}

      {!loading && !error && matching.length === 0 && (
        <div className="rounded-lg border border-gray-200 bg-white p-8 text-center">
          <p className="font-medium text-gray-900">No tournaments match these filters.</p>
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={clearFilters}>
            Clear filters
          </Button>
        </div>
      )}

      {!loading &&
        !error &&
        seasons.map((season) => (
          <section key={season.year ?? 'none'} aria-label={seasonLabel(season.year)}>
            <h2 className="mb-3 text-lg font-semibold text-gray-900">{seasonLabel(season.year)}</h2>
            <ul className="space-y-3">
              {season.items.map((t) => (
                <TournamentRow
                  key={t.id}
                  tournament={t}
                  division={division}
                  eventGroups={event ? byTournament?.[t.id] ?? null : null}
                />
              ))}
            </ul>
          </section>
        ))}

      {!loading && !error && matching.length > limit && (
        <div className="text-center">
          <Button type="button" variant="outline" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
            Show more tournaments ({matching.length - limit} more)
          </Button>
        </div>
      )}

      <p className="text-xs text-gray-500">
        Files stay on each tournament’s own Google Drive. “Take online” is offered where a test has a clear answer key. Most of the tournament list comes from the{' '}
        <a
          href="https://scioly.org/wiki/Scioly.org:Test_Exchange"
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-gray-700"
        >
          Scioly.org Wiki
        </a>
        , adapted under{' '}
        <a
          href="https://creativecommons.org/licenses/by/3.0/"
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-gray-700"
        >
          CC Attribution
        </a>
        .
      </p>
    </div>
  );
}
