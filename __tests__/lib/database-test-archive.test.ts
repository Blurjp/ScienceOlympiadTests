/**
 * Tests for the Test Archive queries in lib/database.ts.
 *
 * These assert on the SQL the queries actually execute: the division filter
 * must match tagged rows, 'BC' rows, and untagged rows via the roster, and
 * archive lookups must key on (tournament, season).
 */
jest.mock('@libsql/client', () => {
  const mockClient = {
    execute: jest.fn().mockResolvedValue({ rows: [] }),
    batch: jest.fn().mockResolvedValue([]),
    transaction: jest.fn(),
  };
  return { createClient: jest.fn(() => mockClient) };
});

import { createClient } from '@libsql/client';
import {
  applyTestArchiveMetadata,
  getScrapedArchiveFacets,
  getScrapedEventGroups,
  getScrapedTestsForEvent,
  searchTestSummaries,
} from '@/lib/database';

// The factory hands every createClient() call the same client object, which
// is the one lib/database.ts caches on first use.
function getMockClient() {
  return (createClient as unknown as () => unknown)() as {
    execute: jest.Mock;
    batch: jest.Mock;
    transaction: jest.Mock;
  };
}

interface Statement {
  sql: string;
  args: unknown[];
}

/** Every execute() so far, normalizing string statements to { sql, args: [] }. */
function executedStatements(): Statement[] {
  return getMockClient().execute.mock.calls.map(([statement]) =>
    typeof statement === 'string' ? { sql: statement, args: [] } : (statement as Statement)
  );
}

function findStatement(fragment: string): Statement {
  const match = executedStatements().find((s) => s.sql.includes(fragment));
  if (!match) throw new Error(`No executed statement contains "${fragment}"`);
  return match;
}

describe('Test Archive: online test filters', () => {
  beforeEach(() => {
    getMockClient().execute.mockResolvedValue({ rows: [] });
    getMockClient().execute.mockClear();
  });

  test('division=B matches tagged, shared, and untagged roster rows', async () => {
    await searchTestSummaries({ division: 'B' });

    const query = findStatement('AS question_count');
    expect(query.sql).toContain("division IN (?, 'BC')");
    expect(query.sql).toContain('division IS NULL AND topic IN (');
    // Public listing: no viewer means public rows only
    expect(query.sql).toContain('is_public = 1');

    expect(query.args[0]).toBe('B');
    expect(query.args).toContain('Crime Busters');
    expect(query.args).toContain('Anatomy and Physiology');
    expect(query.args).not.toContain('Astronomy');
  });

  test('tournament and difficulty are exact-match conditions', async () => {
    await searchTestSummaries({ tournament: 'MIT Invitational', difficulty: 'Easy' });

    const query = findStatement('AS question_count');
    expect(query.sql).toContain('tournament = ?');
    expect(query.sql).toContain('difficulty = ?');
    expect(query.args).toContain('MIT Invitational');
    expect(query.args).toContain('Easy');
  });

  test('anything other than B or C is ignored as a division', async () => {
    await searchTestSummaries({ division: 'X' });

    const query = findStatement('AS question_count');
    expect(query.sql).not.toContain('division IN');
    expect(query.args).not.toContain('X');
  });
});

