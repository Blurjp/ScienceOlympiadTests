'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { Test, TestSummary, UserAnswer, ViewType } from '@/lib/types';
import { TestViewer } from '@/components/scioly/test-viewer';
import { ResultsScreen } from '@/components/scioly/results-screen';
import { ExportPdfButton } from '@/components/scioly/export-pdf-button';
import { ShareTestButton } from '@/components/scioly/share-test-button';
import { QuickPracticeButton } from '@/components/scioly/quick-practice-button';
import { ProFeatureModal } from '@/components/subscription/pro-feature-modal';
import { getActivePromotion, type ActivePromotion } from '@/lib/promotion';
import {
  clearUnfinishedTest,
  loadUnfinishedTest,
  saveTestProgress,
  saveUnfinishedTest,
  type TestProgress,
} from '@/lib/test-progress';
import { SEASON_2027_DIVISIONS } from '@/lib/divisions';
import { daysWord, type StreakStats } from '@/lib/streaks';
import { DEFAULT_QUICK_PRACTICE_COUNT, requestQuickPractice } from '@/lib/quick-practice';
import {
  loadGeneratorPrefs,
  saveGeneratorPrefs,
  clearGeneratorPrefs,
  AI_GENERATOR_PREFS_KEY,
  PDF_GENERATOR_PREFS_KEY,
  type StoredAiGeneratorPrefs,
  type StoredPdfGeneratorPrefs,
} from '@/lib/generator-prefs';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { getDifficultyColor } from '@/lib/utils';
import {
  BookOpen,
  Clock,
  FileQuestion,
  Upload,
  Target,
  Sparkles,
  Trophy,
  Download,
  RefreshCw,
  ExternalLink,
  FolderOpen,
  Beaker,
  Loader2,
  MapPin,
  History,
  Flame,
  FileText,
  AlertCircle,
  Eye,
  RotateCcw,
  Calendar,
  Search,
  UserCircle2,
  Library,
} from 'lucide-react';
import Link from 'next/link';
import { HorizontalAd } from '@/components/adsense';
import { AdSenseScript } from '@/components/adsense-script';
import { DEFAULT_TOPICS } from '@/lib/default-topics';

// Test result with test info for history display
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
}

