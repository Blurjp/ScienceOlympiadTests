/**
 * @jest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DriveArchivePanel } from '@/components/test-archive/drive-archive-panel';

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const tournaments = [
  { id: 'mit', name: '2026 MIT Invitational C', year: 2026, division: 'C', url: 'https://drive.google.com/drive/folders/mit', files: 2, tests: 1, events: ['Optics'] },
  { id: 'usc', name: '2025 USC Invitational B', year: 2025, division: 'B', url: 'https://drive.google.com/drive/folders/usc', files: 1, tests: 1, events: ['Fossils'] },
];
const optics = [
  {
    event: 'Optics',
    division: 'C',
    files: [
      { name: 'Optics Test', url: 'https://drive.google.com/file/d/1/view', type: 'test', event: 'Optics', division: 'C' },
      { name: 'Optics Key', url: 'https://drive.google.com/file/d/2/view', type: 'key', event: 'Optics', division: 'C' },
    ],
  },
];
let fail = false;
const mockFetch = jest.fn((input: RequestInfo | URL) => {
  const url = String(input);
  if (fail) return Promise.resolve({ ok: false, json: async () => ({ error: 'Down' }) });
  const body = url.includes('tournament=') ? { events: optics } : url.includes('event=') ? { tournaments: { mit: optics } } : { tournaments };
  return Promise.resolve({ ok: true, json: async () => body });
});
global.fetch = mockFetch as unknown as typeof fetch;

describe('DriveArchivePanel', () => {
  beforeEach(() => {
    fail = false;
    window.history.replaceState(null, '', '/test-archive');
  });

  test('lists tournaments by season; opening one links each test and key to Drive', async () => {
    render(<DriveArchivePanel />);
    expect(await screen.findByRole('heading', { name: '2025-26 season' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /source folder for 2026 MIT/ })).toHaveAttribute('href', tournaments[0].url);

    fireEvent.click(screen.getByRole('button', { name: /MIT Invitational/ }));
    expect(await screen.findByRole('link', { name: /Optics Test/ })).toHaveAttribute('href', 'https://drive.google.com/file/d/1/view');
    expect(screen.getByText('Answer key')).toBeInTheDocument();
  });

  test('choosing an event shows its files in every tournament that has it', async () => {
    render(<DriveArchivePanel />);
    await screen.findByText('USC Invitational');
    fireEvent.change(screen.getByLabelText('Event'), { target: { value: 'Optics' } });
    expect(await screen.findByRole('link', { name: /Optics Key/ })).toBeInTheDocument();
    expect(screen.queryByText('USC Invitational')).not.toBeInTheDocument();
  });

  test('search and division narrow the list', async () => {
    render(<DriveArchivePanel />);
    await screen.findByText('USC Invitational');
    fireEvent.click(screen.getByRole('button', { name: 'Division B' }));
    expect(screen.queryByText('MIT Invitational')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search tournaments'), { target: { value: 'optics' } });
    expect(screen.getByText('No tournaments match these filters.')).toBeInTheDocument();
  });

  test('a failed load can be retried', async () => {
    fail = true;
    render(<DriveArchivePanel />);
    expect(await screen.findByText('Down')).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByText('MIT Invitational')).toBeInTheDocument());
  });
});
