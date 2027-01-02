/**
 * @jest-environment jsdom
 *
 * ResultsScreen: the attempt is saved once on mount, and the library is told
 * when it has been stored, so what the library derives from history (the
 * practice streak, latest scores) is not left stale.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { ResultsScreen } from '@/components/scioly/results-screen';
import type { Test } from '@/lib/types';

jest.mock('next-auth/react', () => ({
  useSession: () => ({ data: null, status: 'unauthenticated', update: async () => null }),
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

// The reviewed questions and their actions have their own tests; stubs keep
// this file about the save that happens on mount
jest.mock('@/components/scioly/question-display', () => ({
  QuestionDisplay: () => <div data-testid="question" />,
}));
jest.mock('@/components/scioly/export-pdf-button', () => ({ ExportPdfButton: () => null }));
jest.mock('@/components/scioly/explain-answer-button', () => ({ ExplainAnswerButton: () => null }));
jest.mock('@/components/scioly/report-question-button', () => ({ ReportQuestionButton: () => null }));

// Named for its subject: a variable called `test` would shadow Jest's own
const anatomy: Test = {
  id: 'test-1', year: 2026, title: 'Anatomy', description: 'Practice', difficulty: 'Regional',
  totalTime: 180, totalPoints: 2, topic: 'Anatomy',
  questions: [
    {
      id: 'q-1', type: 'multiple-choice', question: 'Which organ pumps blood?',
      options: ['Lung', 'Heart'], correctAnswer: 'B', points: 1, category: 'Circulation',
    },
    {
      id: 'q-2', type: 'short-answer', question: 'Name the largest organ',
      correctAnswer: 'Skin', points: 1, category: 'Integumentary',
    },
  ],
};
// A choice is stored as the option's text, the same form the key resolves to
const answers = [{ questionId: 'q-1', answer: 'Heart' }];

function mockSave(ok: boolean) {
  const fetchMock = jest.fn().mockResolvedValue({ ok, json: async () => ({}) });
  global.fetch = fetchMock as never;
  return fetchMock;
}

function renderScreen(onResultSaved: () => void) {
  return render(
    <ResultsScreen
      test={anatomy}
      userAnswers={answers}
      timeSpent={95}
      userId="user-1"
      onRetakeTest={jest.fn()}
      onBackToHome={jest.fn()}
      onResultSaved={onResultSaved}
    />
  );
}

describe('ResultsScreen saving the attempt', () => {
  test('tells the library once the attempt is stored', async () => {
    const fetchMock = mockSave(true);
    const onResultSaved = jest.fn();

    renderScreen(onResultSaved);

    await waitFor(() => expect(onResultSaved).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/save-result');
    expect(JSON.parse(init.body)).toMatchObject({
      testId: 'test-1', score: 1, totalPoints: 2, percentage: 50, timeSpent: 95, answers,
    });
    // Signed in: the attempt is in the account's history, nothing to point out
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  test('records every question of a quick practice, so one never reached can be reviewed', async () => {
    const fetchMock = mockSave(true);
    const quickPractice: Test = { ...anatomy, id: 'quick-abc-1', title: 'Quick practice: Anatomy' };

    render(
      <ResultsScreen
        test={quickPractice}
        // The student answered the first question and never reached the second
        userAnswers={[{ questionId: 'q-1', answer: 'Heart' }]}
        timeSpent={95}
        onRetakeTest={jest.fn()}
        onBackToHome={jest.fn()}
      />
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0];
    // No stored test lists a quick practice's questions, so the attempt must
    expect(JSON.parse(init.body).answers).toEqual([
      { questionId: 'q-1', answer: 'Heart' },
      { questionId: 'q-2', answer: '' },
    ]);
  });

  test('tells a signed-out visitor that no history will show the attempt, with a way to sign in', async () => {
    mockSave(true);

    render(
      <ResultsScreen
        test={anatomy}
        userAnswers={answers}
        timeSpent={95}
        onRetakeTest={jest.fn()}
        onBackToHome={jest.fn()}
      />
    );

    expect(await screen.findByRole('status')).toHaveTextContent('to save your results and build a streak.');
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  });

  test('does not tell the library when the attempt could not be saved', async () => {
    mockSave(false);
    const onResultSaved = jest.fn();

    renderScreen(onResultSaved);

    expect(
      await screen.findByText('This attempt could not be saved to your history.')
    ).toBeInTheDocument();
    expect(onResultSaved).not.toHaveBeenCalled();
  });

  test('saves once, even when the parent re-renders with a new callback', async () => {
    const fetchMock = mockSave(true);
    const onResultSaved = jest.fn();
    const { rerender } = renderScreen(onResultSaved);
    await waitFor(() => expect(onResultSaved).toHaveBeenCalledTimes(1));

    // The library passes an inline function, a new one on every render
    rerender(
      <ResultsScreen
        test={anatomy}
        userAnswers={answers}
        timeSpent={95}
        userId="user-1"
        onRetakeTest={jest.fn()}
        onBackToHome={jest.fn()}
        onResultSaved={() => onResultSaved()}
      />
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onResultSaved).toHaveBeenCalledTimes(1);
  });
});
