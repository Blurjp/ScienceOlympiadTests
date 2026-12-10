/**
 * @jest-environment jsdom
 *
 * ReportQuestionButton: the inline "report this question" form.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ReportQuestionButton } from '@/components/scioly/report-question-button';

jest.mock('lucide-react', () => ({
  Flag: () => <span data-testid="flag-icon" />,
  Loader2: () => <span data-testid="loader-icon" />,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <a href="/login">{children}</a>,
}));

const validBody = {
  testId: 'test-1',
  questionId: 'q-1',
  reason: 'wrong-answer',
};

function mockFetch(response: { status: number; body?: unknown; reject?: boolean }) {
  const fetchMock = jest.fn();
  if (response.reject) fetchMock.mockRejectedValueOnce(new Error('offline'));
  else fetchMock.mockResolvedValueOnce({ ok: response.status < 400, status: response.status, json: async () => response.body });
  global.fetch = fetchMock as never;
  return fetchMock;
}

function openForm() {
  fireEvent.click(screen.getByRole('button', { name: /Report/i }));
  return screen.getByRole('button', { name: /Send report/i });
}

describe('ReportQuestionButton', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.alert = jest.fn();
  });

  test('the form is closed until the button is pressed, and Cancel closes it', () => {
    render(<ReportQuestionButton testId="test-1" questionId="q-1" />);
    expect(screen.queryByRole('button', { name: /Send report/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Report/i }));
    expect(screen.getByRole('button', { name: /Send report/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(screen.queryByRole('button', { name: /Send report/i })).not.toBeInTheDocument();
  });

  test('sends the chosen reason and the trimmed comment, then thanks the user', async () => {
    const fetchMock = mockFetch({ status: 200, body: { success: true, duplicate: false } });
    render(<ReportQuestionButton testId="test-1" questionId="q-1" />);
    const send = openForm();

    fireEvent.change(screen.getByLabelText(/What is wrong/i), { target: { value: 'typo' } });
    fireEvent.change(screen.getByLabelText(/Details/i), { target: { value: '  "alveoli" is misspelled  ' } });
    fireEvent.click(send);

    expect(await screen.findByRole('status')).toHaveTextContent('Thanks — our team will review this question.');
    expect(fetchMock).toHaveBeenCalledWith('/api/question-reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        testId: 'test-1',
        questionId: 'q-1',
        reason: 'typo',
        comment: '"alveoli" is misspelled',
      }),
    });
    expect(screen.queryByRole('button', { name: /Report/i })).not.toBeInTheDocument();
  });

  test('omits an empty comment', async () => {
    const fetchMock = mockFetch({ status: 200, body: { success: true, duplicate: false } });
    render(<ReportQuestionButton testId="test-1" questionId="q-1" />);
    const send = openForm();

    fireEvent.click(send);

    await screen.findByRole('status');
    expect(JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body)).toEqual(validBody);
  });

  test('acknowledges a repeat report', async () => {
    mockFetch({ status: 200, body: { success: true, duplicate: true } });
    render(<ReportQuestionButton testId="test-1" questionId="q-1" />);

    fireEvent.click(openForm());

    expect(await screen.findByRole('status')).toHaveTextContent('You already reported this question');
  });

  test('asks a signed-out user to sign in instead of reporting', async () => {
    const fetchMock = mockFetch({ status: 401, body: { signInRequired: true } });
    render(<ReportQuestionButton testId="test-1" questionId="q-1" />);

    fireEvent.click(openForm());

    expect(await screen.findByRole('status')).toHaveTextContent('to report questions.');
    expect(screen.getByRole('link', { name: /Sign in/i })).toHaveAttribute('href', '/login');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('shows the server error and keeps the form open', async () => {
    mockFetch({ status: 400, body: { error: 'reason must be one of: wrong-answer' } });
    render(<ReportQuestionButton testId="test-1" questionId="q-1" />);

    fireEvent.click(openForm());

    await waitFor(() => expect(window.alert).toHaveBeenCalledWith('reason must be one of: wrong-answer'));
    expect(screen.getByRole('button', { name: /Send report/i })).toBeInTheDocument();
  });

  test('reports a network failure', async () => {
    mockFetch({ status: 0, reject: true });
    render(<ReportQuestionButton testId="test-1" questionId="q-1" />);

    fireEvent.click(openForm());

    await waitFor(() =>
      expect(window.alert).toHaveBeenCalledWith('Could not send the report. Please try again.')
    );
  });
});
