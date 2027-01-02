/**
 * @jest-environment jsdom
 *
 * QuickPracticeButton: choose an event and a length; the server returns a
 * short test of random questions and the library starts it.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { QuickPracticeButton } from '@/components/scioly/quick-practice-button';
import type { Test } from '@/lib/types';

const mockRequest = jest.fn();
// Only the request is replaced; the panel still reads the real counts
jest.mock('@/lib/quick-practice', () => ({
  ...jest.requireActual('@/lib/quick-practice'),
  requestQuickPractice: (...args: unknown[]) => mockRequest(...args),
}));
jest.mock('lucide-react', () => ({
  Zap: () => <span data-testid="zap-icon" />,
  Loader2: () => <span data-testid="loader-icon" />,
}));

const topics = ['Anatomy', 'Astronomy', 'Botany'];

// Named for what it is: a variable called `test` would shadow Jest's own
const practice: Test = {
  id: 'quick-1', year: 2026, title: 'Quick practice: Astronomy', description: '',
  difficulty: 'Regional', totalTime: 900, totalPoints: 10, topic: 'Astronomy', questions: [],
};

/** Render, open the panel, and return the callback that starts the test. */
function openPanel(props: Partial<React.ComponentProps<typeof QuickPracticeButton>> = {}) {
  const onStart = jest.fn();
  render(<QuickPracticeButton topics={topics} onStart={onStart} {...props} />);
  fireEvent.click(screen.getByRole('button', { name: /Quick Practice/i }));
  return onStart;
}

describe('QuickPracticeButton', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRequest.mockResolvedValue(practice);
  });

  test('the panel is closed until the button is pressed, and Cancel closes it', () => {
    render(<QuickPracticeButton topics={topics} onStart={jest.fn()} />);
    const trigger = screen.getByRole('button', { name: /Quick Practice/i });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  test('opens on the event the library has selected, with focus on it', () => {
    openPanel({ preferredTopic: 'Botany' });

    const event = screen.getByRole('combobox', { name: 'Event' });
    expect(event).toHaveValue('Botany');
    expect(event).toHaveFocus();
  });

  test('starts a practice with the chosen event and length', async () => {
    const onStart = openPanel();

    fireEvent.change(screen.getByRole('combobox', { name: 'Event' }), { target: { value: 'Astronomy' } });
    fireEvent.click(screen.getByRole('button', { name: '10' }));
    fireEvent.click(screen.getByRole('button', { name: /Start practice/i }));

    await waitFor(() => expect(onStart).toHaveBeenCalledWith(practice));
    expect(mockRequest).toHaveBeenCalledWith({ topic: 'Astronomy', division: 'both', count: 10 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('asks for no division, because the library does not divide its questions', () => {
    openPanel();

    expect(screen.queryByText('Division')).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Questions' })).toBeInTheDocument();
  });

  test('does not start a practice that was drawn after the panel was dismissed', async () => {
    let finish!: (test: Test) => void;
    mockRequest.mockReturnValue(new Promise<Test>((resolve) => { finish = resolve; }));
    const onStart = openPanel();

    fireEvent.click(screen.getByRole('button', { name: /Start practice/i }));
    expect(screen.getByRole('button', { name: /Starting…/ })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    await act(async () => { finish(practice); });

    expect(onStart).not.toHaveBeenCalled();
  });

  test('can draw again after a dismissed draw, and starts that one', async () => {
    let finish!: (test: Test) => void;
    mockRequest.mockReturnValueOnce(new Promise<Test>((resolve) => { finish = resolve; }));
    const onStart = openPanel();

    fireEvent.click(screen.getByRole('button', { name: /Start practice/i }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await act(async () => { finish(practice); });

    mockRequest.mockResolvedValue(practice);
    fireEvent.click(screen.getByRole('button', { name: /Quick Practice/i }));
    fireEvent.click(screen.getByRole('button', { name: /Start practice/i }));

    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
  });

  test('shows the reason when there is nothing to serve, and stays open', async () => {
    mockRequest.mockRejectedValue(new Error('No practice questions are available for this event yet.'));
    const onStart = openPanel();

    fireEvent.click(screen.getByRole('button', { name: /Start practice/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('No practice questions are available');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onStart).not.toHaveBeenCalled();
  });

  test('Escape closes the panel', () => {
    openPanel();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('is disabled when the library has no questions to draw from', () => {
    render(<QuickPracticeButton topics={[]} onStart={jest.fn()} />);

    expect(screen.getByRole('button', { name: /Quick Practice/i })).toBeDisabled();
  });
});
