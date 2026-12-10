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

// Forwards the href the component passes, so an assertion on it can fail
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

jest.mock('next-auth/react', () => ({ useSession: jest.fn() }));

import { useSession } from 'next-auth/react';

const mockSession = useSession as jest.Mock;

const validBody = {
  questionId: 'q-1',
  reason: 'wrong-answer',
};

const signedIn = { status: 'authenticated', data: { user: { id: 'user-1' } } };
const signedOut = { status: 'unauthenticated', data: null };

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
    mockSession.mockReturnValue({ status: 'authenticated', data: { user: { id: 'user-1' } } });
    window.alert = jest.fn();
  });

  test('a visitor who is not signed in is told up front, with no form to fill in', () => {
    mockSession.mockReturnValue(signedOut);
    const fetchMock = mockFetch({ status: 200, body: { success: true, duplicate: false } });
    render(<ReportQuestionButton questionId="q-1" />);

    expect(screen.getByRole('link', { name: /Sign in/i })).toHaveAttribute('href', '/login');
    expect(screen.queryByRole('button', { name: /Report/i })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('waits until it is known whether the visitor is signed in', () => {
    mockSession.mockReturnValue({ status: 'loading', data: null });
    render(<ReportQuestionButton questionId="q-1" />);

    const report = screen.getByRole('button', { name: /Report/i });
    expect(report).toBeDisabled();
    fireEvent.click(report);
    expect(screen.queryByRole('button', { name: /Send report/i })).not.toBeInTheDocument();
  });

  test('moves focus to the sign-in line when the session lapses under an open form', () => {
    mockSession.mockReturnValue(signedIn);
    const { rerender } = render(<ReportQuestionButton questionId="q-1" />);
    openForm();

    mockSession.mockReturnValue(signedOut);
    rerender(<ReportQuestionButton questionId="q-1" />);

    expect(screen.queryByRole('button', { name: /Send report/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Sign in/i }).closest('p')).toHaveFocus();
  });

  test('offers the form again once the session says signed in after a 401', async () => {
    mockSession.mockReturnValue(signedIn);
    mockFetch({ status: 401, body: { signInRequired: true } });
    const { rerender } = render(<ReportQuestionButton questionId="q-1" />);
    fireEvent.click(openForm());
    expect(await screen.findByRole('link', { name: /Sign in/i })).toBeInTheDocument();

    // The session catches up with the server, then the visitor signs in (in another tab)
    mockSession.mockReturnValue(signedOut);
    rerender(<ReportQuestionButton questionId="q-1" />);
    expect(screen.getByRole('link', { name: /Sign in/i })).toBeInTheDocument();
    mockSession.mockReturnValue(signedIn);
    rerender(<ReportQuestionButton questionId="q-1" />);

    expect(screen.queryByRole('link', { name: /Sign in/i })).not.toBeInTheDocument();
    // The line that had focus is gone; the form's trigger takes it back
    expect(screen.getByRole('button', { name: 'Report' })).toHaveFocus();
    expect(screen.getByRole('button', { name: /Send report/i })).toBeInTheDocument();
  });

  test('moves focus to the sign-in line each time it appears', async () => {
    mockSession.mockReturnValue(signedIn);
    mockFetch({ status: 401, body: { signInRequired: true } });
    const { rerender } = render(<ReportQuestionButton questionId="q-1" />);

    // First 401, then the form comes back, then a second one
    fireEvent.click(openForm());
    await waitFor(() => expect(screen.getByRole('link', { name: /Sign in/i }).closest('p')).toHaveFocus());
    mockSession.mockReturnValue(signedOut);
    rerender(<ReportQuestionButton questionId="q-1" />);
    mockSession.mockReturnValue(signedIn);
    rerender(<ReportQuestionButton questionId="q-1" />);
    mockFetch({ status: 401, body: { signInRequired: true } });
    fireEvent.click(screen.getByRole('button', { name: /Send report/i }));

    await waitFor(() => expect(screen.getByRole('link', { name: /Sign in/i }).closest('p')).toHaveFocus());
  });

  test('Cancel returns keyboard focus to the Report button', () => {
    render(<ReportQuestionButton questionId="q-1" />);
    const trigger = screen.getByRole('button', { name: /Report/i });

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));

    expect(trigger).toHaveFocus();
  });

  test('a submitted report leaves keyboard focus on the confirmation', async () => {
    mockFetch({ status: 200, body: { success: true, duplicate: false } });
    render(<ReportQuestionButton questionId="q-1" />);

    fireEvent.click(openForm());

    expect(await screen.findByRole('status')).toHaveFocus();
  });

  test('the form is closed until the button is pressed, and Cancel closes it', () => {
    render(<ReportQuestionButton questionId="q-1" />);
    expect(screen.queryByRole('button', { name: /Send report/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Report/i }));
    expect(screen.getByRole('button', { name: /Send report/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(screen.queryByRole('button', { name: /Send report/i })).not.toBeInTheDocument();
  });

  test('sends the chosen reason and the trimmed comment, then thanks the user', async () => {
    const fetchMock = mockFetch({ status: 200, body: { success: true, duplicate: false } });
    render(<ReportQuestionButton questionId="q-1" />);
    const send = openForm();

    fireEvent.change(screen.getByLabelText(/What is wrong/i), { target: { value: 'typo' } });
    fireEvent.change(screen.getByLabelText(/Details/i), { target: { value: '  "alveoli" is misspelled  ' } });
    fireEvent.click(send);

    expect(await screen.findByRole('status')).toHaveTextContent('Thanks — our team will review this question.');
    expect(fetchMock).toHaveBeenCalledWith('/api/question-reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionId: 'q-1',
        reason: 'typo',
        comment: '"alveoli" is misspelled',
      }),
    });
    expect(screen.queryByRole('button', { name: /Report/i })).not.toBeInTheDocument();
  });

  test('omits an empty comment', async () => {
    const fetchMock = mockFetch({ status: 200, body: { success: true, duplicate: false } });
    render(<ReportQuestionButton questionId="q-1" />);
    const send = openForm();

    fireEvent.click(send);

    await screen.findByRole('status');
    expect(JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body)).toEqual(validBody);
  });

  test('acknowledges a repeat report', async () => {
    mockFetch({ status: 200, body: { success: true, duplicate: true } });
    render(<ReportQuestionButton questionId="q-1" />);

    fireEvent.click(openForm());

    expect(await screen.findByRole('status')).toHaveTextContent('You already reported this question');
  });

  test('asks a signed-out user to sign in instead of reporting', async () => {
    const fetchMock = mockFetch({ status: 401, body: { signInRequired: true } });
    render(<ReportQuestionButton questionId="q-1" />);

    fireEvent.click(openForm());

    expect(await screen.findByRole('status')).toHaveTextContent('to report questions.');
    expect(screen.getByRole('link', { name: /Sign in/i })).toHaveAttribute('href', '/login');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('shows the server error and keeps the form open', async () => {
    mockFetch({ status: 400, body: { error: 'reason must be one of: wrong-answer' } });
    render(<ReportQuestionButton questionId="q-1" />);

    fireEvent.click(openForm());

    await waitFor(() => expect(window.alert).toHaveBeenCalledWith('reason must be one of: wrong-answer'));
    expect(screen.getByRole('button', { name: /Send report/i })).toBeInTheDocument();
  });

  test('reports a network failure', async () => {
    mockFetch({ status: 0, reject: true });
    render(<ReportQuestionButton questionId="q-1" />);

    fireEvent.click(openForm());

    await waitFor(() =>
      expect(window.alert).toHaveBeenCalledWith('Could not send the report. Please try again.')
    );
  });
});
