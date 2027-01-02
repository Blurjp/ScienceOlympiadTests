'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  History,
  Trophy,
  Clock,
  Target,
  ArrowLeft,
  RefreshCw,
  Calendar,
  Search,
  X,
  Flame,
} from 'lucide-react';
import Link from 'next/link';
import { Input } from '@/components/ui/input';
import { ExportPdfButton } from '@/components/scioly/export-pdf-button';
import { daysWord, type StreakStats } from '@/lib/streaks';

interface TestResultWithTest {
  id: string;
  testId: string;
  testTitle: string;
  testTopic: string;
  score: number;
  totalPoints: number;
  percentage: number;
  correctAnswers: number;
  totalQuestions: number;
  timeSpent: number;
  completedAt: string;
  /** False for attempts saved before per-question answers were recorded. */
  hasAnswers?: boolean;
  /** A quick practice is not stored as a test, so it has nothing to export from here. */
  quickPractice?: boolean;
}

export default function HistoryPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [results, setResults] = useState<TestResultWithTest[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTopic, setSelectedTopic] = useState('all');
  // Consecutive-day practice streak, computed by the history API
  const [streak, setStreak] = useState<StreakStats | null>(null);

  const loadHistory = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/history');
      const data = await response.json();

      if (!response.ok) {
        setError(data.error || 'Failed to load history');
        return;
      }

      setResults(data.results || []);
      setStreak(data.streak ?? null);
    } catch (err) {
      console.error('Error loading history:', err);
      setError('Network error - please try again');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (status === 'unauthenticated') {
      router.push('/login');
    } else if (status === 'authenticated') {
      loadHistory();
    }
  }, [status, router]);

  const formatTime = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const formatDate = (dateStr: string): string => {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const getGrade = (pct: number): string => {
    if (pct >= 90) return 'A';
    if (pct >= 80) return 'B';
    if (pct >= 70) return 'C';
    if (pct >= 60) return 'D';
    return 'F';
  };

  const getGradeColor = (pct: number): string => {
    if (pct >= 90) return 'bg-green-100 text-green-800';
    if (pct >= 80) return 'bg-blue-100 text-blue-800';
    if (pct >= 70) return 'bg-yellow-100 text-yellow-800';
    if (pct >= 60) return 'bg-orange-100 text-orange-800';
    return 'bg-red-100 text-red-800';
  };

  const availableTopics = useMemo(
    () => Array.from(new Set(results.map((r) => r.testTopic))).sort(),
    [results]
  );

  const filteredResults = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return results.filter((r) => {
      if (selectedTopic !== 'all' && r.testTopic !== selectedTopic) return false;
      if (!query) return true;
      return (
        r.testTitle.toLowerCase().includes(query) ||
        r.testTopic.toLowerCase().includes(query)
      );
    });
  }, [results, searchQuery, selectedTopic]);

  const hasActiveFilters = searchQuery.trim() !== '' || selectedTopic !== 'all';

  // "Practice your mistakes" needs per-question answers, which attempts
  // recorded before the feature exist without.
  const canReviewMistakes = results.some((result) => result.hasAnswers);
  const mistakesHref =
    selectedTopic !== 'all'
      ? `/?mistakes=1&topic=${encodeURIComponent(selectedTopic)}`
      : '/?mistakes=1';

  const clearFilters = () => {
    setSearchQuery('');
    setSelectedTopic('all');
  };

  if (status === 'loading' || isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 py-8">
        <div className="mx-auto max-w-4xl px-4">
          <Card>
            <CardContent className="py-12 text-center">
              <RefreshCw className="mx-auto h-12 w-12 animate-spin text-gray-400" />
              <p className="mt-4 text-lg font-medium text-gray-900">Loading history...</p>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="mx-auto max-w-4xl px-4">
        {/* Header */}
        <div className="mb-6">
          <Link href="/">
            <Button variant="ghost" className="mb-4 gap-2">
              <ArrowLeft className="h-4 w-4" />
              Back to Home
            </Button>
          </Link>
          <div className="flex items-center gap-3">
            <History className="h-8 w-8 text-blue-600" />
            <h1 className="text-3xl font-bold text-gray-900">Test History</h1>
          </div>
          <p className="mt-2 text-gray-600">
            View your past test results and track your progress
          </p>
        </div>

        {/* Stats Summary */}
        {results.length > 0 && (
          <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardContent className="flex items-center gap-4 p-6">
                <div className="rounded-full bg-blue-100 p-3">
                  <Trophy className="h-6 w-6 text-blue-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">{filteredResults.length}</p>
                  <p className="text-sm text-gray-600">Tests Completed</p>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="flex items-center gap-4 p-6">
                <div className="rounded-full bg-green-100 p-3">
                  <Target className="h-6 w-6 text-green-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">
                    {filteredResults.length > 0
                      ? `${Math.round(
                          filteredResults.reduce((sum, r) => sum + r.percentage, 0) /
                            filteredResults.length
                        )}%`
                      : '—'}
                  </p>
                  <p className="text-sm text-gray-600">Average Score</p>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="flex items-center gap-4 p-6">
                <div className="rounded-full bg-purple-100 p-3">
                  <Clock className="h-6 w-6 text-purple-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">
                    {filteredResults.length > 0
                      ? formatTime(
                          Math.round(
                            filteredResults.reduce((sum, r) => sum + r.timeSpent, 0) /
                              filteredResults.length
                          )
                        )
                      : '—'}
                  </p>
                  <p className="text-sm text-gray-600">Avg Time/Test</p>
                </div>
              </CardContent>
            </Card>

            {streak && (
              <Card>
                <CardContent className="flex items-center gap-4 p-6">
                  <div className="rounded-full bg-orange-100 p-3">
                    <Flame className="h-6 w-6 text-orange-600" />
                  </div>
                  <div>
                    <p className="text-2xl font-bold">{streak.current}</p>
                    <p className="text-sm text-gray-600">Day Streak</p>
                    <p className="text-xs text-gray-500">
                      Best {streak.longest} · {streak.activeDays} active {daysWord(streak.activeDays)}
                    </p>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        )}

        {/* Error Display */}
        {error && (
          <Card className="mb-6 border-red-200 bg-red-50">
            <CardContent className="py-6 text-center">
              <p className="text-red-700 font-medium">{error}</p>
              <Button onClick={loadHistory} variant="outline" className="mt-4">
                Try Again
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Search & Filter */}
        {!error && results.length > 0 && (
          <Card className="mb-6">
            <CardContent className="p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <Input
                    placeholder="Search by test name or topic..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-9"
                  />
                </div>
                <select
                  className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm"
                  value={selectedTopic}
                  onChange={(e) => setSelectedTopic(e.target.value)}
                >
                  <option value="all">All Topics</option>
                  {availableTopics.map((topic) => (
                    <option key={topic} value={topic}>
                      {topic}
                    </option>
                  ))}
                </select>
                {canReviewMistakes && (
                  <Link href={mistakesHref}>
                    <Button variant="outline" size="sm" className="gap-1">
                      <Target className="h-4 w-4" />
                      Practice my mistakes
                    </Button>
                  </Link>
                )}
                {hasActiveFilters && (
                  <Button variant="ghost" size="sm" onClick={clearFilters} className="gap-1">
                    <X className="h-4 w-4" />
                    Clear
                  </Button>
                )}
                <p className="text-sm whitespace-nowrap text-gray-500">
                  {filteredResults.length} of {results.length} results
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Results List */}
        {!error && results.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center">
              <History className="mx-auto h-12 w-12 text-gray-400" />
              <p className="mt-4 text-lg font-medium text-gray-900">No test history yet</p>
              <p className="mt-2 text-gray-600">
                Complete some tests to see your results here
              </p>
              <Link href="/">
                <Button className="mt-6">Browse Tests</Button>
              </Link>
            </CardContent>
          </Card>
        ) : !error && filteredResults.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center">
              <Search className="mx-auto h-12 w-12 text-gray-400" />
              <p className="mt-4 text-lg font-medium text-gray-900">No matching results</p>
              <p className="mt-2 text-gray-600">
                Try a different search term or topic filter
              </p>
              <Button variant="outline" onClick={clearFilters} className="mt-6">
                Clear Filters
              </Button>
            </CardContent>
          </Card>
        ) : !error && (
          <div className="space-y-4">
            {filteredResults.map((result) => (
              <Card key={result.id} className="transition-all hover:shadow-md">
                <CardContent className="p-6">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div className="flex-1">
                      <h3 className="text-lg font-semibold text-gray-900">
                        {result.testTitle}
                      </h3>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-gray-600">
                        <Badge variant="outline">{result.testTopic}</Badge>
                        <span className="flex items-center gap-1">
                          <Calendar className="h-3 w-3" />
                          {formatDate(result.completedAt)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="text-center">
                        <div className="flex items-baseline gap-1">
                          <span className="text-2xl font-bold text-blue-600">
                            {result.percentage}%
                          </span>
                          <Badge className={getGradeColor(result.percentage)}>
                            {getGrade(result.percentage)}
                          </Badge>
                        </div>
                        <p className="text-xs text-gray-500">
                          {result.correctAnswers}/{result.totalQuestions} correct
                        </p>
                      </div>

                      <div className="text-center border-l pl-4">
                        <p className="text-lg font-semibold text-gray-700">
                          {result.score}/{result.totalPoints}
                        </p>
                        <p className="text-xs text-gray-500">points</p>
                      </div>

                      <div className="text-center border-l pl-4">
                        <p className="text-lg font-semibold text-gray-700">
                          {formatTime(result.timeSpent)}
                        </p>
                        <p className="text-xs text-gray-500">time</p>
                      </div>

                      {/* The results screen right after a quick practice still exports it: there the test is in hand */}
                      {!result.quickPractice && (
                        <div className="border-l pl-4">
                          <ExportPdfButton
                            testId={result.testId}
                            label="PDF"
                            variant="outline"
                            size="sm"
                          />
                        </div>
                      )}

                      {result.hasAnswers && (
                        <div className="border-l pl-4">
                          <Link href={`/?mistakes=1&result=${encodeURIComponent(result.id)}`}>
                            <Button variant="outline" size="sm" className="gap-1">
                              <RefreshCw className="h-4 w-4" />
                              Retry mistakes
                            </Button>
                          </Link>
                        </div>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
