export interface Question {
  id: string;
  type: 'multiple-choice' | 'short-answer' | 'diagram' | 'calculation';
  question: string;
  options?: string[];
  correctAnswer: string;
  points: number;
  category: string;
  /** Where the question is printed, for tests converted from the Test Archive. */
  source?: QuestionSource;
}

/** Pages of a Drive file, shown on request; no copy of them is stored. */
export interface QuestionSource {
  /** Drive file id of the test. */
  file: string;
  /** 1-based page the question is printed on. */
  page: number;
  pages: number;
  /** The question cannot be answered without a picture on the page. */
  figure?: boolean;
  /** The test's separate image sheet, when the tournament published one. */
  images?: { file: string; pages: number };
}

export type Difficulty = 'Invitational' | 'Regional' | 'State' | 'National';

export type Region = 'Invitational' | 'Regionals' | 'States' | 'Nationals';

export interface Test {
  id: string;
  year: number;
  title: string;
  description: string;
  questions: Question[];
  difficulty: Difficulty;
  totalTime: number; // in seconds
  totalPoints: number;
  topic: string;
  region?: Region;
  /** Owner of the test (null for seeded/shared tests) */
  userId?: string | null;
  /** Whether the test appears in the shared public library. Private tests
   * (third-party imports) are only served to their owner or an admin. */
  isPublic?: boolean;
  /** Admin-set search-indexing flag for the per-test page. Never derived
   * at render time; see lib/curated-tests.ts and /api/admin/tests. */
  indexable?: boolean;
}

/**
 * Lightweight test representation for listings. Carries everything the
 * browse grid and stats need (including question count) without embedding
 * every question - keeps the homepage payload small.
 */
export interface TestSummary {
  id: string;
  year: number;
  title: string;
  description: string | null;
  difficulty: string;
  totalTime: number;
  totalPoints: number;
  topic: string;
  region?: string;
  userId?: string | null;
  questionCount: number;
  /** Row updated_at, when available (used for sitemap lastmod). */
  updatedAt?: string;
  /** Search-indexing flag for per-test pages (admin toggle only). */
  indexable?: boolean;
  /** Whether the test is in the public library. Sharing is for private tests. */
  isPublic?: boolean;
  /** Division the test targets: 'B', 'C', or 'BC' (both). Absent when unknown. */
  division?: string;
  /** Tournament a past exam came from (Test Archive imports). */
  tournament?: string;
}

export interface UserAnswer {
  questionId: string;
  answer: string;
}

export interface TestResult {
  testId: string;
  score: number;
  totalPoints: number;
  percentage: number;
  answers: UserAnswer[];
  correctAnswers: number;
  totalQuestions: number;
  timeSpent: number;
  completedAt: Date;
}

export type ViewType = 'browse' | 'test' | 'results' | 'parser';
