/**
 * Tests for app/api/test-archive/route.ts (the public PDF archive)
 */
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/test-archive/route';

jest.mock('@/lib/database', () => ({
  getScrapedArchiveFacets: jest.fn(),
  getScrapedTestById: jest.fn(),
  getScrapedTestsForEvent: jest.fn(),
  getScrapedEventGroups: jest.fn(),
}));

import {
  getScrapedArchiveFacets,
  getScrapedTestById,
  getScrapedTestsForEvent,
  getScrapedEventGroups,
} from '@/lib/database';

const mockGetScrapedArchiveFacets = getScrapedArchiveFacets as jest.Mock;
const mockGetScrapedTestById = getScrapedTestById as jest.Mock;
const mockGetScrapedTestsForEvent = getScrapedTestsForEvent as jest.Mock;
const mockGetScrapedEventGroups = getScrapedEventGroups as jest.Mock;

const sampleEvent = { topic: 'Astronomy', total: 267, tests: 164, keys: 103, sheets: 0, other: 0 };

const sampleEntry = {
  id: 42,
  topic: 'Astronomy',
  year: null,
  tournament: null,
  division: null,
  testType: 'test',
  url: 'https://scioly.org/w/images/0/0e/PA_2014_state_exam_questions.pdf',
  title: 'Test',
};

function request(query: string) {
  return new NextRequest(`http://localhost:3000/api/test-archive${query ? `?${query}` : ''}`);
}

describe('GET /api/test-archive', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('mode=events (default)', () => {
    test('returns per-event counts with public cache headers', async () => {
      mockGetScrapedEventGroups.mockResolvedValue([sampleEvent]);

      const response = await GET(request(''));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.events).toEqual([sampleEvent]);
      expect(response.headers.get('cache-control')).toContain('public');
      expect(mockGetScrapedEventGroups).toHaveBeenCalledWith({ search: undefined, year: undefined, division: undefined });
    });

    test('forwards the search so the grid narrows with it', async () => {
      mockGetScrapedEventGroups.mockResolvedValue([]);

      await GET(request('mode=events&search=%20hubble%20'));

      expect(mockGetScrapedEventGroups).toHaveBeenCalledWith({ search: 'hubble', year: undefined, division: undefined });
    });

    test('forwards season and division, dropping malformed values', async () => {
      mockGetScrapedEventGroups.mockResolvedValue([]);

      await GET(request('mode=events&year=2019&division=C'));
      await GET(request('mode=events&year=abc&division=X'));

      expect(mockGetScrapedEventGroups).toHaveBeenNthCalledWith(1, {
        search: undefined,
        year: 2019,
        division: 'C',
      });
      expect(mockGetScrapedEventGroups).toHaveBeenNthCalledWith(2, {
        search: undefined,
        year: undefined,
        division: undefined,
      });
    });
  });

  describe('mode=entries', () => {
    test('returns the files of one event', async () => {
      mockGetScrapedTestsForEvent.mockResolvedValue([sampleEntry]);

      const response = await GET(request('mode=entries&topic=Astronomy&search=state&year=2014&division=B'));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.entries).toEqual([sampleEntry]);
      expect(response.headers.get('cache-control')).toContain('public');
      expect(mockGetScrapedTestsForEvent).toHaveBeenCalledWith('Astronomy', {
        search: 'state',
        year: 2014,
        division: 'B',
      });
    });

    test('refuses to list the whole archive without an event', async () => {
      const response = await GET(request('mode=entries'));

      expect(response.status).toBe(400);
      expect(mockGetScrapedTestsForEvent).not.toHaveBeenCalled();
    });
  });

  describe('mode=facets', () => {
    test('returns archive-wide facts, including how many rows can be filtered', async () => {
      const facets = {
        topics: ['Astronomy', 'Forensics'],
        total: 1596,
        years: [{ year: 2019, count: 12 }],
        divisions: [{ division: 'C', count: 7 }],
        withYear: 12,
        withDivision: 7,
      };
      mockGetScrapedArchiveFacets.mockResolvedValue(facets);

      const response = await GET(request('mode=facets'));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.facets).toEqual(facets);
    });
  });

  describe('mode=entry (the Take online hand-off)', () => {
    test('returns the entry by id', async () => {
      mockGetScrapedTestById.mockResolvedValue(sampleEntry);

      const response = await GET(request('mode=entry&id=42'));
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.entry).toEqual(sampleEntry);
      expect(mockGetScrapedTestById).toHaveBeenCalledWith(42);
    });

    test('returns 404 for an unknown or malformed id', async () => {
      mockGetScrapedTestById.mockResolvedValue(null);

      const response = await GET(request('mode=entry&id=abc'));

      expect(response.status).toBe(404);
    });
  });

  describe('error handling', () => {
    test('returns 500 on database error without leaking details', async () => {
      mockGetScrapedEventGroups.mockRejectedValue(new Error('boom'));

      const response = await GET(request(''));
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe('Failed to load the test archive');
    });
  });
});