/** Shown when a generated test could not be persisted to the user's library. */
function SaveWarningBanner({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
        <p className="flex-1">
          <strong>Couldn&apos;t save this test to your library.</strong>{' '}
          {message}
        </p>
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded px-2 py-1 text-amber-700 hover:bg-amber-100"
          aria-label="Dismiss warning"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

interface HomePageProps {
  initialTests: TestSummary[];
  initialTopics: string[];
  /** Decided by the server page, so server-only promo overrides are honoured. */
  promotion?: ActivePromotion | null;
  /** Size of the Test Archive, for its card. Null when the archive could not
   * be read: the card then leaves the numbers out rather than show zeros. */
  archive?: { total: number; events: number } | null;
}

export default function HomePage({
  initialTests,
  initialTopics,
  promotion: serverPromotion,
  archive = null,
}: HomePageProps) {
  const { data: session } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [currentView, setCurrentView] = useState<ViewType>('browse');
  const [tests, setTests] = useState<TestSummary[]>(initialTests);
  const [availableTopics, setAvailableTopics] = useState<string[]>(
    initialTopics.length > 0 ? initialTopics : DEFAULT_TOPICS
  );
  const [selectedTest, setSelectedTest] = useState<Test | null>(null);
  const [selectedTopic, setSelectedTopic] = useState<string | null>(null);
  const [userAnswers, setUserAnswers] = useState<UserAnswer[]>([]);
  const [timeSpent, setTimeSpent] = useState(0);
  const [isLoading, setIsLoading] = useState(initialTests.length === 0);
  const [testHistory, setTestHistory] = useState<TestResultWithTest[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  // Computed by /api/history: one clock (the server's) and the raw stored
  // timestamps, so the badge cannot disagree with the history and profile pages
  const [streak, setStreak] = useState<StreakStats | null>(null);
  const historyRequest = useRef(0);
  const historyAccountId = useRef<string | null>(null);

  // Test library search / ownership filter state
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [onlyMyTests, setOnlyMyTests] = useState(false);
  const testsFetchId = useRef(0);
  const deepLinkHandledRef = useRef(false);

  // Generation state
  const [isGenerating, setIsGenerating] = useState(false);
  // Live progress from the streaming generation endpoint (questions done / total)
  const [genProgress, setGenProgress] = useState<{ current: number; total: number } | null>(null);
  const [genConfig, setGenConfig] = useState({
    topic: '',
    questionCount: 10,
    difficulty: 'Regional' as 'Invitational' | 'Regional' | 'State' | 'National',
    // Which rules the questions may rely on; 'both' targets shared content.
    division: 'both' as 'B' | 'C' | 'both',
    // Optional focus inside the topic (free text, one short line).
    subtopic: '',
  });
  // "Remember my selections" for both generators (restored from localStorage)
  const [rememberAiPrefs, setRememberAiPrefs] = useState(true);
  const [rememberPdfPrefs, setRememberPdfPrefs] = useState(true);
  const prefsHydratedRef = useRef(false);
  const pendingPdfSourceRef = useRef<string | null>(null);

  // PDF-inspired generation state
  interface PDFSourceInfo {
    id: string;
    name: string;
    topic: string;
    year: number;
    level: string;
    source: string;
    sourceUrl: string;
    description: string;
  }
  const [pdfSources, setPdfSources] = useState<PDFSourceInfo[]>([]);
  const [selectedPdfSource, setSelectedPdfSource] = useState<string>('');
  const [isPdfGenerating, setIsPdfGenerating] = useState(false);
  const [pdfQuestionCount, setPdfQuestionCount] = useState(20);
  // Same narrowing options as the topic generator; they take part in the
  // server's cache key, so a Division B request gets its own cached tests.
  const [pdfDivision, setPdfDivision] = useState<'B' | 'C' | 'both'>('both');
  const [pdfSubtopic, setPdfSubtopic] = useState('');
  const [limitModal, setLimitModal] = useState<{ title: string; body: string } | null>(null);
  // Set when a generation succeeded but the DB save failed — the test is
  // usable but will vanish from "My Tests" once the user leaves the page.
  const [saveWarning, setSaveWarning] = useState<string | null>(null);

  // Revalidate server-provided data on mount (initial data comes from SSR).
  // Tests are loaded by the filter effect below (it also runs on mount).
  useEffect(() => {
    if (initialTopics.length === 0) loadTopics();
    loadPdfSources();
  }, []);

  // Restore remembered generator selections (client-only, after hydration,
  // so SSR markup and the first client render stay identical).
  useEffect(() => {
    const DIFFICULTIES = ['Invitational', 'Regional', 'State', 'National'] as const;
    type Difficulty = (typeof DIFFICULTIES)[number];
    const DIVISIONS = ['B', 'C', 'both'] as const;
    type Division = (typeof DIVISIONS)[number];
    const COUNTS = [5, 10, 30, 40];

    const ai = loadGeneratorPrefs<StoredAiGeneratorPrefs>(
      window.localStorage,
      AI_GENERATOR_PREFS_KEY
    );
    if (ai) {
      if (typeof ai.remember === 'boolean') setRememberAiPrefs(ai.remember);
      if (ai.remember !== false) {
        setGenConfig((prev) => ({
          topic: typeof ai.topic === 'string' && ai.topic.trim() ? ai.topic : prev.topic,
          questionCount: COUNTS.includes(Number(ai.questionCount))
            ? Number(ai.questionCount)
            : prev.questionCount,
          difficulty: DIFFICULTIES.includes(ai.difficulty as Difficulty)
            ? (ai.difficulty as Difficulty)
            : prev.difficulty,
          division: DIVISIONS.includes(ai.division as Division)
            ? (ai.division as Division)
            : prev.division,
          subtopic: typeof ai.subtopic === 'string' ? ai.subtopic.slice(0, 80) : prev.subtopic,
        }));
      }
    }

    const pdf = loadGeneratorPrefs<StoredPdfGeneratorPrefs>(
      window.localStorage,
      PDF_GENERATOR_PREFS_KEY
    );
    if (pdf) {
      if (typeof pdf.remember === 'boolean') setRememberPdfPrefs(pdf.remember);
      if (pdf.remember !== false) {
        const count = Number(pdf.questionCount);
        if (Number.isFinite(count) && count >= 5 && count <= 50) {
          setPdfQuestionCount(Math.round(count));
        }
        if (pdf.division === 'B' || pdf.division === 'C' || pdf.division === 'both') {
          setPdfDivision(pdf.division);
        }
        if (typeof pdf.subtopic === 'string') setPdfSubtopic(pdf.subtopic.slice(0, 80));
        if (typeof pdf.sourceId === 'string' && pdf.sourceId) {
          // Applied once the source list finishes loading (see effect below).
          pendingPdfSourceRef.current = pdf.sourceId;
        }
      }
    }

    prefsHydratedRef.current = true;
  }, []);

  // Apply a remembered exam source once the source list has loaded.
  useEffect(() => {
    const pending = pendingPdfSourceRef.current;
    if (!pending || pdfSources.length === 0) return;
    pendingPdfSourceRef.current = null;
    if (pdfSources.some((s) => s.id === pending)) setSelectedPdfSource(pending);
  }, [pdfSources]);

  // Persist the AI generator selections whenever they change.
  useEffect(() => {
    if (!prefsHydratedRef.current) return;
    if (rememberAiPrefs) {
      saveGeneratorPrefs(window.localStorage, AI_GENERATOR_PREFS_KEY, {
        ...genConfig,
        remember: true,
      });
    } else {
      clearGeneratorPrefs(window.localStorage, AI_GENERATOR_PREFS_KEY);
    }
  }, [genConfig, rememberAiPrefs]);

  // Persist the Exam-Inspired Generator selections whenever they change.
  useEffect(() => {
    if (!prefsHydratedRef.current) return;
    if (rememberPdfPrefs) {
      saveGeneratorPrefs(window.localStorage, PDF_GENERATOR_PREFS_KEY, {
        sourceId: selectedPdfSource || undefined,
        questionCount: pdfQuestionCount,
        division: pdfDivision,
        subtopic: pdfSubtopic,
        remember: true,
      });
    } else {
      clearGeneratorPrefs(window.localStorage, PDF_GENERATOR_PREFS_KEY);
    }
  }, [selectedPdfSource, pdfQuestionCount, pdfDivision, pdfSubtopic, rememberPdfPrefs]);

  // Debounce the search box so we don't fire a request per keystroke
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput.trim()), 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Load history when user is logged in
  useEffect(() => {
    const accountId = session?.user?.id;
    if (!accountId) {
      // Ownership filter needs a session - never leave it stuck on
      setOnlyMyTests(false);
    }
    // Scores and streak belong to the account that earned them. On sign-out,
    // or a change of account, drop them along with any request still in
    // flight for the one before
    if (historyAccountId.current !== (accountId ?? null)) {
      historyAccountId.current = accountId ?? null;
      historyRequest.current += 1;
      setTestHistory((history) => (history.length > 0 ? [] : history));
      setStreak(null);
      setIsLoadingHistory(false);
    }
    if (accountId) loadHistory();
  }, [session]);

  // Reload when any library filter changes
  useEffect(() => {
    loadTests({
      topic: selectedTopic ?? undefined,
      search: debouncedSearch || undefined,
      mine: onlyMyTests,
    });
  }, [selectedTopic, debouncedSearch, onlyMyTests]);

  // Reset view when navigating to home via header link
  useEffect(() => {
    if (pathname === '/') {
      setCurrentView('browse');
      setSelectedTest(null);
      setUserAnswers([]);
      setTimeSpent(0);
    }
  }, [pathname]);

  // Listen for custom event from HomeNavLink to reset view
  useEffect(() => {
    const handleResetHomeView = () => {
      clearUnfinishedTest();
      setCurrentView('browse');
      setSelectedTest(null);
      setUserAnswers([]);
      setTimeSpent(0);
    };

    window.addEventListener('reset-home-view', handleResetHomeView);
    return () => {
      window.removeEventListener('reset-home-view', handleResetHomeView);
    };
  }, []);

  // Handle inspired test from PDF parser
  useEffect(() => {
    const isInspired = searchParams.get('inspired') === 'true';
    if (isInspired) {
      try {
        const inspiredData = sessionStorage.getItem('inspiredTestData');
        if (inspiredData) {
          const data = JSON.parse(inspiredData);
          // Pre-fill the AI generator with the topic
          if (data.topic) {
            setGenConfig(prev => ({
              ...prev,
              topic: data.topic,
              questionCount: data.questionCount || 20,
            }));
          }
          // Clear the session storage after reading
          sessionStorage.removeItem('inspiredTestData');
          // Clear the URL parameter
          router.replace('/');
          // Scroll to the AI generator section
          setTimeout(() => {
            const aiSection = document.getElementById('ai-generator');
            if (aiSection) {
              aiSection.scrollIntoView({ behavior: 'smooth' });
            }
          }, 100);
        }
      } catch (e) {
        console.error('Failed to parse inspired test data:', e);
      }
    }
  }, [searchParams, router]);

  const loadTests = useCallback(async (opts?: { topic?: string; search?: string; mine?: boolean }) => {
    setIsLoading(true);
    const requestId = ++testsFetchId.current;
    try {
      const params = new URLSearchParams();
      params.append('summary', '1'); // lightweight listing payload (no questions)
      if (opts?.topic) params.append('topic', opts.topic);
      if (opts?.search) params.append('search', opts.search);
      if (opts?.mine) params.append('mine', '1');
      const response = await fetch(`/api/tests?${params}`);
      const data = await response.json();
      // Ignore stale responses that resolved out of order
      if (requestId !== testsFetchId.current) return;
      setTests(data.tests || []);
    } catch (error) {
      console.error('Error loading tests:', error);
    } finally {
      if (requestId === testsFetchId.current) {
        setIsLoading(false);
      }
    }
  }, []);

  const loadTopics = async () => {
    try {
      const response = await fetch('/api/tests?action=topics');
      const data = await response.json();
      const topics = data.topics || [];
      setAvailableTopics(topics.length > 0 ? topics : DEFAULT_TOPICS);
    } catch (error) {
      console.error('Error loading topics:', error);
      setAvailableTopics(DEFAULT_TOPICS);
    }
  };

  const loadPdfSources = async () => {
    try {
      const response = await fetch('/api/generate-from-pdf');
      const data = await response.json();
      setPdfSources(data.sources || []);
    } catch (error) {
      console.error('Error loading PDF sources:', error);
    }
  };

  /**
   * `quiet` skips the loading state, for a refresh that runs in the
   * background (after a result is saved) and must not blank the library.
   *
   * Only the newest request may write history state: a slower, older one, or
   * one that outlives the session that asked for it, is dropped.
   */
  const loadHistory = async (options?: { quiet?: boolean }) => {
    const requestId = ++historyRequest.current;
    const quiet = options?.quiet === true;
    if (!quiet) setIsLoadingHistory(true);
    try {
      const response = await fetch('/api/history');
      if (!response.ok) throw new Error(`History request failed with ${response.status}`);
      const data = await response.json();
      if (requestId !== historyRequest.current) return;
      setTestHistory(data.results || []);
      setStreak(data.streak ?? null);
    } catch (error) {
      // A failed refresh keeps what is already on screen
      console.error('Error loading history:', error);
    } finally {
      // The current request owns the loading state, and a request that showed
      // it always clears it: otherwise a quiet refresh that superseded it,
      // and then hung, would leave the library on "Loading…"
      if (requestId === historyRequest.current || !quiet) setIsLoadingHistory(false);
    }
  };

  // Helper functions for history display
  const formatHistoryTime = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const formatHistoryDate = (dateStr: string): string => {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const getGradeColor = (pct: number): string => {
    if (pct >= 90) return 'bg-green-100 text-green-800';
    if (pct >= 80) return 'bg-blue-100 text-blue-800';
    if (pct >= 70) return 'bg-yellow-100 text-yellow-800';
    if (pct >= 60) return 'bg-orange-100 text-orange-800';
    return 'bg-red-100 text-red-800';
  };

  const getGrade = (pct: number): string => {
    if (pct >= 90) return 'A';
    if (pct >= 80) return 'B';
    if (pct >= 70) return 'C';
    if (pct >= 60) return 'D';
    return 'F';
  };

  // Get the latest result for a specific test
  const getLatestResultForTest = (testId: string): TestResultWithTest | undefined => {
    return testHistory.find(r => r.testId === testId);
  };

  // Starting a test: listings carry only summaries, so fetch the full test
  // (with questions) on demand unless we already have it (e.g. a freshly
  // generated test).
  const [startingTestId, setStartingTestId] = useState<string | null>(null);

  const handleStartTest = async (test: TestSummary | Test, shareToken?: string) => {
    if (startingTestId) return;

    const hasQuestions =
      'questions' in test && Array.isArray((test as Test).questions) && (test as Test).questions.length > 0;

    let fullTest = test as Test;
    if (!hasQuestions) {
      setStartingTestId(test.id);
      try {
        // A share link opens one private test to someone who is not its owner
        const shareQuery = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
        const response = await fetch(`/api/tests/${test.id}${shareQuery}`);
        const data = await response.json();
        if (!response.ok || !data.test) {
          throw new Error(data.error || 'Failed to load test');
        }
        fullTest = data.test as Test;
      } catch (error) {
        console.error('Error loading test:', error);
        setStartingTestId(null);
        alert('Failed to load this test. It may be private, or the share link may have been revoked.');
        return;
      }
      setStartingTestId(null);
    }

    saveUnfinishedTest(fullTest);
    setResumed(null);
    setSelectedTest(fullTest);
    setUserAnswers([]);
    setTimeSpent(0);
    setCurrentView('test');
  };

  // Where a test interrupted by a refresh left off
  const [resumed, setResumed] = useState<TestProgress | null>(null);
  useEffect(() => {
    // A link that starts another test wins
    if (['test', 'mistakes', 'quick', 'inspired'].some((key) => searchParams.get(key))) return;
    const saved = loadUnfinishedTest();
    if (!saved) return;
    setResumed(saved.progress);
    setSelectedTest(saved.test);
    setCurrentView('test');
    // Once, when the page loads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Deep link from public per-test pages: /?test=<id> jumps straight into
  // the timed test. A private test needs the `share` token its owner sent.
  useEffect(() => {
    const testId = searchParams.get('test');
    if (!testId || deepLinkHandledRef.current) return;
    deepLinkHandledRef.current = true;
    const shareToken = searchParams.get('share');
    router.replace('/', { scroll: false });
    void handleStartTest({ id: testId } as TestSummary, shareToken ?? undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, router]);

  // Deep link into a mistake review: /?mistakes=1[&topic=][&result=] builds a
  // test from the questions this user got wrong and starts it right away.
  const mistakesLinkHandledRef = useRef(false);
  useEffect(() => {
    if (!searchParams.get('mistakes') || mistakesLinkHandledRef.current) return;
    mistakesLinkHandledRef.current = true;
    const params = new URLSearchParams();
    for (const key of ['topic', 'result']) {
      const value = searchParams.get(key);
      if (value) params.set(key === 'result' ? 'resultId' : key, value);
    }
    router.replace('/', { scroll: false });

    (async () => {
      try {
        const response = await fetch(`/api/mistakes?${params.toString()}`);
        if (response.status === 401) {
          router.push('/api/auth/signin');
          return;
        }
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Failed to build the review');
        if (!data.test) {
          alert(
            data.reviewedAttempts > 0
              ? 'Nothing to review: you answered every question in your recorded attempts correctly.'
              : 'No recorded attempts yet. Finish a test and the questions you miss will be waiting here.'
          );
          return;
        }
        await handleStartTest(data.test as Test);
      } catch (error) {
        console.error('Error building the mistake review:', error);
        alert('Could not build the mistake review. Please try again.');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, router]);

  // Deep link into quick practice: /?quick=<topic> draws a set of random
  // questions from the public library and starts it right away.
  const quickLinkHandledRef = useRef(false);
  useEffect(() => {
    const topic = searchParams.get('quick');
    if (!topic || quickLinkHandledRef.current) return;
    quickLinkHandledRef.current = true;
    router.replace('/', { scroll: false });

    (async () => {
      // The library waits while the set is drawn: a test started meanwhile
      // could not be replaced by this response, viewer state and all
      setStartingTestId('quick-practice');
      try {
        const test = await requestQuickPractice({
          topic,
          division: 'both',
          count: DEFAULT_QUICK_PRACTICE_COUNT,
        });
        await handleStartTest(test);
      } catch (error) {
        console.error('Error starting quick practice:', error);
        alert(
          error instanceof Error
            ? error.message
            : 'Could not start quick practice. Please try again.'
        );
      } finally {
        setStartingTestId(null);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, router]);

  const handleSubmitTest = (answers: UserAnswer[], timeSpent: number) => {
    clearUnfinishedTest();
    setUserAnswers(answers);
    setTimeSpent(timeSpent);
    setCurrentView('results');
  };

  const handleRetakeTest = () => {
    if (selectedTest) {
      handleStartTest(selectedTest);
    }
  };

  const handleBackToHome = () => {
    // Reset state to go back to browse view
    clearUnfinishedTest();
    setCurrentView('browse');
    setSelectedTest(null);
    setUserAnswers([]);
    setTimeSpent(0);
  };

  // Check auth and redirect to signin or destination
  const handleProtectedNavigation = (destination: string) => {
    if (!session) {
      router.push('/api/auth/signin');
      return;
    }
    router.push(destination);
  };

  const handleGenerateTest = async () => {
    // Require login to generate tests
    if (!session) {
      router.push('/api/auth/signin');
      return;
    }

    if (!genConfig.topic) {
      alert('Please select a Topic to generate a test.');
      return;
    }

    // 30/40-question tests are Pro-only. The options are visible to everyone
    // (labeled "Pro" in the selector); free users get the upgrade path here.
    // The server re-checks on every request.
    if (genConfig.questionCount > 10 && !session.user?.isPro) {
      setLimitModal({
        title: 'Larger tests are a Pro feature',
        body: `Free plan tests are limited to 10 questions. Upgrade to Pro to generate up to 40 questions per test.`,
      });
      return;
    }

    setIsGenerating(true);
    setGenProgress(null);
    try {
      const response = await fetch('/api/generate-ai-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: genConfig.topic,
          questionCount: genConfig.questionCount,
          difficulty: genConfig.difficulty,
          division: genConfig.division,
          subtopic: genConfig.subtopic.trim(),
        }),
      });

      const contentType = response.headers.get('content-type') || '';

      if (contentType.includes('text/event-stream') && response.body) {
        // Streaming path: read SSE events for live progress, then the final test.
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let completeResult: { test: Parameters<typeof handleStartTest>[0] } | null = null;
        let streamError: string | null = null;
        let saveWarning: string | null = null;

        // Keep draining until the server closes the stream so the server can
        // finish its post-response DB writes (save + usage logging).
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const events = buffer.split('\n\n');
          buffer = events.pop() || '';
          for (const event of events) {
            const dataLine = event.split('\n').find((l) => l.startsWith('data: '));
            if (!dataLine) continue;
            try {
              const payload = JSON.parse(dataLine.slice(6));
              if (payload.type === 'progress') {
                setGenProgress({ current: payload.count, total: payload.total });
              } else if (payload.type === 'complete') {
                completeResult = payload;
              } else if (payload.type === 'error') {
                streamError = payload.error || 'Failed to generate test. Please try again.';
              } else if (payload.type === 'save-warning') {
                saveWarning = payload.message || null;
              }
            } catch {
              // Ignore malformed events
            }
          }
        }

        if (completeResult?.test) {
          if (saveWarning) setSaveWarning(saveWarning);
          // Refresh lists in the background; don't make the user wait on them.
          void Promise.all([
            loadTests({
              topic: selectedTopic ?? undefined,
              search: debouncedSearch || undefined,
              mine: onlyMyTests,
            }),
            loadTopics(),
          ]).catch((err) => console.error('Background list refresh failed:', err));
          handleStartTest(completeResult.test);
          return;
        }
        if (streamError) {
          alert(streamError);
        } else {
          alert(
            'The generator didn\u2019t finish in time. Very large tests can take longer than the server allows \u2014 please try again, or choose a smaller question count.'
          );
        }
        return;
      }

      // Non-streaming (error) path: auth, rate limit, quota, bad request, etc.
      const result = await response.json();

      if (response.ok && result.success) {
        handleStartTest(result.test);
      } else if (result.signInRequired) {
        router.push('/api/auth/signin');
      } else if (result.limitReached) {
        setLimitModal({
          title: 'You\u2019ve used all 5 free tests this month',
          body: 'Your free limit resets on the 1st of next month. Upgrade to Pro for unlimited AI test generations — or compare the plans first.',
        });
      } else {
        alert(result.error || 'Failed to generate test. Please try again.');
      }
    } catch (error) {
      console.error('Failed to generate test:', error);
      alert('Failed to generate test. Please try again.');
    } finally {
      setIsGenerating(false);
      setGenProgress(null);
    }
  };

  const handleGenerateFromPdf = async () => {
    // Require login
    if (!session) {
      router.push('/api/auth/signin');
      return;
    }

    if (!selectedPdfSource) {
      alert('Please select an exam structure to inspire your test.');
      return;
    }

    setIsPdfGenerating(true);
    try {
      const response = await fetch('/api/generate-from-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceId: selectedPdfSource,
          questionCount: pdfQuestionCount,
          division: pdfDivision,
          subtopic: pdfSubtopic.trim(),
        }),
      });

      const result = await response.json();

      if (response.ok && result.success) {
        if (result.saved === false) {
          setSaveWarning(
            'It won\u2019t appear under \u201cMy Tests\u201d after you leave this page — take it now or export it to PDF to keep it.'
          );
        }
        // Refresh lists in the background; don't make the user wait on them.
        void Promise.all([
          loadTests({
            topic: selectedTopic ?? undefined,
            search: debouncedSearch || undefined,
            mine: onlyMyTests,
          }),
          loadTopics(),
        ]).catch((err) => console.error('Background list refresh failed:', err));
        handleStartTest(result.test);
      } else if (result.signInRequired) {
        router.push('/api/auth/signin');
      } else if (result.limitReached) {
        setLimitModal({
          title: 'You\u2019ve used all 5 free tests this month',
          body: 'Your free limit resets on the 1st of next month. Upgrade to Pro for unlimited AI test generations — or compare the plans first.',
        });
      } else if (result.upgradeRequired) {
        // Decided by the server: a cached test of this size is still free
        setLimitModal({
          title: 'Larger tests are a Pro feature',
          body: result.message || 'Free plan exam-inspired tests are limited to 20 questions. Upgrade to Pro to generate up to 40 questions.',
        });
      } else {
        alert(result.error || 'Failed to generate test. Please try again.');
      }
    } catch (error) {
      console.error('Failed to generate from PDF:', error);
      alert('Failed to generate test. Please try again.');
    } finally {
      setIsPdfGenerating(false);
    }
  };

  // Get selected source info for display
  const selectedSourceInfo = pdfSources.find(s => s.id === selectedPdfSource);
  const promotion = serverPromotion !== undefined ? serverPromotion : getActivePromotion();

  // Render based on current view
  if (currentView === 'test' && selectedTest) {
    return (
      <>
        {saveWarning && (
          <div className="mx-auto max-w-4xl px-4 pt-4">
            <SaveWarningBanner
              message={saveWarning}
              onDismiss={() => setSaveWarning(null)}
            />
          </div>
        )}
        {/* A different test must start with its own question, answers and clock */}
        <TestViewer
          key={selectedTest.id}
          test={selectedTest}
          initialProgress={resumed}
          onProgress={(progress) => saveTestProgress(selectedTest.id, progress)}
          onSubmit={handleSubmitTest}
          onBack={handleBackToHome}
        />
      </>
    );
  }

  if (currentView === 'results' && selectedTest) {
    return (
      <>
        {saveWarning && (
          <div className="mx-auto max-w-4xl px-4 pt-4">
            <SaveWarningBanner
              message={saveWarning}
              onDismiss={() => setSaveWarning(null)}
            />
          </div>
        )}
        <ResultsScreen
          test={selectedTest}
          userAnswers={userAnswers}
          timeSpent={timeSpent}
          userId={session?.user?.id}
          onRetakeTest={handleRetakeTest}
          onBackToHome={handleBackToHome}
          // Only an account has a history to refresh; asking for it as a
          // visitor only produces a 401
          onResultSaved={session?.user ? () => loadHistory({ quiet: true }) : undefined}
        />
      </>
    );
  }

  // Browse view
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-6xl px-4 py-8">
        {/* Section Title - the page's single H1, keyword-rich for SEO */}
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-gray-900 mb-2">
            Create Your Science Olympiad Practice Tests
          </h1>
          <p className="max-w-3xl text-gray-600">
            Prepare for Science Olympiad with practice questions, event study guides, and imported exams.
            Explore <Link href="/events" className="font-medium text-blue-700 underline hover:text-blue-900">practice tests and study guides by event</Link>, including
            {' '}<Link href="/events/astronomy" className="text-blue-700 underline hover:text-blue-900">Astronomy</Link>,
            {' '}<Link href="/events/anatomy-and-physiology" className="text-blue-700 underline hover:text-blue-900">Anatomy and Physiology</Link>, and
            {' '}<Link href="/events/disease-detectives" className="text-blue-700 underline hover:text-blue-900">Disease Detectives</Link>,
            or browse the{' '}
            <Link href="/test-archive" className="font-medium text-blue-700 underline hover:text-blue-900">
              Test Archive of past exams
            </Link>.
          </p>
        </div>

        {/* Black Friday promotion strip */}
        {promotion && (
          <div className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3">
            <p className="text-sm text-red-800">
              <span className="font-semibold">
                {promotion.name}: {promotion.percentOff}% off Pro &amp; the Season Pass
              </span>{' '}
              — ends{' '}
              {promotion.endsAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })}
            </p>
            <Link href="/pricing">
              <Button size="sm" variant="default">View the deal</Button>
            </Link>
          </div>
        )}

        {/* Unsaved-test warning (generation succeeded, library save failed) */}
        {saveWarning && (
          <div className="mb-6">
            <SaveWarningBanner
              message={saveWarning}
              onDismiss={() => setSaveWarning(null)}
            />
          </div>
        )}

        {/* AI Test Generator Section */}
        <Card id="ai-generator" className="mb-8 border-purple-200 bg-gradient-to-r from-purple-50 to-blue-50">
          <CardHeader className="pb-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-6 w-6 text-purple-600" />
              <CardTitle>AI Test Generator</CardTitle>
            </div>
            <CardDescription>
              Generate 100% original practice questions using AI. Choose any Science Olympiad topic and difficulty level.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {/* Topic */}
              <div>
                <Label htmlFor="gen-topic" className="text-sm">Topic <span className="text-red-500">*</span></Label>
                <select
                  id="gen-topic"
                  value={genConfig.topic}
                  onChange={(e) => {
                    const topic = e.target.value;
                    // An event that runs in one division only is pre-selected
                    // for that division; the user can still change it.
                    const eventDivision = SEASON_2027_DIVISIONS[topic];
                    setGenConfig({
                      ...genConfig,
                      topic,
                      division: eventDivision === 'B' || eventDivision === 'C' ? eventDivision : genConfig.division,
                    });
                  }}
                  className={`mt-1 flex h-10 w-full rounded-md border bg-white px-3 py-2 text-sm ${!genConfig.topic ? 'border-gray-300' : 'border-purple-400'}`}
                >
                  <option value="">Select Topic...</option>
                  {DEFAULT_TOPICS.map((topic) => (
                    <option key={topic} value={topic}>{topic}</option>
                  ))}
                </select>
              </div>

              {/* Difficulty */}
              <div>
                <Label htmlFor="gen-difficulty" className="text-sm">Difficulty</Label>
                <select
                  id="gen-difficulty"
                  value={genConfig.difficulty}
                  onChange={(e) => setGenConfig({ ...genConfig, difficulty: e.target.value as 'Invitational' | 'Regional' | 'State' | 'National' })}
                  className="mt-1 flex h-10 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="Invitational">Invitational</option>
                  <option value="Regional">Regional</option>
                  <option value="State">State</option>
                  <option value="National">National</option>
                </select>
              </div>

              {/* Division: the same event can cover different material in B and C */}
              <div>
                <Label htmlFor="gen-division" className="text-sm">Division</Label>
                <select
                  id="gen-division"
                  value={genConfig.division}
                  onChange={(e) => setGenConfig({ ...genConfig, division: e.target.value as 'B' | 'C' | 'both' })}
                  className="mt-1 flex h-10 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="both">B &amp; C (shared content)</option>
                  <option value="B">Division B</option>
                  <option value="C">Division C</option>
                </select>
              </div>

              {/* Question Count - 30/40 are Pro-only, visible to everyone */}
              <div>
                <Label htmlFor="gen-count" className="text-sm">
                  Questions
                  {!session?.user?.isPro && (
                    <span className="ml-1 text-xs text-amber-600">(30–40 with Pro)</span>
                  )}
                </Label>
                <select
                  id="gen-count"
                  value={genConfig.questionCount}
                  onChange={(e) =>
                    setGenConfig({ ...genConfig, questionCount: parseInt(e.target.value, 10) })
                  }
                  className="mt-1 flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <option value={5}>5 questions</option>
                  <option value={10}>10 questions</option>
                  <option value={30}>
                    30 questions{!session?.user?.isPro ? ' — Pro' : ''}
                  </option>
                  <option value={40}>
                    40 questions{!session?.user?.isPro ? ' — Pro' : ''}
                  </option>
                </select>
              </div>

              {/* Optional focus inside the topic */}
              <div>
                <Label htmlFor="gen-subtopic" className="text-sm">
                  Subtopic <span className="text-xs text-gray-500">(optional)</span>
                </Label>
                <Input
                  id="gen-subtopic"
                  type="text"
                  maxLength={80}
                  value={genConfig.subtopic}
                  onChange={(e) => setGenConfig({ ...genConfig, subtopic: e.target.value })}
                  placeholder="e.g. optics, plate tectonics"
                  className="mt-1"
                />
              </div>

              {/* Generate Button */}
              <div className="flex items-end">
                <Button
                  onClick={handleGenerateTest}
                  disabled={isGenerating}
                  className="w-full gap-2 bg-purple-600 hover:bg-purple-700"
                >
                  {isGenerating ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {genProgress
                        ? `Generating ${genProgress.current}/${genProgress.total}...`
                        : 'Generating...'}
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      Generate
                    </>
                  )}
                </Button>
              </div>
            </div>

            {genConfig.topic && (
              <p className="mt-3 text-sm text-purple-700">
                Will generate {genConfig.questionCount} {genConfig.difficulty.toLowerCase()} questions for {genConfig.topic}
                {genConfig.division !== 'both' ? ` (Division ${genConfig.division})` : ''}
                {genConfig.subtopic.trim() ? ` — ${genConfig.subtopic.trim()}` : ''}
              </p>
            )}

            <label className="mt-3 flex items-center gap-2 text-sm text-gray-600 select-none">
              <input
                type="checkbox"
                checked={rememberAiPrefs}
                onChange={(e) => setRememberAiPrefs(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300 text-purple-600 focus:ring-purple-500"
              />
              Remember my selections on this device
            </label>
          </CardContent>
        </Card>

        {/* PDF-Inspired Test Generator */}
        {pdfSources.length > 0 && (
          <Card className="mb-8 border-blue-200 bg-gradient-to-r from-blue-50 to-indigo-50">
            <CardHeader className="pb-2">
              <div className="flex items-center gap-2">
                <FileText className="h-6 w-6 text-blue-600" />
                <CardTitle>Exam-Inspired Generator</CardTitle>
              </div>
              <CardDescription>
                Generate original questions based on real Science Olympiad exam structures. We analyze format, topic distribution, and difficulty - then create 100% NEW questions.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {/* Important Notice */}
              <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-md flex gap-2">
                <AlertCircle className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
                <div className="text-sm text-amber-800">
                  <strong>How it works:</strong> We do NOT copy, reproduce, or show any actual exam questions.
                  Instead, we analyze the exam&apos;s structure (topics covered, question types, difficulty level)
                  and generate entirely original questions that follow a similar format.
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {/* Exam Source Selection */}
                <div className="lg:col-span-2">
                  <Label htmlFor="pdf-source" className="text-sm">Select Exam Structure <span className="text-red-500">*</span></Label>
                  <select
                    id="pdf-source"
                    value={selectedPdfSource}
                    onChange={(e) => {
                      const sourceId = e.target.value;
                      setSelectedPdfSource(sourceId);
                      // An event that runs in one division only is pre-selected
                      // for that division; the user can still change it.
                      const topic = pdfSources.find((source) => source.id === sourceId)?.topic ?? '';
                      const eventDivision = SEASON_2027_DIVISIONS[topic];
                      if (eventDivision === 'B' || eventDivision === 'C') setPdfDivision(eventDivision);
                    }}
                    className={`mt-1 flex h-10 w-full rounded-md border bg-white px-3 py-2 text-sm ${!selectedPdfSource ? 'border-gray-300' : 'border-blue-400'}`}
                  >
                    <option value="">Choose an exam structure...</option>
                    {pdfSources.map((source) => (
                      <option key={source.id} value={source.id}>
                        {source.name} ({source.level})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Question Count */}
                <div>
                  <Label htmlFor="pdf-count" className="text-sm">Questions</Label>
                  <Input
                    id="pdf-count"
                    type="number"
                    min="5"
                    max="40"
                    value={pdfQuestionCount}
                    onChange={(e) => setPdfQuestionCount(parseInt(e.target.value) || 20)}
                    className="mt-1"
                  />
                </div>

                {/* Division: the same event can cover different material in B and C */}
                <div>
                  <Label htmlFor="pdf-division" className="text-sm">Division</Label>
                  <select
                    id="pdf-division"
                    value={pdfDivision}
                    onChange={(e) => setPdfDivision(e.target.value as 'B' | 'C' | 'both')}
                    className="mt-1 flex h-10 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="both">B &amp; C (shared content)</option>
                    <option value="B">Division B</option>
                    <option value="C">Division C</option>
                  </select>
                </div>

                {/* Optional focus inside the topic */}
                <div>
                  <Label htmlFor="pdf-subtopic" className="text-sm">
                    Subtopic <span className="text-xs text-gray-500">(optional)</span>
                  </Label>
                  <Input
                    id="pdf-subtopic"
                    type="text"
                    maxLength={80}
                    value={pdfSubtopic}
                    onChange={(e) => setPdfSubtopic(e.target.value)}
                    placeholder="e.g. optics, plate tectonics"
                    className="mt-1"
                  />
                </div>
              </div>

              <label className="mt-3 flex items-center gap-2 text-sm text-gray-600 select-none">
                <input
                  type="checkbox"
                  checked={rememberPdfPrefs}
                  onChange={(e) => setRememberPdfPrefs(e.target.checked)}
                  className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                Remember my selections on this device
              </label>

              {/* Selected Source Info */}
              {selectedSourceInfo && (
                <div className="mt-4 p-3 bg-blue-100 rounded-md">
                  <p className="text-sm text-blue-900">
                    <strong>Topic:</strong> {selectedSourceInfo.topic} |
                    <strong> Level:</strong> {selectedSourceInfo.level} |
                    <strong> Year:</strong> {selectedSourceInfo.year}
                  </p>
                  <p className="text-xs text-blue-700 mt-1">{selectedSourceInfo.description}</p>
                  <p className="text-xs text-blue-600 mt-2">
                    <strong>Source:</strong> {selectedSourceInfo.source} —{' '}
                    <a
                      href={selectedSourceInfo.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:text-blue-800"
                    >
                      Browse Test Exchange ↗
                    </a>
                  </p>
                </div>
              )}

              {/* Generate Button */}
              <div className="mt-4">
                <Button
                  onClick={handleGenerateFromPdf}
                  disabled={isPdfGenerating || !selectedPdfSource}
                  className="gap-2 bg-blue-600 hover:bg-blue-700"
                >
                  {isPdfGenerating ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Analyzing structure & generating...
                    </>
                  ) : (
                    <>
                      <FileText className="h-4 w-4" />
                      Generate Original Test
                    </>
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Import from PDF Section */}
        <Card className="mb-8 border-blue-200 bg-gradient-to-r from-blue-50 to-indigo-50">
          <CardHeader className="pb-4">
            <div className="flex items-center gap-2">
              <FolderOpen className="h-6 w-6 text-blue-600" />
              <CardTitle>Import from PDF</CardTitle>
            </div>
            <CardDescription className="text-base">
              Find real Science Olympiad tests at the{' '}
              <a
                href="https://scioly.org/wiki/Test_Exchange_Archive"
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 hover:text-blue-800 underline font-medium inline-flex items-center gap-1"
              >
                Test Exchange Archive
                <ExternalLink className="h-3 w-3" />
              </a>
              {' '}— hundreds of real tests from invitationals, regionals, and states. Then import them below:
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4 sm:grid-cols-2">
              {/* Upload PDF */}
              <div className="p-4 rounded-lg border border-green-200 bg-white">
                <div className="flex items-center gap-2 mb-2">
                  <Upload className="h-5 w-5 text-green-600" />
                  <h3 className="font-semibold text-gray-900">Upload PDF</h3>
                </div>
                <p className="text-sm text-gray-600 mb-3">
                  Upload a PDF file from your computer
                </p>
                <Button
                  onClick={() => handleProtectedNavigation('/pdf-parser')}
                  className="w-full gap-2 bg-green-600 hover:bg-green-700"
                  size="sm"
                >
                  <Upload className="h-4 w-4" />
                  Upload PDF
                </Button>
              </div>

              {/* Import from URL */}
              <div className="p-4 rounded-lg border border-orange-200 bg-white">
                <div className="flex items-center gap-2 mb-2">
                  <Download className="h-5 w-5 text-orange-600" />
                  <h3 className="font-semibold text-gray-900">Import from URL</h3>
                </div>
                <p className="text-sm text-gray-600 mb-3">
                  Paste a link (Google Drive supported!)
                </p>
                <Button
                  onClick={() => handleProtectedNavigation('/import')}
                  className="w-full gap-2 bg-orange-600 hover:bg-orange-700"
                  size="sm"
                >
                  <Download className="h-4 w-4" />
                  Import URL
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Test Archive: tests and keys that tournaments share on Google Drive */}
        <Card className="mb-8 border-teal-200 bg-gradient-to-r from-teal-50 to-cyan-50">
          <CardHeader className="pb-4">
            <div className="flex items-center gap-2">
              <Library className="h-6 w-6 text-teal-600" />
              <CardTitle>Test Archive</CardTitle>
            </div>
            <CardDescription className="text-base">
              {archive
                ? `${archive.total.toLocaleString('en-US')} files across ${archive.events} Science Olympiad events, from real tournaments: past tests, answer keys, and answer sheets. Pick an event, season, or tournament, then take a test online or open the original on Google Drive.`
                : 'Past Science Olympiad tests, answer keys, and answer sheets from real tournaments. Pick an event, season, or tournament, then take a test online or open the original on Google Drive.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-3">
            <Link href="/test-archive" className="inline-block">
              <Button className="gap-2 bg-teal-600 hover:bg-teal-700" size="sm">
                <Library className="h-4 w-4" />
                Browse the Test Archive
              </Button>
            </Link>
            <span className="text-sm text-gray-500">Free to browse. Taking a test online needs a free account.</span>
          </CardContent>
        </Card>

        {/* Ad after generators - only when real content is loaded (AdSense policy) */}
        {!isLoading && tests.length > 0 && (
          <>
            <AdSenseScript />
            {process.env.NEXT_PUBLIC_GOOGLE_AD_SLOT_1 && (
              <HorizontalAd adSlot={process.env.NEXT_PUBLIC_GOOGLE_AD_SLOT_1} className="mb-8" />
            )}
          </>
        )}

        {/* Stats Cards */}
        <div className="mb-8 grid gap-4 sm:grid-cols-3">
          <Card>
            <CardContent className="flex items-center gap-4 p-6">
              <div className="rounded-full bg-blue-100 p-3">
                <FileQuestion className="h-6 w-6 text-blue-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{tests.length}</p>
                <p className="text-sm text-gray-600">Available Tests</p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-center gap-4 p-6">
              <div className="rounded-full bg-green-100 p-3">
                <BookOpen className="h-6 w-6 text-green-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">
                  {tests.reduce((sum, t) => sum + t.questionCount, 0)}
                </p>
                <p className="text-sm text-gray-600">Total Questions</p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-center gap-4 p-6">
              <div className="rounded-full bg-purple-100 p-3">
                <Target className="h-6 w-6 text-purple-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">
                  {new Set(tests.map(t => t.topic)).size || availableTopics.length}
                </p>
                <p className="text-sm text-gray-600">Events Covered</p>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Browse Tests History Section */}
        <div className="mb-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <History className="h-6 w-6 text-blue-600" />
              <h2 className="text-2xl font-bold text-gray-900">Browse Tests History</h2>
            </div>
            {(selectedTopic || debouncedSearch || onlyMyTests) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSelectedTopic(null);
                  setSearchInput('');
                  setOnlyMyTests(false);
                }}
              >
                Clear Filters
              </Button>
            )}
          </div>
          <p className="text-gray-600">View your test results or retake any test</p>

          {/* Search + Ownership Filter */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <Input
                type="search"
                placeholder="Search tests by title, description, or topic..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="pl-10"
                aria-label="Search tests"
              />
            </div>
            {/* Open to visitors too: the questions already exist, so nothing is generated */}
            <QuickPracticeButton
              topics={availableTopics.length > 0 ? availableTopics : DEFAULT_TOPICS}
              preferredTopic={selectedTopic}
              disabled={startingTestId !== null}
              onStart={(test) => void handleStartTest(test)}
            />
            {session?.user && (
              <>
                {streak && streak.current > 0 && (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full bg-orange-50 px-3 py-1.5 text-sm font-medium text-orange-700 shrink-0"
                    title={`Best streak: ${streak.longest} ${daysWord(streak.longest)} · ${streak.activeDays} active ${daysWord(streak.activeDays)}`}
                  >
                    <Flame className="h-4 w-4" />
                    {streak.current}-day streak
                    {/* The title above is hover-only; say it for screen readers too */}
                    <span className="sr-only">
                      , best {streak.longest} {daysWord(streak.longest)}, {streak.activeDays} active {daysWord(streak.activeDays)}
                    </span>
                  </span>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2 shrink-0"
                  onClick={() => router.push('/?mistakes=1')}
                >
                  <Target className="h-4 w-4" />
                  Review Mistakes
                </Button>
                <Button
                  variant={onlyMyTests ? 'default' : 'outline'}
                  size="sm"
                  className="gap-2 shrink-0"
                  onClick={() => setOnlyMyTests(!onlyMyTests)}
                  aria-pressed={onlyMyTests}
                >
                  <UserCircle2 className="h-4 w-4" />
                  My Tests Only
                </Button>
              </>
            )}
          </div>

          {/* Topic Filter */}
          <div>
            <h3 className="text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
              <Beaker className="h-4 w-4" />
              Filter by Topic
            </h3>
            <div className="flex gap-2 overflow-x-auto pb-2">
              <Button
                variant={selectedTopic === null ? 'default' : 'outline'}
                size="sm"
                onClick={() => setSelectedTopic(null)}
              >
                All Topics
              </Button>
              {(availableTopics.length > 0 ? availableTopics : DEFAULT_TOPICS).slice(0, 10).map((topic) => (
                <Button
                  key={topic}
                  variant={selectedTopic === topic ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setSelectedTopic(topic)}
                >
                  {topic}
                </Button>
              ))}
              {(availableTopics.length > 10 || DEFAULT_TOPICS.length > 10) && (
                <select
                  className="h-9 rounded-md border border-gray-300 bg-white px-3 text-sm"
                  value={selectedTopic || ''}
                  onChange={(e) => setSelectedTopic(e.target.value || null)}
                >
                  <option value="">More...</option>
                  {(availableTopics.length > 0 ? availableTopics : DEFAULT_TOPICS).slice(10).map((topic) => (
                    <option key={topic} value={topic}>{topic}</option>
                  ))}
                </select>
              )}
            </div>
          </div>
        </div>

        {/* Test Grid with History */}
        {isLoading || isLoadingHistory ? (
          <Card>
            <CardContent className="py-12 text-center">
              <RefreshCw className="mx-auto h-12 w-12 animate-spin text-gray-400" />
              <p className="mt-4 text-lg font-medium text-gray-900">Loading tests...</p>
            </CardContent>
          </Card>
        ) : tests.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center">
              <FileQuestion className="mx-auto h-12 w-12 text-gray-400" />
              <p className="mt-4 text-lg font-medium text-gray-900">
                {selectedTopic || debouncedSearch || onlyMyTests
                  ? 'No tests match your filters'
                  : 'No tests available'}
              </p>
              <p className="mt-2 text-gray-600">
                {selectedTopic || debouncedSearch || onlyMyTests
                  ? 'Try adjusting your search or filters'
                  : 'Get started by generating tests or importing from URLs'}
              </p>
              {(selectedTopic || debouncedSearch || onlyMyTests) ? (
                <div className="mt-6 flex justify-center">
                  <Button
                    variant="outline"
                    className="gap-2"
                    onClick={() => {
                      setSelectedTopic(null);
                      setSearchInput('');
                      setOnlyMyTests(false);
                    }}
                  >
                    <RotateCcw className="h-4 w-4" />
                    Clear Filters
                  </Button>
                </div>
              ) : (
                <div className="mt-6 flex gap-3 justify-center flex-wrap">
                  <Button
                    className="gap-2"
                    onClick={() => handleProtectedNavigation('/import')}
                  >
                    <Download className="h-4 w-4" />
                    Import from URL
                  </Button>
                  <Button
                    variant="outline"
                    className="gap-2"
                    onClick={() => handleProtectedNavigation('/pdf-parser')}
                  >
                    <Upload className="h-4 w-4" />
                    Upload PDF
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {tests.map((test) => {
              const lastResult = getLatestResultForTest(test.id);
              return (
                <Card
                  key={test.id}
                  className="transition-all hover:shadow-lg"
                >
                  <CardHeader>
                    <div className="flex items-start justify-between">
                      {/* Not a heading: 100+ repeated card titles as <h3>
                          diluted the page's heading structure for crawlers. */}
                      <p className="text-lg font-semibold leading-none tracking-tight text-gray-900">
                        {test.title}
                      </p>
                      <Badge className={getDifficultyColor(test.difficulty)}>
                        {test.difficulty}
                      </Badge>
                    </div>
                    <CardDescription>{test.description}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 text-sm text-gray-600">
                        <FileQuestion className="h-4 w-4" />
                        <span>{test.questionCount} questions</span>
                      </div>
                      <div className="flex items-center gap-2 text-sm text-gray-600">
                        <Clock className="h-4 w-4" />
                        <span>{Math.round(test.totalTime / 60)} minutes</span>
                      </div>
                      <div className="flex items-center gap-2 text-sm text-gray-600">
                        <Target className="h-4 w-4" />
                        <span>{test.totalPoints} points</span>
                      </div>
                      <div className="flex flex-wrap gap-2 mt-2">
                        <Badge variant="outline">{test.topic}</Badge>
                        {test.region && (
                          <Badge variant="outline" className="flex items-center gap-1">
                            <MapPin className="h-3 w-3" />
                            {test.region}
                          </Badge>
                        )}
                        <Badge variant="outline">{test.year}</Badge>
                      </div>
                    </div>

                    {/* Last Result Display */}
                    {lastResult && (
                      <div className="mt-4 p-3 bg-gray-50 rounded-lg border">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-sm font-medium text-gray-700">Last Result</span>
                          <Badge className={getGradeColor(lastResult.percentage)}>
                            {getGrade(lastResult.percentage)} ({lastResult.percentage}%)
                          </Badge>
                        </div>
                        <div className="flex items-center gap-4 text-xs text-gray-500">
                          <span className="flex items-center gap-1">
                            <Trophy className="h-3 w-3" />
                            {lastResult.score}/{lastResult.totalPoints} pts
                          </span>
                          <span className="flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {formatHistoryTime(lastResult.timeSpent)}
                          </span>
                          <span className="flex items-center gap-1">
                            <Calendar className="h-3 w-3" />
                            {formatHistoryDate(lastResult.completedAt)}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Action Buttons */}
                    <div className="mt-4 flex gap-2">
                      <Button
                        onClick={() => handleStartTest(test)}
                        disabled={startingTestId !== null}
                        className="flex-1 gap-2"
                        variant={lastResult ? 'outline' : 'default'}
                      >
                        {startingTestId === test.id ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Loading...
                          </>
                        ) : (
                          <>
                            <RotateCcw className="h-4 w-4" />
                            {lastResult ? 'Retake' : 'Start Test'}
                          </>
                        )}
                      </Button>
                      {lastResult && (
                        <Link href="/history" className="flex-1">
                          <Button variant="secondary" className="w-full gap-2">
                            <Eye className="h-4 w-4" />
                            View History
                          </Button>
                        </Link>
                      )}
                      {test.userId && test.userId === session?.user?.id && (
                        <>
                          {/* A share link opens one private test by link. A public test is
                              already open to everyone, so revoking a link could not keep the
                              promise the confirmation makes. */}
                          {test.isPublic !== true && (
                            <ShareTestButton testId={test.id} disabled={startingTestId !== null} />
                          )}
                          <ExportPdfButton
                            testId={test.id}
                            label="PDF"
                            variant="outline"
                            className="gap-2"
                          />
                        </>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {/* Upgrade / limit dialog - shared by the free-tier usage cap and the
            Pro-only question-count gate */}
        {limitModal && (
          <ProFeatureModal
            open
            title={limitModal.title}
            message={limitModal.body}
            onClose={() => setLimitModal(null)}
          />
        )}

        {/* Ad before footer - only when real content is loaded (AdSense policy) */}
        {!isLoading && tests.length > 0 && process.env.NEXT_PUBLIC_GOOGLE_AD_SLOT_2 && (
          <HorizontalAd adSlot={process.env.NEXT_PUBLIC_GOOGLE_AD_SLOT_2} className="mt-8" />
        )}
      </div>
    </div>
  );
}
