/**
 * @jest-environment jsdom
 *
 * TestViewer: "Submit Test" asks first, in the page. It used to be a native
 * window.confirm(), which blocks the page and is dismissed silently by
 * browsers and automation that do not handle dialogs, so submitting became a
 * no-op for them.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { TestViewer } from '@/components/scioly/test-viewer';
import type { Test } from '@/lib/types';

// The question, the clock and the export have their own tests
jest.mock('@/components/scioly/question-display', () => ({
  QuestionDisplay: ({
    question,
    onAnswerChange,
  }: {
    question: { id: string };
    onAnswerChange: (answer: string) => void;
  }) => (
    <div>
      <span data-testid="question-id">{question.id}</span>
      <button onClick={() => onAnswerChange('A')}>Answer A</button>
    </div>
  ),
}));
jest.mock('@/components/scioly/timer', () => ({
  Timer: ({ isRunning, onToggle }: { isRunning: boolean; onToggle: () => void }) => (
    <div>
      <span data-testid="timer-state">{isRunning ? 'running' : 'paused'}</span>
      <button onClick={onToggle}>Toggle timer</button>
    </div>
  ),
}));
jest.mock('@/components/scioly/export-pdf-button', () => ({ ExportPdfButton: () => null }));

const quiz: Test = {
  id: 'test-1', year: 2026, title: 'Anatomy', description: '', difficulty: 'Regional',
  totalTime: 120, totalPoints: 2, topic: 'Anatomy',
  questions: [
    { id: 'q-1', type: 'short-answer', question: 'Q1?', correctAnswer: 'A', points: 1, category: 'Circulation' },
    { id: 'q-2', type: 'short-answer', question: 'Q2?', correctAnswer: 'A', points: 1, category: 'Circulation' },
  ],
};

/** Open the test and move to its last question, the only one with "Submit Test". */
function openLastQuestion(onSubmit = jest.fn()) {
  render(<TestViewer test={quiz} onSubmit={onSubmit} onBack={jest.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Next/i }));
  return { onSubmit, submit: screen.getByRole('button', { name: /Submit Test/i }) };
}

const clock = () => screen.getByTestId('timer-state');

describe('TestViewer submitting', () => {
  beforeEach(() => {
    window.confirm = jest.fn();
  });

  test('asks first, in the page, and "Keep working" submits nothing', () => {
    const { onSubmit, submit } = openLastQuestion();

    fireEvent.click(submit);

    expect(screen.getByRole('alert')).toHaveTextContent('Are you sure you want to submit your test?');
    expect(screen.getByRole('button', { name: /Keep working/i })).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Keep working/i }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Submit Test/i })).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();
    // A native dialog is what made submitting a silent no-op for unattended browsers
    expect(window.confirm).not.toHaveBeenCalled();
  });

  test('submits the answers and the time spent once confirmed', () => {
    const onSubmit = jest.fn();
    render(<TestViewer test={quiz} onSubmit={onSubmit} onBack={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Answer A' }));
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Answer A' }));

    fireEvent.click(screen.getByRole('button', { name: /Submit Test/i }));
    fireEvent.click(screen.getByRole('button', { name: /Submit test/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [answers, timeSpent] = onSubmit.mock.calls[0];
    expect(answers).toEqual([
      { questionId: 'q-1', answer: 'A' },
      { questionId: 'q-2', answer: 'A' },
    ]);
    expect(timeSpent).toBe(0);
    expect(window.confirm).not.toHaveBeenCalled();
  });

  test('the clock does not run while the question is on screen', () => {
    const { submit } = openLastQuestion();
    expect(clock()).toHaveTextContent('running');

    fireEvent.click(submit);
    expect(clock()).toHaveTextContent('paused');

    fireEvent.click(screen.getByRole('button', { name: /Keep working/i }));
    expect(clock()).toHaveTextContent('running');
  });

  test('a clock the visitor had paused stays paused afterwards', () => {
    const { submit } = openLastQuestion();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle timer' }));

    fireEvent.click(submit);
    fireEvent.click(screen.getByRole('button', { name: /Keep working/i }));

    expect(clock()).toHaveTextContent('paused');
  });

  test('Escape closes the question without submitting', () => {
    const { onSubmit, submit } = openLastQuestion();

    fireEvent.click(submit);
    fireEvent.keyDown(screen.getByRole('group'), { key: 'Escape' });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Submit Test/i })).toHaveFocus();
  });

  test('leaving the last question closes the question and restarts the clock', () => {
    const { onSubmit, submit } = openLastQuestion();

    fireEvent.click(submit);
    fireEvent.click(screen.getByRole('button', { name: /Previous/i }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(clock()).toHaveTextContent('running');
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    expect(screen.getByRole('button', { name: /Submit Test/i })).toBeInTheDocument();
  });
});

test('Next comes right after the question, before the much taller original page', () => {
  const source = { file: 'f1', page: 1, pages: 3, figure: true };
  const questions = quiz.questions.map((question) => ({ ...question, source }));
  render(<TestViewer test={{ ...quiz, questions }} onSubmit={jest.fn()} onBack={jest.fn()} />);

  const next = screen.getByRole('button', { name: 'Next' });
  const page = screen.getByRole('region', { name: 'Original page' });
  expect(next.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(next.closest('.sticky')).not.toBeNull();
});
