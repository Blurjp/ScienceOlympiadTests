/**
 * An unfinished test, kept in this browser tab so a refresh does not lose it.
 *
 * sessionStorage, not localStorage: students share computers, and an
 * unfinished test should not outlive the tab it was taken in. The test is
 * written once and its progress separately, because the clock saves every
 * second and the questions do not change.
 */
import type { Test, UserAnswer } from './types';

const TEST_KEY = 'soa:unfinished-test';
const PROGRESS_KEY = 'soa:unfinished-test-progress';

export interface TestProgress {
  answers: UserAnswer[];
  questionIndex: number;
  timeRemaining: number;
  isTimerRunning: boolean;
}

export function saveUnfinishedTest(test: Test): void {
  try {
    sessionStorage.removeItem(PROGRESS_KEY);
    sessionStorage.setItem(TEST_KEY, JSON.stringify(test));
  } catch {
    // Storage is full or blocked: the test still works, without this
    clearUnfinishedTest();
  }
}

export function saveTestProgress(testId: string, progress: TestProgress): void {
  try {
    sessionStorage.setItem(PROGRESS_KEY, JSON.stringify({ testId, ...progress }));
  } catch {
    // As above
  }
}

export function clearUnfinishedTest(): void {
  try {
    sessionStorage.removeItem(TEST_KEY);
    sessionStorage.removeItem(PROGRESS_KEY);
  } catch {
    // Nothing was stored
  }
}

export function loadUnfinishedTest(): { test: Test; progress: TestProgress } | null {
  try {
    const test = JSON.parse(sessionStorage.getItem(TEST_KEY) || 'null') as Test | null;
    const saved = JSON.parse(sessionStorage.getItem(PROGRESS_KEY) || 'null');
    if (!test?.id || !Array.isArray(test.questions) || test.questions.length === 0) return null;
    if (!saved || saved.testId !== test.id || !Array.isArray(saved.answers)) return null;
    const time = Number(saved.timeRemaining);
    if (!Number.isFinite(time) || time <= 0) return null;
    const index = Number.isInteger(saved.questionIndex) ? saved.questionIndex : 0;
    return {
      test,
      progress: {
        answers: saved.answers,
        questionIndex: Math.min(Math.max(index, 0), test.questions.length - 1),
        timeRemaining: Math.min(time, test.totalTime),
        isTimerRunning: saved.isTimerRunning !== false,
      },
    };
  } catch {
    return null;
  }
}
