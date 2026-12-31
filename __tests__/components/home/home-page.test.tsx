/**
 * @jest-environment jsdom
 *
 * The landing page's Test Archive entry: a link in the intro and a card that
 * states the archive's size, which the server passes in. The size is optional,
 * so the card must also read well when the archive could not be read.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import HomePage from '@/components/home/home-page';

jest.mock('next-auth/react', () => ({ useSession: () => ({ data: null }) }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/components/adsense', () => ({ HorizontalAd: () => null }));
jest.mock('@/components/adsense-script', () => ({ AdSenseScript: () => null }));
// The toolbar's own component has its own tests; here it only has to render
jest.mock('@/components/scioly/quick-practice-button', () => ({
  QuickPracticeButton: () => <button type="button">Quick practice</button>,
}));

type ArchiveSize = { total: number; events: number } | null;

const renderHome = (archive: ArchiveSize) =>
  act(async () => {
    render(
      <HomePage initialTests={[]} initialTopics={['Astronomy']} promotion={null} archive={archive} />
    );
  });

/** The card, found through its title rather than by its position on the page. */
const archiveCard = () =>
  screen.getByRole('heading', { name: 'Test Archive' }).closest('.rounded-lg') as HTMLElement;

describe('HomePage: Test Archive', () => {
  beforeEach(() => {
    // The library and the exam-source list refetch on mount; nothing here
    // depends on what they return
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    }) as unknown as typeof fetch;
  });

  test('links the archive from the intro and from a card that states its size', async () => {
    await renderHome({ total: 13414, events: 53 });

    const links = screen.getAllByRole('link', { name: /test archive/i });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute('href', '/test-archive');

    expect(archiveCard()).toHaveTextContent(
      '13,414 files across 53 Science Olympiad events, from real tournaments'
    );
    expect(archiveCard()).toHaveTextContent('Free to browse. Taking a test online needs a free account.');
  });

  test('reads well without a size, and never shows a zero', async () => {
    await renderHome(null);

    expect(archiveCard()).toHaveTextContent('Past Science Olympiad tests, answer keys, and answer sheets from real tournaments');
    expect(archiveCard()).not.toHaveTextContent(/\d/);
    expect(screen.getByRole('link', { name: /browse the test archive/i })).toHaveAttribute(
      'href',
      '/test-archive'
    );
  });
});
