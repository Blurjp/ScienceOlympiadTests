/**
 * @jest-environment jsdom
 *
 * app/pdf-parser/page.tsx — the Test Archive hand-off for hosts the server
 * cannot download from (scioly.org serves files only to a browser). The
 * banner points at the archived PDF, the archived event wins over the LLM's
 * guess, and the archive id rides along with the save.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PDFParserPage from '@/app/pdf-parser/page';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

let mockStatus: 'loading' | 'authenticated' | 'unauthenticated' = 'authenticated';
jest.mock('next-auth/react', () => ({
  useSession: () => ({ data: { user: { id: 'user-1' } }, status: mockStatus }),
}));

const mockQuestions = [
  { id: 'q1', question: 'Q?', type: 'short-answer', correctAnswer: 'A', points: 1, category: 'General' },
];
// What the parser would infer on its own: wrong event, wrong year
const mockLlmGuess = { title: 'Some Parsed Title', topic: 'General', year: 2001, difficulty: 'Regional' };

// Stand-in for the real uploader: one click hands the page a parse result
jest.mock('@/components/scioly/pdf-uploader', () => ({
  PDFUploader: (props: { onQuestionsExtracted: (...args: unknown[]) => void }) => (
    <button
      type="button"
      onClick={() => props.onQuestionsExtracted(mockQuestions, 'raw text', mockLlmGuess, 'upload.pdf')}
    >
      fake-upload
    </button>
  ),
}));
jest.mock('@/components/scioly/test-viewer', () => ({
  TestViewer: () => <div data-testid="viewer" />,
}));

const ENTRY = {
  id: 42,
  topic: 'Astronomy',
  year: 2014,
  tournament: null,
  division: null,
  testType: 'test',
  url: 'https://scioly.org/w/images/0/0e/PA_2014_state_exam_questions.pdf',
  title: 'Test',
};

const mockFetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const body = url.includes('/api/test-archive?mode=entry')
    ? { entry: ENTRY }
    : { success: true, testId: 'saved-1' };
  return Promise.resolve({ ok: true, json: async () => body });
});
global.fetch = mockFetch as unknown as typeof fetch;

const saveCalls = () =>
  mockFetch.mock.calls.filter(([url]) => String(url).includes('/api/save-test')) as Array<[string, RequestInit]>;

describe('PDF parser page — Test Archive hand-off', () => {
  beforeEach(() => {
    mockFetch.mockClear();
    mockPush.mockClear();
    mockStatus = 'authenticated';
    window.history.replaceState({}, '', '/pdf-parser');
    jest.spyOn(window, 'alert').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('shows the archived file and lets the archived event win over the parser guess', async () => {
    window.history.replaceState({}, '', '/pdf-parser?scraped=42');
    // jsdom cannot navigate after save; keep its complaint out of the output
    jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<PDFParserPage />);

    expect(await screen.findByText(/From the test archive: PA 2014 state exam questions/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open the PDF/ })).toHaveAttribute('href', ENTRY.url);

    fireEvent.click(screen.getByRole('button', { name: 'fake-upload' }));

    await waitFor(() => expect(screen.getByLabelText('Test Title *')).toHaveValue('PA 2014 state exam questions'));
    expect(screen.getByLabelText('Event/Topic')).toHaveValue('Astronomy');

    fireEvent.click(screen.getByRole('button', { name: /Save to Library/ }));

    await waitFor(() => expect(saveCalls()).toHaveLength(1));
    const body = JSON.parse(String(saveCalls()[0][1]?.body));
    expect(body.scrapedTestId).toBe(42);
    expect(body.test.topic).toBe('Astronomy');
    expect(body.test.year).toBe(2014);
    expect(window.alert).toHaveBeenCalledWith('Test saved to library!');
  });

  test('without a hand-off nothing changes: no banner, no archive id on the save', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<PDFParserPage />);

    expect(screen.queryByText(/From the test archive/)).not.toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'fake-upload' }));
    fireEvent.click(screen.getByRole('button', { name: /Save to Library/ }));

    await waitFor(() => expect(saveCalls()).toHaveLength(1));
    const body = JSON.parse(String(saveCalls()[0][1]?.body));
    expect(body).toEqual({ test: expect.anything() });
    expect(body.test.topic).toBe('General');
  });

  test('an anonymous save from the archive returns to the same entry after sign-in', async () => {
    mockStatus = 'unauthenticated';
    window.history.replaceState({}, '', '/pdf-parser?scraped=42');
    render(<PDFParserPage />);
    await screen.findByText(/From the test archive/);

    fireEvent.click(screen.getByRole('button', { name: 'fake-upload' }));
    fireEvent.click(screen.getByRole('button', { name: /Save to Library/ }));

    expect(mockPush).toHaveBeenCalledWith(
      `/api/auth/signin?callbackUrl=${encodeURIComponent('/pdf-parser?scraped=42')}`
    );
    expect(saveCalls()).toHaveLength(0);
  });
});
