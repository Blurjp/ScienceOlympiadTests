'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Clock, FileQuestion, Play, Target, Trophy } from 'lucide-react';
import { getDifficultyColor } from '@/lib/utils';
import type { TestSummary } from '@/lib/types';
import {
  buildStartTestHref,
  divisionLabel,
  type OnlineTestFacets,
} from '@/lib/test-archive';
import { DivisionPills, SearchInput, SelectField, type DivisionFilter } from './archive-filters';

export function OnlineTestsPanel({ initialFacets }: { initialFacets: OnlineTestFacets | null }) {
  const router = useRouter();
  const [facets, setFacets] = useState<OnlineTestFacets | null>(initialFacets);
  const [tests, setTests] = useState<TestSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [division, setDivision] = useState<DivisionFilter>('all');
  const [topic, setTopic] = useState('');
  const [year, setYear] = useState('');
  const [difficulty, setDifficulty] = useState('');
  const requestId = useRef(0);

  const hasFilters =
    debouncedSearch !== '' || division !== 'all' || topic !== '' || year !== '' || difficulty !== '';

  const clearFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setDivision('all');
    setTopic('');
    setYear('');
    setDifficulty('');
  };

  // Debounce the search box so we don't fire a request per keystroke
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput.trim()), 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (initialFacets) return;
    let cancelled = false;
    fetch('/api/tests?action=facets')
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('failed'))))
      .then((data) => {
        if (!cancelled) setFacets(data.facets as OnlineTestFacets);
      })
      .catch(() => {
        // Filters simply stay limited to the defaults
      });
    return () => {
      cancelled = true;
    };
  }, [initialFacets]);

  // Public library only (scope=public): the listing is the same for every
  // visitor, so it is cached at the edge.
  useEffect(() => {
    const current = ++requestId.current;
    setIsLoading(true);
    setError(null);

    const params = new URLSearchParams();
    params.set('summary', '1');
    params.set('scope', 'public');
    if (division !== 'all') params.set('division', division);
    if (topic) params.set('topic', topic);
    if (year) params.set('year', year);
    if (difficulty) params.set('difficulty', difficulty);
    if (debouncedSearch) params.set('search', debouncedSearch);

    fetch(`/api/tests?${params.toString()}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Failed to load tests');
        return data.tests as TestSummary[];
      })
      .then((rows) => {
        if (current !== requestId.current) return;
        setTests(rows);
      })
      .catch((e: Error) => {
        if (current !== requestId.current) return;
        setError(e.message);
        setTests([]);
      })
      .finally(() => {
        if (current === requestId.current) setIsLoading(false);
      });
  }, [division, topic, year, difficulty, debouncedSearch, reloadKey]);

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <SearchInput
            label="Search online tests"
            value={searchInput}
            onChange={setSearchInput}
            placeholder="Search by title, event, or tournament…"
          />
          <SelectField
            label="Event"
            value={topic}
            onChange={setTopic}
            options={[
              { value: '', label: 'All events' },
              ...(facets?.topics ?? []).map((t) => ({ value: t, label: t })),
            ]}
            className="max-w-[240px]"
          />
          <SelectField
            label="Season"
            value={year}
            onChange={setYear}
            options={[
              { value: '', label: 'All seasons' },
              ...(facets?.years ?? []).map((y) => ({ value: String(y), label: String(y) })),
            ]}
            className="max-w-[150px]"
          />
          <SelectField
            label="Difficulty"
            value={difficulty}
            onChange={setDifficulty}
            options={[
              { value: '', label: 'Any difficulty' },
              ...(facets?.difficulties ?? []).map((d) => ({ value: d, label: d })),
            ]}
            className="max-w-[170px]"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <DivisionPills value={division} onChange={setDivision} available={facets?.divisions ?? []} />
          {hasFilters && (
            <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      </div>

      <p className="text-sm text-gray-500" aria-live="polite">
        {isLoading ? 'Loading tests…' : `${tests.length} ${tests.length === 1 ? 'test' : 'tests'}`}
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

      {!error && !isLoading && tests.length === 0 && (
        <div className="rounded-lg border border-gray-200 bg-white p-8 text-center">
          <p className="font-medium text-gray-900">
            {hasFilters ? 'No online tests match these filters yet.' : 'No online tests yet.'}
          </p>
          <p className="mt-1 text-sm text-gray-600">
            Try fewer filters, or open the PDF archive tab and take a past exam online.
          </p>
          {hasFilters && (
            <Button type="button" variant="outline" size="sm" className="mt-3" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      )}

      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {tests.map((test) => {
          const divisionName = divisionLabel(test.division);
          return (
            <Card key={test.id} className="flex flex-col transition-all hover:shadow-lg">
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  {/* Not a heading: repeated card titles as <h3> dilute heading structure */}
                  <p className="text-lg font-semibold leading-none tracking-tight text-gray-900">
                    {test.title}
                  </p>
                  <Badge className={getDifficultyColor(test.difficulty)}>{test.difficulty}</Badge>
                </div>
                {test.description && <CardDescription>{test.description}</CardDescription>}
              </CardHeader>
              <CardContent className="flex flex-1 flex-col">
                <div className="flex flex-1 flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-600">
                      <span className="flex items-center gap-2">
                        <FileQuestion className="h-4 w-4" />
                        {test.questionCount} questions
                      </span>
                      <span className="flex items-center gap-2">
                        <Clock className="h-4 w-4" />
                        {Math.round(test.totalTime / 60)} min
                      </span>
                      <span className="flex items-center gap-2">
                        <Target className="h-4 w-4" />
                        {test.totalPoints} pts
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Badge variant="outline">{test.topic}</Badge>
                      {test.year ? <Badge variant="outline">{test.year}</Badge> : null}
                      {divisionName && <Badge variant="outline">{divisionName}</Badge>}
                      {test.tournament && (
                        <Badge variant="outline" className="flex items-center gap-1">
                          <Trophy className="h-3 w-3" />
                          {test.tournament}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <Button
                    type="button"
                    className="w-full gap-2"
                    onClick={() => router.push(buildStartTestHref(test.id))}
                  >
                    <Play className="h-4 w-4" />
                    Start test
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
