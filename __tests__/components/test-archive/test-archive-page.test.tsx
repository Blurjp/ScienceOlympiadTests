/**
 * @jest-environment jsdom
 *
 * Test Archive page: two tabs over the same archive. "Take online" lists the
 * public library and starts tests through the home deep link; the PDF tab
 * lists tournaments, then their files, with an Open PDF link and a
 * "Take online" hand-off for actual tests (not answer keys).
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { TestArchivePage } from '@/components/test-archive/test-archive-page';
import type { OnlineTestFacets, ScrapedArchiveFacets } from '@/lib/test-archive';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const onlineFacets: OnlineTestFacets = {
  years: [2026, 2019],
  topics: ['Astronomy'],
  divisions: ['B', 'C'],
  difficulties: ['Easy'],
};
// Sparse metadata, as the archive holds it before a structure-aware re-scrape
const pdfFacets: ScrapedArchiveFacets = {
  topics: ['Astronomy'],
  total: 267,
  years: [],
  divisions: [],
  withYear: 0,
  withDivision: 0,
};

const summary = {
  id: 'abc',
  year: 2019,
  title: 'MIT Astronomy 2019',
  description: null,
  difficulty: 'Easy',
  totalTime: 3600,
  totalPoints: 100,
  topic: 'Astronomy',
  questionCount: 25,
  division: 'C',
  tournament: 'MIT Invitational',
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
      : { tests: [summary] };
  return Promise.resolve({ ok: true, json: async () => body });
});
global.fetch = mockFetch as unknown as typeof fetch;

const requestedUrls = () => mockFetch.mock.calls.map(([url]) => String(url));

function renderPage() {
  return render(<TestArchivePage initialFacets={{ online: onlineFacets, pdf: pdfFacets }} />);
}

describe('TestArchivePage', () => {
  beforeEach(() => {
    mockFetch.mockClear();
    mockPush.mockClear();
  });

  test('opens on "Take online" and leaves the PDF archive unloaded until opened', async () => {
    renderPage();

    expect(screen.getByRole('tab', { name: /Take online/ })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('MIT Astronomy 2019')).toBeInTheDocument();
    expect(requestedUrls().some((url) => url.includes('scope=public'))).toBe(true);
    expect(requestedUrls().some((url) => url.includes('mode=events'))).toBe(false);
  });

  test('"Start test" opens the home deep link for that test', async () => {
    renderPage();

    const start = await screen.findByRole('button', { name: /Start test/ });
    fireEvent.click(start);

    expect(mockPush).toHaveBeenCalledWith('/?test=abc');
  });

  test('a division filter is sent with the online listing request', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Division C' }));

    await waitFor(() => {
      expect(requestedUrls().some((url) => url.includes('scope=public') && url.includes('division=C'))).toBe(true);
    });
    // Let the filtered listing settle so no state update lands after the test
    await waitFor(() => expect(screen.getByText('1 test')).toBeInTheDocument());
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
    // Scoped to the PDF tab: the "Take online" tab has a Season select of its own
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
    render(<TestArchivePage initialFacets={{ online: onlineFacets, pdf: rich }} />);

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

  test('switching back to "Take online" keeps the panel mounted', async () => {
    renderPage();
    await screen.findByText('MIT Astronomy 2019');

    fireEvent.click(screen.getByRole('tab', { name: /PDF archive/ }));
    // Wait for the grid to finish loading before leaving the tab
    await screen.findByRole('button', { name: /^Astronomy/ });
    fireEvent.click(screen.getByRole('tab', { name: /Take online/ }));

    expect(screen.getByText('MIT Astronomy 2019')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Take online/ })).toHaveAttribute('aria-selected', 'true');
  });
});
