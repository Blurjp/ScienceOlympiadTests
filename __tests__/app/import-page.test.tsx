/**
 * @jest-environment jsdom
 *
 * app/import/page.tsx — the Test Archive hand-off (/import?scraped=<id>):
 * the archived file's URL is resolved from the server by id, anonymous
 * visitors are sent to sign in and come back to the same entry, and signed-in
 * visitors get the import started for them with the archive id attached.
 * Also guards the plain import form: clicking Import posts exactly the typed URL.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ImportPage from '@/app/import/page';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

let mockStatus: 'loading' | 'authenticated' | 'unauthenticated' = 'unauthenticated';
let mockSession: unknown = null;
jest.mock('next-auth/react', () => ({
  useSession: () => ({ data: mockSession, status: mockStatus }),
}));

const ENTRY = {
  id: 42,
  topic: 'Astronomy',
  year: 2019,
  tournament: 'MIT Invitational',
  division: 'C',
  testType: 'test',
  url: 'https://example.com/mit-2019-astronomy.pdf',
  title: 'Astronomy Test',
};

const mockFetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  let body: unknown = {};
  if (url.includes('/api/test-archive?mode=entry')) {
    body = { entry: ENTRY };
  } else if (url.includes('/api/download-pdf')) {
    // Echo the request body back so tests can assert on what was sent
    body = { success: true, test: { id: 'test-1' }, questionsFound: 10, fromCache: false, echo: init?.body };
  }
  return Promise.resolve({ ok: true, json: async () => body });
});
global.fetch = mockFetch as unknown as typeof fetch;

const downloadPdfCalls = () => mockFetch.mock.calls.filter(([url]) => String(url).includes('/api/download-pdf'));

function signedIn() {
  mockStatus = 'authenticated';
  mockSession = { user: { id: 'user-1', name: 'Ada' } };
}

describe('ImportPage — Test Archive hand-off', () => {
  beforeEach(() => {
    mockFetch.mockClear();
    mockPush.mockClear();
    mockStatus = 'unauthenticated';
    mockSession = null;
    window.history.replaceState({}, '', '/import');
  });

  test('anonymous: resolves the entry by id and sends sign-in back to the same entry', async () => {
    window.history.replaceState({}, '', '/import?scraped=42');
    render(<ImportPage />);

    // The URL form only exists once signed in; what an anonymous visitor gets
    // is the archive banner (proof the entry resolved) and the sign-in CTA.
    expect(await screen.findByText(/From the test archive: MIT Invitational 2019/)).toBeInTheDocument();
    expect(mockFetch.mock.calls[0][0]).toBe('/api/test-archive?mode=entry&id=42');
    expect(screen.queryByLabelText('PDF URL')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Sign in to take this test' }));

    expect(mockPush).toHaveBeenCalledWith(
      `/api/auth/signin?callbackUrl=${encodeURIComponent('/import?scraped=42')}`
    );
    // Nothing is imported before there is a session
    expect(downloadPdfCalls()).toHaveLength(0);
  });

  test('signed in: starts the import on its own and attaches the archive id', async () => {
    window.history.replaceState({}, '', '/import?scraped=42');
    signedIn();
    render(<ImportPage />);

    await waitFor(() => expect(downloadPdfCalls()).toHaveLength(1));
    const [, init] = downloadPdfCalls()[0];
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ url: ENTRY.url, scrapedTestId: 42 });

    // The fresh test opens directly instead of dumping the user on the library
    fireEvent.click(await screen.findByRole('button', { name: /Start test/ }));
    expect(mockPush).toHaveBeenCalledWith('/?test=test-1');
  });

  test('a missing archive entry is reported instead of silently showing the form', async () => {
    window.history.replaceState({}, '', '/import?scraped=404');
    signedIn();
    mockFetch.mockImplementationOnce(() => Promise.resolve({ ok: false, json: async () => ({}) }));
    render(<ImportPage />);

    expect(await screen.findByText(/could not be found/)).toBeInTheDocument();
    expect(downloadPdfCalls()).toHaveLength(0);
  });

  test('plain import: clicking Import posts exactly the typed URL', async () => {
    signedIn();
    render(<ImportPage />);

    const input = screen.getByLabelText('PDF URL');
    fireEvent.change(input, { target: { value: 'https://example.com/a.pdf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(downloadPdfCalls()).toHaveLength(1));
    const [, init] = downloadPdfCalls()[0];
    expect(JSON.parse(String(init?.body))).toEqual({ url: 'https://example.com/a.pdf' });

    // Without an archive entry the result button keeps its original behavior
    fireEvent.click(await screen.findByRole('button', { name: /Go to Tests/ }));
    expect(mockPush).toHaveBeenCalledWith('/');
  });
});
