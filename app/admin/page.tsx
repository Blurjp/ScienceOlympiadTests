'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { signIn, signOut } from 'next-auth/react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Users,
  Sparkles,
  DollarSign,
  Activity,
  LogOut,
  Lock,
  RefreshCw,
  TrendingUp,
  Clock,
  Search,
  Chrome,
  ChevronDown,
  Mail,
  Send,
  Eye,
  X,
  Flag,
  BadgeCheck,
} from 'lucide-react';
import { QUESTION_REPORT_REASON_BADGES, type QuestionReportReason } from '@/lib/question-reports';
import {
  DEFAULT_WIN_BACK_CAMPAIGN,
  WIN_BACK_CAMPAIGNS,
  type WinBackCampaign,
  type WinBackCampaignInfo,
} from '@/lib/win-back-campaigns';
import { isProSubscription } from '@/lib/subscription-status';

interface AdminStats {
  totalUsers: number;
  /** Accounts with Pro right now, by the rule sign-in uses. */
  proUsers: number;
  usersToday: number;
  usersThisWeek: number;
  usersThisMonth: number;
  totalTests: number;
  testsGenerated: number;
  testsCompleted: number;
  totalTokensUsed: number;
  totalCost: number;
  apiCallsToday: number;
}

interface UsageByDay {
  date: string;
  calls: number;
  tokens: number;
  cost: number;
}

interface TopicStat {
  topic: string;
  count: number;
  tokens: number;
}

interface AdminUser {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  provider: string | null;
  createdAt: string;
  subscriptionStatus: string;
  /** Null for a Season Pass; set for a monthly subscription. */
  subscriptionId: string | null;
  subscriptionCurrentPeriodEnd: string | null;
  testsCompleted: number;
  avgScore: number;
  testsCreated: number;
  aiGenerations: number;
  apiCalls: number;
  lastActive: string | null;
}

interface RecentApiCall {
  id: number;
  endpoint: string;
  model: string | null;
  totalTokens: number;
  costUsd: number;
  topic: string | null;
  difficulty: string | null;
  success: boolean;
  createdAt: string;
}

type Tab = 'overview' | 'users' | 'activity' | 'tests' | 'winback' | 'reports';

/** A "this question is wrong" report from the results screen. */
interface QuestionReportInfo {
  id: string;
  testId: string;
  questionId: string;
  reason: QuestionReportReason;
  comment: string | null;
  questionText: string | null;
  /** The question's choices as they were when it was reported. */
  options: string[] | null;
  /** The stored answer key as it was when it was reported. */
  correctAnswer: string | null;
  testTitle: string | null;
  createdAt: string | null;
}

interface AdminTestSummary {
  id: string;
  topic: string;
  difficulty: string;
  title: string;
  questionCount: number;
  indexable?: boolean;
}

interface WinBackCandidateInfo {
  id: string;
  email: string;
  name: string | null;
  lastActive: string | null;
  newTestsCount: number;
  newTestTitles: string[];
}

interface WinBackSendRecord {
  id: number;
  email: string;
  newTestsCount: number;
  note: string | null;
  status: string;
  campaign: WinBackCampaign;
  createdAt: string;
}

interface WinBackPreview {
  campaign: WinBackCampaign;
  campaigns: WinBackCampaignInfo[];
  inactiveDays: number;
  cooldownDays: number;
  dailyCap: number;
  sentLast24h: number;
  resendConfigured: boolean;
  audienceCount: number;
  candidates: WinBackCandidateInfo[];
  recentSends: WinBackSendRecord[];
  recentFeedback: FeedbackRecordInfo[];
}

interface FeedbackRecordInfo {
  id: number;
  userId: string | null;
  email: string | null;
  score: number;
  comment: string | null;
  context: string;
  createdAt: string;
}

interface WinBackSendResult {
  dryRun: boolean;
  sent?: number;
  failed?: number;
  attempted?: number;
  wouldSend?: number;
  remainingCap?: number;
  skippedByCap?: number;
  skippedUnknown?: number;
  error?: string;
}

interface WinBackEmailPreview {
  preview: boolean;
  email: string;
  subject: string;
  html: string;
  text: string;
}

/** The name of the email a send carried. Sends from before there was a
 * choice were all the "new tests" email. */
function campaignLabel(id: string | undefined): string {
  return WIN_BACK_CAMPAIGNS.find((campaign) => campaign.id === id)?.label ?? 'New practice tests';
}

