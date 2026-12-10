/**
 * @jest-environment jsdom
 *
 * ShareTestButton: create a link, copy it, revoke it.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ShareTestButton } from '@/components/scioly/share-test-button';

jest.mock('lucide-react', () => ({
  Copy: () => <span data-testid="copy-icon" />,
  Link2: () => <span data-testid="link-icon" />,
  Loader2: () => <span data-testid="loader-icon" />,
  Unlink: () => <span data-testid="unlink-icon" />,
}));

const LINK = 'https://example.com/?test=t1&share=tok';

const writeText = jest.fn().mockResolvedValue(undefined);

function mockFetch(responses: { ok: boolean; body?: unknown; reject?: boolean }[]) {
  const fetchMock = jest.fn();
  for (const response of responses) {
    if (response.reject) fetchMock.mockRejectedValueOnce(new Error('offline'));
    else fetchMock.mockResolvedValueOnce({ ok: response.ok, json: async () => response.body });
  }
  global.fetch = fetchMock as never;
  return fetchMock;
}

/**
 * Press Share, wait for the link to be copied, then end the 2-second
 * "Copied" flash by advancing the clock, so the button reads "Copy link".
 */
async function share() {
  fireEvent.click(screen.getByRole('button', { name: /^Share$/i }));
  await screen.findByText('Copied');
  act(() => { jest.advanceTimersByTime(2000); });
  await screen.findByRole('button', { name: /Copy link/i });
}

describe('ShareTestButton', () => {
  beforeEach(() => {
    // The "Copied" flash is a real 2-second timer. Drive it by hand: waiting
    // on wall-clock time made this file most of the suite's run time, with a
    // thin margin between the flash and the polling timeout.
    jest.useFakeTimers();
    jest.clearAllMocks();
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    window.alert = jest.fn();
    window.confirm = jest.fn(() => true);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('creates the link on first use and copies it to the clipboard', async () => {
    const fetchMock = mockFetch([{ ok: true, body: { url: LINK } }]);
    render(<ShareTestButton testId="t1" />);

    fireEvent.click(screen.getByRole('button', { name: /^Share$/i }));

    // The link is copied the moment it exists
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/tests/t1/share', { method: 'POST' });
    expect(writeText).toHaveBeenCalledWith(LINK);
  });

  test('copies the same link again without another request', async () => {
    const fetchMock = mockFetch([{ ok: true, body: { url: LINK } }]);
    render(<ShareTestButton testId="t1" />);
    await share();

    fireEvent.click(screen.getByRole('button', { name: /Copy link/i }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  test('shows the server error and stays on "Share" when the link cannot be created', async () => {
    mockFetch([{ ok: false, body: { error: 'Test not found' } }]);
    render(<ShareTestButton testId="t1" />);

    fireEvent.click(screen.getByRole('button', { name: /^Share$/i }));

    await waitFor(() => expect(window.alert).toHaveBeenCalledWith('Test not found'));
    expect(screen.getByRole('button', { name: /^Share$/i })).toBeInTheDocument();
  });

  test('reports a network failure', async () => {
    mockFetch([{ ok: false, reject: true }]);
    render(<ShareTestButton testId="t1" />);

    fireEvent.click(screen.getByRole('button', { name: /^Share$/i }));

    await waitFor(() =>
      expect(window.alert).toHaveBeenCalledWith('Could not create a share link. Please try again.')
    );
  });

  test('revokes the link after confirmation and returns to "Share"', async () => {
    const fetchMock = mockFetch([
      { ok: true, body: { url: LINK } },
      { ok: true, body: { success: true } },
    ]);
    render(<ShareTestButton testId="t1" />);
    await share();

    fireEvent.click(screen.getByRole('button', { name: /Revoke share link/i }));

    await waitFor(() => expect(screen.getByRole('button', { name: /^Share$/i })).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledWith('/api/tests/t1/share', { method: 'DELETE' });
  });

  test('keeps the link when the confirmation is cancelled', async () => {
    window.confirm = jest.fn(() => false);
    const fetchMock = mockFetch([{ ok: true, body: { url: LINK } }]);
    render(<ShareTestButton testId="t1" />);
    await share();

    fireEvent.click(screen.getByRole('button', { name: /Revoke share link/i }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Copy link/i })).toBeInTheDocument();
  });

  test('tells the user when revoking fails', async () => {
    const fetchMock = mockFetch([
      { ok: true, body: { url: LINK } },
      { ok: false, body: { error: 'Failed to revoke share' } },
    ]);
    render(<ShareTestButton testId="t1" />);
    await share();

    fireEvent.click(screen.getByRole('button', { name: /Revoke share link/i }));

    await waitFor(() => expect(window.alert).toHaveBeenCalledWith('Failed to revoke share'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: /Copy link/i })).toBeInTheDocument();
  });

  test('falls back to a prompt when the clipboard is blocked', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    window.prompt = jest.fn();
    mockFetch([{ ok: true, body: { url: LINK } }]);
    render(<ShareTestButton testId="t1" />);

    fireEvent.click(screen.getByRole('button', { name: /^Share$/i }));

    // No copy happened, so the button never flashes "Copied"
    expect(await screen.findByRole('button', { name: /Copy link/i })).toBeInTheDocument();
    expect(window.prompt).toHaveBeenCalledWith('Copy this link:', LINK);
    expect(screen.queryByText('Copied')).not.toBeInTheDocument();
  });

  test('can be disabled from the outside', () => {
    render(<ShareTestButton testId="t1" disabled />);
    expect(screen.getByRole('button', { name: /^Share$/i })).toBeDisabled();
  });
});
