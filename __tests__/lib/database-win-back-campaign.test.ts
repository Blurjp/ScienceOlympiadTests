/**
 * Tests for the campaign recorded with each win-back send in lib/database.ts.
 *
 * These assert on the SQL actually executed: the campaign reaches the INSERT
 * as one of the known names, and the column is added to tables that predate
 * campaigns with a default that matches what those older rows were.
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
import { getRecentWinBackEmails, recordWinBackEmail } from '@/lib/database';

// The factory hands every createClient() call the same client object, which
// is the one lib/database.ts caches on first use.
function getMockClient() {
  return (createClient as unknown as () => { execute: jest.Mock })();
}

interface Statement {
  sql: string;
  args: unknown[];
}

function executedStatements(): Statement[] {
  return getMockClient().execute.mock.calls.map(([statement]) =>
    typeof statement === 'string' ? { sql: statement, args: [] } : (statement as Statement)
  );
}

const send = (id: string, campaign: string) =>
  recordWinBackEmail({
    userId: id,
    email: `${id}@example.com`,
    newTestsCount: 0,
    status: 'sent',
    campaign,
  });

describe('win-back send records: campaign', () => {
  test('the table gains a campaign column, defaulting to what older rows were', async () => {
    await send('user-1', 'test-archive');

    // The schema runs once per process, so it is checked before any mockClear
    const upgrade = executedStatements().find((s) => s.sql.includes('ALTER TABLE win_back_emails'));
    expect(upgrade?.sql).toContain("ADD COLUMN campaign TEXT NOT NULL DEFAULT 'new-tests'");
    const create = executedStatements().find((s) => s.sql.includes('CREATE TABLE IF NOT EXISTS win_back_emails'));
    expect(create?.sql).toContain("campaign TEXT NOT NULL DEFAULT 'new-tests'");
  });

  test('records the campaign asked for', async () => {
    getMockClient().execute.mockClear();
    await send('user-1', 'test-archive');

    const insert = executedStatements().find((s) => s.sql.includes('INSERT INTO win_back_emails'));
    expect(insert?.sql).toContain('status, campaign)');
    expect(insert?.sql).toContain("'test-archive')");
  });

  test('a campaign that names no email is stored as the default, never as itself', async () => {
    getMockClient().execute.mockClear();
    await send('user-1', "x'); DROP TABLE win_back_emails; --");

    const insert = executedStatements().find((s) => s.sql.includes('INSERT INTO win_back_emails'));
    expect(insert?.sql).not.toContain('DROP TABLE');
    expect(insert?.sql).toMatch(/'sent',\s+'new-tests'\)/);
  });

  test('reads the campaign back, and rows from before campaigns count as the default', async () => {
    getMockClient().execute.mockClear();
    getMockClient().execute.mockImplementation(async (statement: unknown) => {
      const sql = typeof statement === 'string' ? statement : (statement as Statement).sql;
      if (sql.includes('FROM win_back_emails')) {
        return {
          rows: [
            {
              id: 2,
              email: 'a@example.com',
              new_tests_count: 0,
              note: null,
              status: 'sent',
              campaign: 'quick-practice',
              created_at: '2026-12-30 00:00:00',
            },
            {
              id: 1,
              email: 'b@example.com',
              new_tests_count: 3,
              note: null,
              status: 'sent',
              campaign: null,
              created_at: '2026-12-29 00:00:00',
            },
          ],
        };
      }
      return { rows: [] };
    });

    const recent = await getRecentWinBackEmails();

    expect(recent.map((r) => r.campaign)).toEqual(['quick-practice', 'new-tests']);
  });
});