function timeAgo(dateStr: string | null): string {
  if (!dateStr) return 'Never';
  const date = new Date(dateStr.includes('T') ? dateStr : dateStr.replace(' ', 'T') + 'Z');
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (Number.isNaN(seconds)) return 'Never';
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return '—';
  const date = new Date(dateStr.includes('T') ? dateStr : dateStr.replace(' ', 'T') + 'Z');
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function StatusBadge({
  status,
  subscriptionId,
  periodEnd,
}: {
  status: string;
  subscriptionId: string | null;
  periodEnd: string | null;
}) {
  if (status === 'active') {
    // The rule sign-in uses, so this badge reads "Pro" for exactly the
    // accounts the Pro count includes
    const expired = !isProSubscription({
      subscriptionStatus: status,
      subscriptionId,
      subscriptionCurrentPeriodEnd: periodEnd,
    });
    return (
      <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${expired ? 'bg-gray-100 text-gray-600' : 'bg-green-100 text-green-700'}`}>
        {expired ? 'Expired' : 'Pro'}
      </span>
    );
  }
  if (status === 'past_due') {
    return <span className="text-xs px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 font-medium">Past Due</span>;
  }
  if (status === 'canceled') {
    return <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-medium">Canceled</span>;
  }
  return <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 font-medium">Free</span>;
}

export default function AdminPage() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [usageByDay, setUsageByDay] = useState<UsageByDay[]>([]);
  const [topicStats, setTopicStats] = useState<TopicStat[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [recentApiCalls, setRecentApiCalls] = useState<RecentApiCall[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [showPasswordLogin, setShowPasswordLogin] = useState(false);
  const [indexableTests, setIndexableTests] = useState<AdminTestSummary[]>([]);
  const [testsLoading, setTestsLoading] = useState(false);
  const [togglingTestId, setTogglingTestId] = useState<string | null>(null);

  // Win-back email campaign state
  const [winBack, setWinBack] = useState<WinBackPreview | null>(null);
  const [winBackLoading, setWinBackLoading] = useState(false);
  // Which email goes out. The audience, the cap, and the cooldown are the
  // same for every campaign.
  const [winBackCampaign, setWinBackCampaign] = useState<WinBackCampaign>(DEFAULT_WIN_BACK_CAMPAIGN);
  const [winBackNote, setWinBackNote] = useState('');
  const [winBackSending, setWinBackSending] = useState(false);
  const [winBackResult, setWinBackResult] = useState<WinBackSendResult | null>(null);
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());
  const [emailPreview, setEmailPreview] = useState<WinBackEmailPreview | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);

  // Question reports ("this question is wrong" from the results screen)
  const [questionReports, setQuestionReports] = useState<QuestionReportInfo[]>([]);
  const [openReportTotal, setOpenReportTotal] = useState(0);
  const [reportsLoading, setReportsLoading] = useState(false);
  const [reportsError, setReportsError] = useState<string | null>(null);
  const [resolvingReportId, setResolvingReportId] = useState<string | null>(null);
  // Only the newest queue request may write; see loadQuestionReports
  const reportsRequest = useRef(0);
  // Counts admin logins on this screen: a request that outlives the session
  // that sent it must not touch the queue
  const adminSession = useRef(0);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  const queueNoticeRef = useRef<HTMLParagraphElement>(null);

  // Resolving or retrying removes the button that had keyboard focus; park
  // it on the line that says what happened, just above the remaining reports
  useEffect(() => {
    if (queueNotice) queueNoticeRef.current?.focus();
  }, [queueNotice]);

  // Default to "all selected" when the audience itself changes; refreshing the
  // same audience must keep the admin's cherry-picked selection.
  const audienceSignature = useRef<string | null>(null);
  useEffect(() => {
    if (winBack?.candidates) {
      const signature = winBack.candidates.map((c) => c.id).sort().join(',');
      if (audienceSignature.current !== signature) {
        audienceSignature.current = signature;
        setSelectedUserIds(new Set(winBack.candidates.map((c) => c.id)));
      }
    }
  }, [winBack]);

  // Only the most recently requested email preview may update the modal
  const previewRequest = useRef(0);

  const selectedCount = winBack
    ? Array.from(selectedUserIds).filter((id) => winBack.candidates.some((c) => c.id === id)).length
    : 0;

  const toggleSelected = (id: string) => {
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllSelected = () => {
    if (!winBack) return;
    const allIds = winBack.candidates.map((c) => c.id);
    const allSelected = allIds.every((id) => selectedUserIds.has(id));
    setSelectedUserIds(allSelected ? new Set() : new Set(allIds));
  };

  const previewEmailFor = async (userId: string) => {
    const requestId = ++previewRequest.current;
    setPreviewLoadingId(userId);
    setEmailPreview(null);
    try {
      const response = await fetch('/api/admin/win-back', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ previewUserId: userId, note: winBackNote, campaign: winBackCampaign }),
      });
      if (requestId !== previewRequest.current) return;
      if (response.ok) {
        setEmailPreview(await response.json());
      } else {
        const data = await response.json().catch(() => ({}));
        window.alert(data.error || 'Preview failed');
      }
    } catch {
      window.alert('Network error loading preview');
    }
    setPreviewLoadingId(null);
  };

  const loadWinBackPreview = async () => {
    setWinBackLoading(true);
    try {
      const response = await fetch('/api/admin/win-back');
      if (response.ok) {
        setWinBack(await response.json());
      }
    } catch (error) {
      console.error('Failed to load win-back preview:', error);
    }
    setWinBackLoading(false);
  };

  /** How many open reports are left, phrased for the queue's status line. */
  const describeOpenReports = (remaining: number) =>
    remaining === 0
      ? 'No open reports remain.'
      : `${remaining} open ${remaining === 1 ? 'report' : 'reports'} remain.`;

  /**
   * Load the queue. `quiet` keeps the current list on screen while it is
   * replaced (after a report is resolved). Resolves to the number of open
   * reports, to null when the queue could not be read, or to undefined when
   * a newer request superseded it and now owns the screen.
   *
   * Only the newest request may write: a slower, older one, or one that
   * outlives the session that asked for it, is dropped.
   */
  const loadQuestionReports = async (options?: { quiet?: boolean }): Promise<number | null | undefined> => {
    const requestId = ++reportsRequest.current;
    if (options?.quiet !== true) {
      setReportsLoading(true);
      // A freshly loaded list states its own count
      setQueueNotice(null);
    }
    setReportsError(null);
    try {
      const response = await fetch('/api/admin/question-reports?status=open&limit=100');
      if (!response.ok) {
        throw new Error(`Reports request failed with ${response.status}`);
      }
      const data = await response.json();
      if (requestId !== reportsRequest.current) return undefined;
      const reports: QuestionReportInfo[] = data.reports || [];
      setQuestionReports(reports);
      const remaining = typeof data.total === 'number' ? data.total : reports.length;
      setOpenReportTotal(remaining);
      return remaining;
    } catch (error) {
      console.error('Failed to load question reports:', error);
      if (requestId !== reportsRequest.current) return undefined;
      // A failed read must never look like an empty queue, nor keep showing
      // a list that may be out of date
      setQuestionReports([]);
      setOpenReportTotal(0);
      setReportsError('Could not load question reports. Retry, or sign in again if your session expired.');
      return null;
    } finally {
      if (requestId === reportsRequest.current) setReportsLoading(false);
    }
  };

  const retryQuestionReports = async () => {
    const remaining = await loadQuestionReports();
    if (typeof remaining === 'number') setQueueNotice(describeOpenReports(remaining));
  };

  const resolveReport = async (id: string) => {
    if (resolvingReportId) return;
    const sessionAtRequest = adminSession.current;
    setResolvingReportId(id);
    try {
      const response = await fetch('/api/admin/question-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (response.ok && sessionAtRequest === adminSession.current) {
        // Reload instead of filtering locally: the list holds only the newest
        // reports, so this is what brings the next ones into view
        const remaining = await loadQuestionReports({ quiet: true });
        if (remaining === null) {
          setQueueNotice('Report resolved, but the queue could not be reloaded.');
        } else if (remaining !== undefined) {
          setQueueNotice(`Report resolved. ${describeOpenReports(remaining)}`);
        }
        // undefined: a newer load superseded this one and speaks for itself
      } else if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        window.alert(data.error || 'Could not resolve the report');
      }
    } catch {
      window.alert('Could not resolve the report');
    }
    setResolvingReportId(null);
  };

  const sendWinBackEmails = async (dryRun: boolean) => {
    if (selectedCount === 0) return;
    if (!dryRun) {
      const campaignName =
        winBack?.campaigns.find((c) => c.id === winBackCampaign)?.label ?? winBackCampaign;
      if (
        !window.confirm(
          `Send the "${campaignName}" email to ${selectedCount} selected user(s)? This cannot be undone.`
        )
      ) {
        return;
      }
    }
    setWinBackSending(true);
    setWinBackResult(null);
    try {
      const response = await fetch('/api/admin/win-back', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dryRun,
          campaign: winBackCampaign,
          note: winBackNote,
          // The server looks through the whole audience whenever recipients are
          // named; the limit only matters for an unfiltered send.
          limit: winBack?.audienceCount ?? 50,
          userIds: Array.from(selectedUserIds),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setWinBackResult({ dryRun, error: data.error || 'Request failed' });
      } else {
        setWinBackResult(data);
        // Refresh preview so cap/sent counts stay accurate after a real send
        if (!dryRun) await loadWinBackPreview();
      }
    } catch {
      setWinBackResult({ dryRun, error: 'Network error' });
    }
    setWinBackSending(false);
  };

  // Check if already authenticated on mount
  useEffect(() => {
    checkAuth();
  }, []);

  const checkAuth = async () => {
    try {
      const response = await fetch('/api/admin/stats?action=overview');
      if (response.ok) {
        setIsAuthenticated(true);
        loadAllData();
      }
    } catch {
      // Not authenticated
    }
    setIsLoading(false);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');

    try {
      const response = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      if (response.ok) {
        setIsAuthenticated(true);
        loadAllData();
      } else {
        const data = await response.json();
        setLoginError(data.error || 'Login failed');
      }
    } catch {
      setLoginError('Login failed. Please try again.');
    }
  };

  const handleLogout = async () => {
    await fetch('/api/admin/logout', { method: 'POST' });
    // Google-session admins must also end that session, or the next auth
    // check simply lets them straight back in.
    await signOut({ redirect: false });
    setIsAuthenticated(false);
    setStats(null);
    setUsageByDay([]);
    setTopicStats([]);
    setUsers([]);
    setRecentApiCalls([]);
    // Reports belong to the admin session that loaded them
    reportsRequest.current += 1;
    adminSession.current += 1;
    setQuestionReports([]);
    setOpenReportTotal(0);
    setReportsError(null);
    setReportsLoading(false);
    setResolvingReportId(null);
    setQueueNotice(null);
    // The next admin starts from the overview, which loads its own data
    setActiveTab('overview');
  };

  const loadAllData = async () => {
    setIsRefreshing(true);
    try {
      const response = await fetch('/api/admin/stats?action=all');
      if (response.ok) {
        const data = await response.json();
        setStats(data.stats);
        setUsageByDay(data.usageByDay || []);
        setTopicStats(data.topicStats || []);
        setUsers(data.users || []);
        setRecentApiCalls(data.recentApiCalls || []);
      }
    } catch (error) {
      console.error('Failed to load data:', error);
    }
    setIsRefreshing(false);
  };

  // SEO indexing toggles: page-eligible public tests with their indexable
  // state. Loaded lazily when the tab opens.
  const loadIndexableTests = async () => {
    setTestsLoading(true);
    try {
      const response = await fetch('/api/admin/tests');
      if (response.ok) {
        const data = await response.json();
        setIndexableTests(data.tests || []);
      }
    } catch (error) {
      console.error('Failed to load tests:', error);
    }
    setTestsLoading(false);
  };

  const toggleIndexable = async (test: AdminTestSummary) => {
    if (togglingTestId) return;
    setTogglingTestId(test.id);
    try {
      const next = !test.indexable;
      const response = await fetch('/api/admin/tests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: test.id, indexable: next }),
      });
      const data = await response.json();
      if (!response.ok) {
        alert(data.error || 'Failed to update');
      } else {
        setIndexableTests((prev) =>
          prev.map((t) => (t.id === test.id ? { ...t, indexable: next } : t))
        );
      }
    } catch (error) {
      console.error('Failed to toggle indexing:', error);
      alert('Failed to update');
    }
    setTogglingTestId(null);
  };

  const filteredUsers = useMemo(() => {
    const query = userSearch.trim().toLowerCase();
    if (!query) return users;
    return users.filter(
      (u) =>
        u.email.toLowerCase().includes(query) ||
        (u.name || '').toLowerCase().includes(query)
    );
  }, [users, userSearch]);

  const activeUsersThisWeek = useMemo(
    () =>
      users.filter((u) => {
        if (!u.lastActive) return false;
        const date = new Date(u.lastActive.includes('T') ? u.lastActive : u.lastActive.replace(' ', 'T') + 'Z');
        return Date.now() - date.getTime() < 7 * 24 * 60 * 60 * 1000;
      }).length,
    [users]
  );

  // Counted with the rule the badges below use, so this is the number of
  // "Pro" badges in the table, without having to count them
  const proUsersInList = useMemo(
    () => users.filter((u) => isProSubscription(u)).length,
    [users]
  );

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-100 flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-gray-100 flex items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <div className="mx-auto w-12 h-12 bg-blue-100 rounded-full flex items-center justify-center mb-4">
              <Lock className="h-6 w-6 text-blue-600" />
            </div>
            <CardTitle>Admin Login</CardTitle>
            <CardDescription>Restricted access — admin account only</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              className="w-full mb-4"
              variant="outline"
              onClick={() => signIn('google', { callbackUrl: '/admin' })}
            >
              <Chrome className="h-4 w-4 mr-2" />
              Continue with Google
            </Button>

            {!showPasswordLogin ? (
              <button
                type="button"
                onClick={() => setShowPasswordLogin(true)}
                className="w-full text-xs text-gray-500 hover:text-gray-700 flex items-center justify-center gap-1"
              >
                Use password instead <ChevronDown className="h-3 w-3" />
              </button>
            ) : (
              <form onSubmit={handleLogin} className="space-y-4 pt-4 border-t">
                <div>
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@example.com"
                    required
                  />
                </div>
                <div>
                  <Label htmlFor="password">Password</Label>
                  <Input
                    id="password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    required
                  />
                </div>
                {loginError && (
                  <p className="text-sm text-red-600">{loginError}</p>
                )}
                <Button type="submit" className="w-full">
                  Login
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-100">
      {/* Header */}
      <div className="bg-white border-b">
        <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Admin Dashboard</h1>
            <p className="text-sm text-gray-500">Users, usage, and analytics</p>
          </div>
          <div className="flex items-center gap-4">
            <Button
              variant="outline"
              size="sm"
              onClick={loadAllData}
              disabled={isRefreshing}
            >
              <RefreshCw className={`h-4 w-4 mr-2 ${isRefreshing ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button variant="outline" size="sm" onClick={handleLogout}>
              <LogOut className="h-4 w-4 mr-2" />
              Logout
            </Button>
          </div>
        </div>
        {/* Tabs */}
        <div className="max-w-7xl mx-auto px-4 flex gap-1">
          {([
            ['overview', 'Overview'],
            ['users', 'Users'],
            ['activity', 'Activity'],
            ['tests', 'SEO Tests'],
            ['reports', 'Reports'],
            ['winback', 'Win-Back'],
          ] as [Tab, string][]).map(([tab, label]) => (
            <button
              key={tab}
              onClick={() => {
                setActiveTab(tab);
                if (tab === 'tests') loadIndexableTests();
                // Reports change as students submit them: always reload
                if (tab === 'reports') loadQuestionReports();
                if (tab === 'winback' && !winBack) loadWinBackPreview();
              }}
              className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${
                activeTab === tab
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 py-8">
        {/* ===================== Overview Tab ===================== */}
        {activeTab === 'overview' && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4 mb-8">
              <Card>
                <CardContent className="pt-6">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-gray-500">Total Users</p>
                      <p className="text-3xl font-bold">{stats?.totalUsers || 0}</p>
                      <p className="text-xs text-green-600 mt-1">
                        +{stats?.usersToday || 0} today
                      </p>
                    </div>
                    <div className="h-12 w-12 bg-blue-100 rounded-full flex items-center justify-center">
                      <Users className="h-6 w-6 text-blue-600" />
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="pt-6">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-gray-500">Pro Users</p>
                      <p className="text-3xl font-bold">{stats?.proUsers || 0}</p>
                      <p className="text-xs text-gray-500 mt-1">
                        {stats?.totalUsers
                          ? `${Math.round(((stats.proUsers || 0) / stats.totalUsers) * 100)}% of all users`
                          : 'of all users'}
                      </p>
                    </div>
                    <div className="h-12 w-12 bg-emerald-100 rounded-full flex items-center justify-center">
                      <BadgeCheck className="h-6 w-6 text-emerald-600" />
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="pt-6">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-gray-500">Tests Generated (AI)</p>
                      <p className="text-3xl font-bold">{stats?.testsGenerated || 0}</p>
                      <p className="text-xs text-gray-500 mt-1">
                        {stats?.testsCompleted || 0} completed
                      </p>
                    </div>
                    <div className="h-12 w-12 bg-purple-100 rounded-full flex items-center justify-center">
                      <Sparkles className="h-6 w-6 text-purple-600" />
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="pt-6">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-gray-500">Total Tokens Used</p>
                      <p className="text-3xl font-bold">
                        {((stats?.totalTokensUsed || 0) / 1000).toFixed(1)}K
                      </p>
                      <p className="text-xs text-gray-500 mt-1">
                        {stats?.apiCallsToday || 0} API calls today
                      </p>
                    </div>
                    <div className="h-12 w-12 bg-orange-100 rounded-full flex items-center justify-center">
                      <Activity className="h-6 w-6 text-orange-600" />
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="pt-6">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-gray-500">Total API Cost</p>
                      <p className="text-3xl font-bold">
                        ${(stats?.totalCost || 0).toFixed(4)}
                      </p>
                      <p className="text-xs text-gray-500 mt-1">
                        OpenAI GPT-4o-mini
                      </p>
                    </div>
                    <div className="h-12 w-12 bg-green-100 rounded-full flex items-center justify-center">
                      <DollarSign className="h-6 w-6 text-green-600" />
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <Card className="lg:col-span-1">
                <CardHeader>
                  <CardTitle className="text-lg flex items-center gap-2">
                    <TrendingUp className="h-5 w-5" />
                    User Growth
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    <div className="flex justify-between items-center">
                      <span className="text-gray-500">Today</span>
                      <span className="font-semibold">{stats?.usersToday || 0}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-gray-500">This Week</span>
                      <span className="font-semibold">{stats?.usersThisWeek || 0}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-gray-500">This Month</span>
                      <span className="font-semibold">{stats?.usersThisMonth || 0}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-gray-500">Active This Week</span>
                      <span className="font-semibold">{activeUsersThisWeek}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-gray-500">Pro Users</span>
                      <span className="font-semibold">{stats?.proUsers || 0}</span>
                    </div>
                    <div className="flex justify-between items-center border-t pt-4">
                      <span className="text-gray-500">Total</span>
                      <span className="font-bold text-lg">{stats?.totalUsers || 0}</span>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card className="lg:col-span-2">
                <CardHeader>
                  <CardTitle className="text-lg flex items-center gap-2">
                    <Sparkles className="h-5 w-5" />
                    Topic Usage
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {topicStats.length === 0 ? (
                    <p className="text-gray-500 text-center py-4">No data yet</p>
                  ) : (
                    <div className="space-y-3 max-h-64 overflow-y-auto">
                      {topicStats.map((topic) => (
                        <div key={topic.topic} className="flex items-center justify-between">
                          <span className="text-sm truncate flex-1">{topic.topic}</span>
                          <div className="flex items-center gap-4">
                            <span className="text-sm text-gray-500">{topic.count} tests</span>
                            <span className="text-xs text-gray-400">{(topic.tokens / 1000).toFixed(1)}K tokens</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          </>
        )}

        {/* ===================== Users Tab ===================== */}
        {activeTab === 'users' && (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle className="text-lg flex items-center gap-2">
                  <Users className="h-5 w-5" />
                  Registered Users
                </CardTitle>
                <CardDescription>
                  {filteredUsers.length} of {users.length} users · {proUsersInList} with Pro
                </CardDescription>
              </div>
              <div className="relative w-64">
                <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <Input
                  placeholder="Search email or name..."
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  className="pl-9"
                />
              </div>
            </CardHeader>
            <CardContent>
              {users.length === 0 ? (
                <p className="text-gray-500 text-center py-4">No users yet</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left text-gray-500">
                        <th className="py-2 pr-4 font-medium">User</th>
                        <th className="py-2 pr-4 font-medium">Registered</th>
                        <th className="py-2 pr-4 font-medium">Status</th>
                        <th className="py-2 pr-4 font-medium text-right">Tests Done</th>
                        <th className="py-2 pr-4 font-medium text-right">Avg Score</th>
                        <th className="py-2 pr-4 font-medium text-right">AI Gens</th>
                        <th className="py-2 pr-4 font-medium text-right">API Calls</th>
                        <th className="py-2 font-medium">Last Active</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredUsers.map((user) => (
                        <tr key={user.id} className="border-b hover:bg-gray-50">
                          <td className="py-3 pr-4">
                            <div className="flex items-center gap-3">
                              {user.image ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={user.image}
                                  alt=""
                                  className="h-8 w-8 rounded-full"
                                  referrerPolicy="no-referrer"
                                />
                              ) : (
                                <div className="h-8 w-8 rounded-full bg-gray-200 flex items-center justify-center text-xs font-medium text-gray-600">
                                  {(user.name || user.email)[0].toUpperCase()}
                                </div>
                              )}
                              <div className="min-w-0">
                                <p className="font-medium truncate">{user.name || 'Unknown'}</p>
                                <p className="text-xs text-gray-500 truncate">{user.email}</p>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 pr-4 whitespace-nowrap text-gray-600">
                            {formatDate(user.createdAt)}
                          </td>
                          <td className="py-3 pr-4">
                            <StatusBadge
                              status={user.subscriptionStatus}
                              subscriptionId={user.subscriptionId}
                              periodEnd={user.subscriptionCurrentPeriodEnd}
                            />
                          </td>
                          <td className="py-3 pr-4 text-right">{user.testsCompleted}</td>
                          <td className="py-3 pr-4 text-right">
                            {user.testsCompleted > 0 ? `${user.avgScore}%` : '—'}
                          </td>
                          <td className="py-3 pr-4 text-right">{user.aiGenerations}</td>
                          <td className="py-3 pr-4 text-right text-gray-500">{user.apiCalls}</td>
                          <td className="py-3 whitespace-nowrap text-gray-600">
                            {timeAgo(user.lastActive)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* ===================== Activity Tab ===================== */}
        {activeTab === 'activity' && (
          <>
            <Card className="mb-8">
              <CardHeader>
                <CardTitle className="text-lg flex items-center gap-2">
                  <Clock className="h-5 w-5" />
                  Recent API Calls
                </CardTitle>
              </CardHeader>
              <CardContent>
                {recentApiCalls.length === 0 ? (
                  <p className="text-gray-500 text-center py-4">No API calls yet</p>
                ) : (
                  <div className="space-y-3 max-h-96 overflow-y-auto">
                    {recentApiCalls.map((call) => (
                      <div key={call.id} className="flex items-center justify-between border-b pb-2">
                        <div>
                          <p className="font-medium text-sm flex items-center gap-2">
                            {call.topic || call.endpoint}
                            {call.success ? (
                              <span className="text-xs bg-green-100 text-green-700 px-1.5 py-0.5 rounded">OK</span>
                            ) : (
                              <span className="text-xs bg-red-100 text-red-700 px-1.5 py-0.5 rounded">FAIL</span>
                            )}
                          </p>
                          <p className="text-xs text-gray-500">
                            {call.difficulty} • {call.totalTokens} tokens • ${call.costUsd.toFixed(4)}
                          </p>
                        </div>
                        <span className="text-xs text-gray-400">
                          {new Date(call.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {usageByDay.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-lg">Daily API Usage (Last 30 Days)</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b">
                          <th className="text-left py-2">Date</th>
                          <th className="text-right py-2">API Calls</th>
                          <th className="text-right py-2">Tokens</th>
                          <th className="text-right py-2">Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {usageByDay.map((day) => (
                          <tr key={day.date} className="border-b">
                            <td className="py-2">{day.date}</td>
                            <td className="text-right py-2">{day.calls}</td>
                            <td className="text-right py-2">{(day.tokens / 1000).toFixed(1)}K</td>
                            <td className="text-right py-2">${day.cost.toFixed(4)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            )}
          </>
        )}

        {/* ===================== SEO Tests Tab ===================== */}
        {activeTab === 'tests' && (
          <>
            <div className="mb-6">
              <h2 className="text-lg font-semibold">Per-test page indexing</h2>
              <p className="text-sm text-gray-600 mt-1">
                Toggle which public test pages search engines may index. The bar:
                public original content, &ge;10 questions (enforced), and a human
                spot-check of the questions (your judgment). Indexed pages get
                <code className="mx-1 px-1 rounded bg-gray-100">index,follow</code>
                + sitemap entries; all others stay
                <code className="mx-1 px-1 rounded bg-gray-100">noindex,follow</code>.
                Changes appear in the sitemap and event pages within an hour.
              </p>
            </div>

            {testsLoading ? (
              <div className="flex justify-center py-12">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
              </div>
            ) : (
              <Card>
                <CardContent className="p-0">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b">
                          <th className="text-left py-2 px-4">Event</th>
                          <th className="text-left py-2">Difficulty</th>
                          <th className="text-left py-2">Test</th>
                          <th className="text-right py-2">Questions</th>
                          <th className="text-right py-2 px-4">Indexed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {indexableTests.map((t) => (
                          <tr key={t.id} className="border-b">
                            <td className="py-2 px-4">{t.topic}</td>
                            <td className="py-2">{t.difficulty}</td>
                            <td className="py-2 max-w-md truncate" title={t.title}>
                              {t.title}
                            </td>
                            <td className="py-2 text-right">
                              {t.questionCount}
                              {t.questionCount < 10 && (
                                <span className="ml-1 text-xs text-gray-400" title="Below the enforced 10-question bar">
                                  (bar)
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-4 text-right">
                              <button
                                onClick={() => toggleIndexable(t)}
                                disabled={togglingTestId === t.id || (!t.indexable && t.questionCount < 10)}
                                className={`px-3 py-1 rounded-full text-xs font-medium ${
                                  t.indexable
                                    ? 'bg-green-100 text-green-700'
                                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                                } disabled:opacity-40 disabled:cursor-not-allowed`}
                              >
                                {togglingTestId === t.id
                                  ? '…'
                                  : t.indexable
                                    ? 'Indexed'
                                    : 'Off'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            )}
          </>
        )}

        {/* ===================== Win-Back Tab ===================== */}
        {activeTab === 'winback' && (
          <>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Mail className="h-5 w-5" />
                  Win-back emails
                </CardTitle>
                <CardDescription>
                  Remind users inactive for 30+ days what they are missing, and ask for feedback.
                  Sends are capped per 24h and every email carries a one-click unsubscribe.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {winBackLoading && !winBack && <p className="text-sm text-gray-500">Loading audience…</p>}

                {winBack && (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="bg-gray-50 rounded-lg p-3">
                        <p className="text-xs text-gray-500">Audience</p>
                        <p className="text-xl font-semibold">{winBack.audienceCount}</p>
                      </div>
                      <div className="bg-gray-50 rounded-lg p-3">
                        <p className="text-xs text-gray-500">Sent (24h)</p>
                        <p className="text-xl font-semibold">
                          {winBack.sentLast24h}
                          <span className="text-sm text-gray-400"> / {winBack.dailyCap}</span>
                        </p>
                      </div>
                      <div className="bg-gray-50 rounded-lg p-3">
                        <p className="text-xs text-gray-500">Inactive threshold</p>
                        <p className="text-xl font-semibold">{winBack.inactiveDays}d</p>
                      </div>
                      <div className="bg-gray-50 rounded-lg p-3">
                        <p className="text-xs text-gray-500">Resend</p>
                        <p className={`text-xl font-semibold ${winBack.resendConfigured ? 'text-green-600' : 'text-red-600'}`}>
                          {winBack.resendConfigured ? 'Ready' : 'No key'}
                        </p>
                      </div>
                    </div>

                    {!winBack.resendConfigured && (
                      <p className="text-sm text-red-600">
                        RESEND_API_KEY is not set — real sends are disabled until it is configured.
                      </p>
                    )}

                    <div>
                      <label htmlFor="winback-campaign" className="block text-sm font-medium text-gray-700 mb-1">
                        Email to send
                      </label>
                      <select
                        id="winback-campaign"
                        value={winBackCampaign}
                        onChange={(e) => {
                          setWinBackCampaign(e.target.value as WinBackCampaign);
                          setWinBackResult(null);
                        }}
                        className="w-full sm:w-72 px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        {winBack.campaigns.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1 text-xs text-gray-500">
                        {winBack.campaigns.find((c) => c.id === winBackCampaign)?.description}{' '}
                        The audience, the daily cap, and the cooldown are the same for every email.
                      </p>
                    </div>

                    <div>
                      <label htmlFor="winback-note" className="block text-sm font-medium text-gray-700 mb-1">
                        Season update note (optional, appended to every email)
                      </label>
                      <textarea
                        id="winback-note"
                        value={winBackNote}
                        onChange={(e) => setWinBackNote(e.target.value)}
                        rows={3}
                        maxLength={500}
                        placeholder="e.g. New Anatomy and Astronomy sets just landed — Regionals are around the corner!"
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" onClick={loadWinBackPreview} disabled={winBackLoading}>
                        <RefreshCw className={`h-4 w-4 mr-2 ${winBackLoading ? 'animate-spin' : ''}`} />
                        Refresh preview
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => sendWinBackEmails(true)}
                        disabled={winBackSending || selectedCount === 0}
                      >
                        Dry run ({selectedCount})
                      </Button>
                      <Button
                        onClick={() => sendWinBackEmails(false)}
                        disabled={winBackSending || selectedCount === 0 || !winBack.resendConfigured}
                      >
                        <Send className="h-4 w-4 mr-2" />
                        {winBackSending ? 'Working…' : `Send ${selectedCount} email${selectedCount === 1 ? '' : 's'}`}
                      </Button>
                    </div>

                    {winBackResult && (
                      <div className={`rounded-lg p-3 text-sm ${winBackResult.error ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>
                        {winBackResult.error
                          ? winBackResult.error
                          : winBackResult.dryRun
                            ? `Dry run OK — would send ${winBackResult.wouldSend} email(s) to your selection (${winBackResult.skippedUnknown ?? 0} no longer eligible, ${winBackResult.skippedByCap ?? 0} held back by daily cap). ${winBackResult.remainingCap ?? 0} cap slots left.`
                            : `Sent ${winBackResult.sent} / attempted ${winBackResult.attempted} (${winBackResult.failed ?? 0} failed${winBackResult.skippedUnknown ? `, ${winBackResult.skippedUnknown} skipped` : ''}). ${winBackResult.remainingCap ?? 0} cap slots left today.`}
                      </div>
                    )}

                    <div>
                      <h3 className="text-sm font-semibold text-gray-700 mb-2">
                        Audience — {selectedCount} of {winBack.audienceCount} selected (first 25 shown)
                      </h3>
                      <div className="overflow-x-auto border border-gray-200 rounded-lg">
                        <table className="w-full text-sm">
                          <thead className="bg-gray-50">
                            <tr>
                              <th className="px-3 py-2 w-10">
                                <input
                                  type="checkbox"
                                  aria-label="Select all"
                                  checked={
                                    winBack.candidates.length > 0 &&
                                    winBack.candidates.every((c) => selectedUserIds.has(c.id))
                                  }
                                  onChange={toggleAllSelected}
                                />
                              </th>
                              <th className="px-3 py-2 text-left font-medium text-gray-600">Email</th>
                              <th className="px-3 py-2 text-left font-medium text-gray-600">Last active</th>
                              <th className="px-3 py-2 text-left font-medium text-gray-600">New tests</th>
                              <th className="px-3 py-2 text-left font-medium text-gray-600">Preview</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {winBack.candidates.slice(0, 25).map((c) => (
                              <tr key={c.id} className={selectedUserIds.has(c.id) ? '' : 'opacity-50'}>
                                <td className="px-3 py-2">
                                  <input
                                    type="checkbox"
                                    aria-label={`Select ${c.email}`}
                                    checked={selectedUserIds.has(c.id)}
                                    onChange={() => toggleSelected(c.id)}
                                  />
                                </td>
                                <td className="px-3 py-2 text-gray-900">{c.email}</td>
                                <td className="px-3 py-2 text-gray-500">{timeAgo(c.lastActive)}</td>
                                <td className="px-3 py-2">
                                  <span className="font-medium">{c.newTestsCount}</span>
                                  {c.newTestTitles.length > 0 && (
                                    <span className="text-gray-400 text-xs ml-2">
                                      {c.newTestTitles.slice(0, 2).join(', ')}
                                      {c.newTestTitles.length > 2 ? '…' : ''}
                                    </span>
                                  )}
                                </td>
                                <td className="px-3 py-2">
                                  <button
                                    type="button"
                                    onClick={() => previewEmailFor(c.id)}
                                    disabled={previewLoadingId === c.id}
                                    className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 text-xs font-medium disabled:opacity-50"
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                    {previewLoadingId === c.id ? 'Loading…' : 'View email'}
                                  </button>
                                </td>
                              </tr>
                            ))}
                            {winBack.candidates.length === 0 && (
                              <tr>
                                <td colSpan={5} className="px-3 py-6 text-center text-gray-500">
                                  No inactive users match right now — nice retention! 🎉
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      {winBack.audienceCount > 25 && (
                        <p className="text-xs text-gray-500 mt-1">
                          Selection actions apply to all {winBack.audienceCount} audience members; the
                          table shows the first 25 — use the header checkbox to select/deselect everyone.
                        </p>
                      )}
                    </div>

                    {winBack.recentSends.length > 0 && (
                      <div>
                        <h3 className="text-sm font-semibold text-gray-700 mb-2">Recent sends</h3>
                        <div className="overflow-x-auto border border-gray-200 rounded-lg">
                          <table className="w-full text-sm">
                            <thead className="bg-gray-50">
                              <tr>
                                <th className="px-3 py-2 text-left font-medium text-gray-600">Email</th>
                                <th className="px-3 py-2 text-left font-medium text-gray-600">Status</th>
                                <th className="px-3 py-2 text-left font-medium text-gray-600">Campaign</th>
                                <th className="px-3 py-2 text-left font-medium text-gray-600">New tests</th>
                                <th className="px-3 py-2 text-left font-medium text-gray-600">Sent</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                              {winBack.recentSends.map((s) => (
                                <tr key={s.id}>
                                  <td className="px-3 py-2 text-gray-900">{s.email}</td>
                                  <td className="px-3 py-2">
                                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${s.status === 'sent' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                      {s.status}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2 text-gray-500">{campaignLabel(s.campaign)}</td>
                                  <td className="px-3 py-2 text-gray-500">{s.newTestsCount}</td>
                                  <td className="px-3 py-2 text-gray-500">{timeAgo(s.createdAt)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                    {winBack.recentFeedback.length > 0 && (                      <div>
                        <h3 className="text-sm font-semibold text-gray-700 mb-2">Recent feedback</h3>
                        <div className="overflow-x-auto border border-gray-200 rounded-lg">
                          <table className="w-full text-sm">
                            <thead className="bg-gray-50">
                              <tr>
                                <th className="px-3 py-2 text-left font-medium text-gray-600">Score</th>
                                <th className="px-3 py-2 text-left font-medium text-gray-600">Comment</th>
                                <th className="px-3 py-2 text-left font-medium text-gray-600">From</th>
                                <th className="px-3 py-2 text-left font-medium text-gray-600">When</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                              {winBack.recentFeedback.map((f) => (
                                <tr key={f.id}>
                                  <td className="px-3 py-2">
                                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${f.score >= 7 ? 'bg-green-100 text-green-700' : f.score >= 4 ? 'bg-yellow-100 text-yellow-700' : 'bg-red-100 text-red-700'}`}>
                                      {f.score}/10
                                    </span>
                                  </td>
                                  <td className="px-3 py-2 text-gray-700 max-w-md">{f.comment || '—'}</td>
                                  <td className="px-3 py-2 text-gray-500">{f.email || 'anonymous'}</td>
                                  <td className="px-3 py-2 text-gray-500">{timeAgo(f.createdAt)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {/* Email preview modal — renders the exact HTML that would be sent */}
                {emailPreview && (
                  <div
                    className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
                    onClick={() => setEmailPreview(null)}
                  >
                    <div
                      className="bg-white rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-start justify-between gap-4 px-5 py-3 border-b border-gray-200">
                        <div className="min-w-0">
                          <p className="text-xs text-gray-500 truncate">To: {emailPreview.email}</p>
                          <p className="text-sm font-semibold text-gray-900 truncate">{emailPreview.subject}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setEmailPreview(null)}
                          className="text-gray-400 hover:text-gray-600 p-1"
                          aria-label="Close preview"
                        >
                          <X className="h-5 w-5" />
                        </button>
                      </div>
                      <iframe
                        title="Win-back email preview"
                        srcDoc={emailPreview.html}
                        className="w-full flex-1 border-0"
                        sandbox=""
                      />
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}

        {activeTab === 'reports' && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Flag className="h-5 w-5" />
                Question Reports
              </CardTitle>
              <CardDescription>
                Problems students reported on the results screen. Each report keeps a copy of
                the question with its choices and answer key, so it can still be checked
                after the test is edited or deleted.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {queueNotice && (
                <p
                  ref={queueNoticeRef}
                  tabIndex={-1}
                  role="status"
                  className="mb-3 text-sm text-gray-700"
                >
                  {queueNotice}
                </p>
              )}
              {reportsLoading ? (
                <p className="text-gray-500 text-center py-4">Loading…</p>
              ) : reportsError ? (
                <div className="py-4 text-center">
                  <p className="text-sm text-red-700" role="alert">{reportsError}</p>
                  <Button onClick={retryQuestionReports} variant="outline" size="sm" className="mt-3">
                    Retry
                  </Button>
                </div>
              ) : questionReports.length === 0 ? (
                <p className="text-gray-500 text-center py-4">No open reports</p>
              ) : (
                <div className="space-y-4">
                  {openReportTotal > questionReports.length && (
                    <p className="text-xs text-gray-500">
                      Showing the newest {questionReports.length} of {openReportTotal} open reports.
                      Resolving one brings the next into view.
                    </p>
                  )}
                  {questionReports.map((report) => (
                    <div key={report.id} className="border-b pb-4">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-gray-900">
                            {report.questionText || '(question no longer exists)'}
                          </p>
                          {report.options && report.options.length > 0 && (
                            <ul className="mt-1 space-y-0.5 pl-5 text-sm text-gray-700">
                              {report.options.map((option, index) => (
                                <li key={index}>
                                  <span className="font-medium">{String.fromCharCode(65 + index)}.</span> {option}
                                </li>
                              ))}
                            </ul>
                          )}
                          {report.correctAnswer && (
                            <p className="mt-1 text-xs text-gray-600">
                              Answer key: <span className="font-medium text-gray-900">{report.correctAnswer}</span>
                            </p>
                          )}
                          <p className="mt-1 text-xs text-gray-500">
                            <span className="rounded bg-red-100 px-1.5 py-0.5 text-red-700">
                              {QUESTION_REPORT_REASON_BADGES[report.reason] ?? report.reason}
                            </span>
                            {' · '}{report.testTitle || '(unknown test)'}
                            {' · '}{timeAgo(report.createdAt)}
                          </p>
                          {report.comment && (
                            <p className="mt-2 rounded-md bg-gray-50 p-2 text-sm text-gray-700">
                              {report.comment}
                            </p>
                          )}
                        </div>
                        <Button
                          onClick={() => resolveReport(report.id)}
                          disabled={resolvingReportId !== null}
                          variant="outline"
                          size="sm"
                          aria-label={`Resolve report ${report.id.slice(-6)} from ${timeAgo(report.createdAt)} on ${report.testTitle || 'a deleted test'}: ${(report.questionText || 'deleted question').slice(0, 60)}`}
                        >
                          {resolvingReportId === report.id ? 'Resolving…' : 'Resolve'}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
