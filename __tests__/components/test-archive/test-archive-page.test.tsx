/**
 * @jest-environment jsdom
 *
 * Test Archive page: real tournament tests only, in two tabs. The older PDF
 * tab lists events, then their files, with an Open PDF link and a
 * "Take online" hand-off for actual tests (not answer keys).
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { TestArchivePage } from '@/components/test-archive/test-archive-page';
import type { ScrapedArchiveFacets } from '@/lib/test-archive';

let sessionStatus = 'authenticated';
jest.mock('next-auth/react', () => ({ useSession: () => ({ status: sessionStatus }) }));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

// Sparse metadata, as the archive holds it before a structure-aware re-scrape
const pdfFacets: ScrapedArchiveFacets = {
  topics: ['Astronomy'],
  total: 267,
  years: [],
  divisions: [],
  withYear: 0,
  withDivision: 0,
};

const eventGroup = { topic: 'Astronomy', total: 2, tests: 1, keys: 1, sheets: 0, other: 0 };

const entries = [
  {
    id: 42,
    topic: 'Astronomy',
    year: null,
    tournament: null,
    division: null,
    testType: 'test',
    url: 'https://scioly.org/w/images/0/0c/SolarSystem-2019TEST.pdf',
    title: 'Test',
  },
  {
    id: 43,
    topic: 'Astronomy',
    year: null,
    tournament: null,
    division: null,
    testType: 'key',
    url: 'https://scioly.org/w/images/1/14/NYS_Astronomy_2014_Key.pdf',
    title: 'Key',
  },
];

const mockFetch = jest.fn((input: RequestInfo | URL) => {
  const url = String(input);
  const body = url.includes('mode=events')
    ? { events: [eventGroup] }
    : url.includes('mode=entries')
      ? { entries }
      : { tournaments: [] };
  return Promise.resolve({ ok: true, json: async () => body });
});
global.fetch = mockFetch as unknown as typeof fetch;

const requestedUrls = () => mockFetch.mock.calls.map(([url]) => String(url));

function renderPage() {
  return render(<TestArchivePage initialFacets={pdfFacets} />);
}

describe('TestArchivePage', () => {
  beforeEach(() => {
    mockFetch.mockClear();
    sessionStatus = 'authenticated';
    window.history.replaceState(null, '', '/test-archive');
  });

  test('opens on real tournament tests, with no AI-generated tests in the archive', async () => {
    renderPage();

    expect(screen.getByRole('tab', { name: /Tournament tests/ })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('No tournaments match these filters.')).toBeInTheDocument();
    expect(requestedUrls()).toEqual(['/api/drive-archive']);
    expect(screen.getByRole('link', { name: /AI-generated practice test/ })).toHaveAttribute('href', '/');
  });

  test('the address restores the tab, the filters and the open event', async () => {
    const first = renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /PDF archive/ }));
    fireEvent.change(await screen.findByLabelText('Search archived files'), { target: { value: 'solar' } });
    await waitFor(() => expect(requestedUrls().some((url) => url.includes('search=solar'))).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: /^Astronomy/ }));
    await screen.findByText('SolarSystem - 2019TEST');
    first.unmount();

    // Coming back with the browser's Back button mounts the page again
    renderPage();
    expect(screen.getByRole('tab', { name: /PDF archive/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Search archived files')).toHaveValue('solar');
    expect(await screen.findByText('SolarSystem - 2019TEST')).toBeInTheDocument();
  });

  test('a signed-out visitor is told about signing in before being sent there', async () => {
    sessionStatus = 'unauthenticated';
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /PDF archive/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Astronomy/ }));

    expect(await screen.findByRole('link', { name: /Sign in to take online/ })).toHaveAttribute(
      'href',
      '/login?callbackUrl=%2Fpdf-parser%3Fscraped%3D42'
    );
    expect(screen.getByText(/needs a free account/)).toBeInTheDocument();
  });

  test('PDF archive lists events, then files grouped by type with Open PDF and Take online', async () => {
    renderPage();

    fireEvent.click(screen.getByRole('tab', { name: /PDF archive/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Astronomy/ }));

    // The descriptive file name is the label; a link text it already contains
    // ("Test") is not repeated next to it
    expect(await screen.findByText('SolarSystem - 2019TEST')).toBeInTheDocument();
    expect(screen.getByText('NYS Astronomy 2014 Key')).toBeInTheDocument();
    expect(screen.getAllByText('Test', { exact: true })).toHaveLength(1); // the type badge only
    expect(screen.getByRole('heading', { name: 'Tests' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Answer keys' })).toBeInTheDocument();

    const openLinks = screen.getAllByRole('link', { name: /Open PDF/ });
    expect(openLinks.map((link) => link.getAttribute('href'))).toEqual([entries[0].url, entries[1].url]);

    // scioly.org only serves files to a browser, so the test is uploaded to the
    // parser; the answer key is not something to take online
    const takeOnline = screen.getAllByRole('link', { name: /Take online/ });
    expect(takeOnline).toHaveLength(1);
    expect(takeOnline[0]).toHaveAttribute('href', '/pdf-parser?scraped=42');

    expect(requestedUrls().some((url) => url.includes('mode=entries') && url.includes('topic=Astronomy'))).toBe(true);
  });

  test('the file-type filter narrows the open event', async () => {
    renderPage();

    fireEvent.click(screen.getByRole('tab', { name: /PDF archive/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Astronomy/ }));
    await screen.findByText('SolarSystem - 2019TEST');

    fireEvent.click(screen.getByRole('button', { name: /^Answer keys/ }));

    expect(screen.getByText('NYS Astronomy 2014 Key')).toBeInTheDocument();
    expect(screen.queryByText('SolarSystem - 2019TEST')).not.toBeInTheDocument();
  });

  test('a search is sent with the event grid request', async () => {
    renderPage();

    fireEvent.click(screen.getByRole('tab', { name: /PDF archive/ }));
    await screen.findByRole('button', { name: /^Astronomy/ });
    // Scoped to the PDF tab: the tournament tab has a Season select of its own
    const pdf = within(screen.getByRole('tabpanel', { name: /PDF archive/ }));
    // Too few archived files record a season or division: those filters stay hidden
    expect(pdf.queryByLabelText('Season')).not.toBeInTheDocument();
    expect(pdf.queryByRole('button', { name: 'Division B' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search archived files'), { target: { value: 'hubble' } });

    await waitFor(() => {
      expect(requestedUrls().some((url) => url.includes('mode=events') && url.includes('search=hubble'))).toBe(true);
    });
  });

  test('season and division filters appear once enough archived files record them', async () => {
    const rich: ScrapedArchiveFacets = {
      topics: ['Astronomy'],
      total: 267,
      years: [
        { year: 2019, count: 120 },
        { year: 2018, count: 80 },
      ],
      divisions: [
        { division: 'B', count: 90 },
        { division: 'C', count: 60 },
      ],
      withYear: 200,
      withDivision: 150,
    };
    render(<TestArchivePage initialFacets={rich} />);

    fireEvent.click(screen.getByRole('tab', { name: /PDF archive/ }));
    await screen.findByRole('button', { name: /^Astronomy/ });
    const pdf = within(screen.getByRole('tabpanel', { name: /PDF archive/ }));

    fireEvent.change(pdf.getByLabelText('Season'), { target: { value: '2019' } });
    await waitFor(() => {
      expect(requestedUrls().some((url) => url.includes('mode=events') && url.includes('year=2019'))).toBe(true);
    });

    fireEvent.click(pdf.getByRole('button', { name: 'Division C' }));
    await waitFor(() => {
      expect(requestedUrls().some((url) => url.includes('year=2019') && url.includes('division=C'))).toBe(true);
    });
  });
});