describe('Test Archive: event grid', () => {
  beforeEach(() => {
    getMockClient().execute.mockResolvedValue({ rows: [] });
    getMockClient().execute.mockClear();
  });

  test('search escapes LIKE wildcards and also matches the recorded tournament', async () => {
    await getScrapedEventGroups({ search: 'mit%', year: 2019, division: 'C' });

    const query = findStatement('GROUP BY topic');
    expect(query.sql).toContain("test_type = 'test'");
    expect(query.sql).toContain("test_type = 'answer_sheet'");
    expect(query.sql).toContain('year = ?');
    expect(query.sql).toContain("division IN (?, 'BC')");
    // Link text, event, tournament, and URL are searched; wildcards in the
    // user's input are escaped
    const escaped = '%mit\\%%';
    expect(query.sql).toContain('tournament LIKE ?');
    expect(query.args).toEqual([escaped, escaped, escaped, escaped, 2019, 'C']);
  });

  test('no search means no LIKE clause', async () => {
    await getScrapedEventGroups();

    const query = findStatement('GROUP BY topic');
    expect(query.sql).not.toContain('LIKE');
    expect(query.args).toEqual([]);
  });

  test('season and division are plain column filters; BC files match both divisions', async () => {
    await getScrapedEventGroups({ year: 2019, division: 'C' });

    const query = findStatement('GROUP BY topic');
    expect(query.sql).toContain('year = ?');
    expect(query.sql).toContain("division IN (?, 'BC')");
    expect(query.args).toEqual([2019, 'C']);
  });

  test('maps the aggregate columns to counts', async () => {
    getMockClient().execute.mockImplementation(async (statement: any) => {
      const sql = typeof statement === 'string' ? statement : statement?.sql;
      if (sql?.includes('GROUP BY topic')) {
        return { rows: [{ topic: 'Astronomy', total: 5, test_count: 2, key_count: 2, sheet_count: 1, other_count: 0 }] };
      }
      return { rows: [] };
    });

    await expect(getScrapedEventGroups()).resolves.toEqual([
      { topic: 'Astronomy', total: 5, tests: 2, keys: 2, sheets: 1, other: 0 },
    ]);
  });

  test('facets report events, seasons, divisions, and how many rows carry them', async () => {
    getMockClient().execute.mockImplementation(async (statement: any) => {
      const sql = typeof statement === 'string' ? statement : statement?.sql;
      if (sql?.includes('GROUP BY topic')) {
        return { rows: [{ topic: 'Forensics', total: 84 }, { topic: 'Astronomy', total: 267 }] };
      }
      if (sql?.includes('GROUP BY year')) {
        return { rows: [{ year: 2019, total: 10 }, { year: 2018, total: 5 }] };
      }
      if (sql?.includes('GROUP BY division')) {
        return { rows: [{ division: 'B', total: 3 }, { division: 'BC', total: 2 }] };
      }
      if (sql?.includes('SUM(year IS NOT NULL)')) {
        return { rows: [{ with_year: 15, with_division: 5 }] };
      }
      return { rows: [] };
    });

    await expect(getScrapedArchiveFacets()).resolves.toEqual({
      topics: ['Astronomy', 'Forensics'],
      total: 351,
      years: [
        { year: 2019, count: 10 },
        { year: 2018, count: 5 },
      ],
      // 'BC' files count under both divisions
      divisions: [
        { division: 'B', count: 5 },
        { division: 'C', count: 2 },
      ],
      withYear: 15,
      withDivision: 5,
    });
  });
});

describe('Test Archive: files for one event', () => {
  beforeEach(() => {
    getMockClient().execute.mockResolvedValue({ rows: [] });
    getMockClient().execute.mockClear();
  });

  test('scopes by event, searches, and hands out absolute URLs', async () => {
    getMockClient().execute.mockImplementation(async (statement: any) => {
      const sql = typeof statement === 'string' ? statement : statement?.sql;
      if (sql?.includes('SELECT * FROM scraped_tests')) {
        return {
          rows: [
            { id: 42, topic: 'Astronomy', year: null, tournament: null, division: null, test_type: 'test', url: '/w/images/0/0e/x.pdf', title: 'Test' },
          ],
        };
      }
      return { rows: [] };
    });

    const rows = await getScrapedTestsForEvent('Astronomy', { search: 'hubble', year: 2014, division: 'B' });

    const query = findStatement('SELECT * FROM scraped_tests');
    expect(query.args[0]).toBe('Astronomy');
    expect(query.args).toContain('%hubble%');
    expect(query.sql).toContain('year = ?');
    // Site-relative links from the wiki are resolved so they can be opened
    expect(rows[0].url).toBe('https://scioly.org/w/images/0/0e/x.pdf');
  });
});

describe('Test Archive: applyTestArchiveMetadata', () => {
  beforeEach(() => {
    getMockClient().execute.mockResolvedValue({ rows: [] });
    getMockClient().execute.mockClear();
  });

  test('writes only the fields it was given', async () => {
    await applyTestArchiveMetadata('test-1', { tournament: 'MIT Invitational', year: 2019 });

    const update = findStatement('UPDATE tests SET tournament');
    expect(update.sql).toContain('tournament = ?');
    expect(update.sql).toContain('year = ?');
    expect(update.sql).not.toContain('division = ?');
    expect(update.args).toEqual(['MIT Invitational', 2019, 'test-1']);
  });

  test('does nothing when there is nothing to stamp', async () => {
    await applyTestArchiveMetadata('test-1', {});
    await applyTestArchiveMetadata('test-2', { year: undefined, tournament: undefined });

    expect(executedStatements().some((s) => s.sql.includes('UPDATE tests SET tournament'))).toBe(false);
  });
});
