/**
 * Tests for the Pro count and subscription fields the admin dashboard reads
 * from lib/database.ts.
 *
 * The dashboard must show how many accounts have Pro by the same rule
 * sign-in applies (lib/subscription-status.ts). These assert on the SQL
 * executed and on what is made of its rows.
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
  getAdminStats,
  getAllUsersWithActivity,
  getSubscriptionStatus,
} from '@/lib/database';

// The factory hands every createClient() call the same client object, which
// is the one lib/database.ts caches on first use.
function getMockClient() {
  return (createClient as unknown as () => { execute: jest.Mock })();
}

interface Statement {
  sql: string;
  args?: unknown[];
}

function executedStatements(): Statement[] {
  return getMockClient().execute.mock.calls.map(([statement]) =>
    typeof statement === 'string' ? { sql: statement } : (statement as Statement)
  );
}

/** One account per subscription shape the rule distinguishes. */
const ACCOUNTS = [
  { subscription_status: 'active', subscription_id: 'sub_1', subscription_current_period_end: '2026-11-01T00:00:00.000Z' }, // monthly, past its recorded end: still Pro
  { subscription_status: 'active', subscription_id: 'sub_2', subscription_current_period_end: '2027-06-01T00:00:00.000Z' }, // monthly
  { subscription_status: 'active', subscription_id: null, subscription_current_period_end: '2027-06-01T00:00:00.000Z' }, // Season Pass, in season
  { subscription_status: 'active', subscription_id: null, subscription_current_period_end: '2020-01-01T00:00:00.000Z' }, // Season Pass, ended
  { subscription_status: 'canceled', subscription_id: 'sub_3', subscription_current_period_end: '2027-06-01T00:00:00.000Z' },
  { subscription_status: 'free', subscription_id: null, subscription_current_period_end: null },
];

/** Answer each query the way the database would for ACCOUNTS. */
function answerLikeTheDatabase() {
  getMockClient().execute.mockImplementation(async (statement: unknown) => {
    const sql = typeof statement === 'string' ? statement : (statement as Statement).sql;
    if (sql.includes('subscription_id, subscription_current_period_end FROM users') && !sql.includes('WHERE')) {
      return { rows: ACCOUNTS };
    }
    if (sql.includes('SUM(total_tokens)')) return { rows: [{ tokens: 1200, cost: 0.5 }] };
    if (sql.includes('COUNT(*)')) return { rows: [{ count: ACCOUNTS.length }] };
    return { rows: [] };
  });
}

describe('the admin dashboard: who has Pro', () => {
  beforeEach(() => {
    getMockClient().execute.mockReset();
    getMockClient().execute.mockResolvedValue({ rows: [] });
  });

  test('getAdminStats counts Pro by the rule sign-in uses', async () => {
    answerLikeTheDatabase();

    const stats = await getAdminStats();

    // Monthly (both), the Season Pass in season; not the ended Season Pass,
    // the canceled, or the free account
    expect(stats.proUsers).toBe(3);
    expect(stats.totalUsers).toBe(6);
  });

  test('the user list carries what the badges need to tell a Season Pass from a monthly subscription', async () => {
    getMockClient().execute.mockImplementation(async (statement: unknown) => {
      const sql = typeof statement === 'string' ? statement : (statement as Statement).sql;
      if (sql.includes('FROM users u')) {
        return {
          rows: [
            { id: 'u1', email: 'a@example.com', subscription_status: 'active', subscription_id: 'sub_1', subscription_current_period_end: null },
            { id: 'u2', email: 'b@example.com', subscription_status: 'active', subscription_id: null, subscription_current_period_end: '2027-06-01T00:00:00.000Z' },
          ],
        };
      }
      return { rows: [] };
    });

    const users = await getAllUsersWithActivity();

    expect(users.map((u) => u.subscriptionId)).toEqual(['sub_1', null]);
    expect(executedStatements().find((s) => s.sql.includes('FROM users u'))?.sql).toContain('u.subscription_id,');
  });

  test('getSubscriptionStatus still ends an expired Season Pass, and writes the downgrade', async () => {
    getMockClient().execute.mockImplementation(async (statement: unknown) => {
      const sql = typeof statement === 'string' ? statement : (statement as Statement).sql;
      if (sql.includes('FROM users WHERE id = ?')) return { rows: [ACCOUNTS[3]] };
      return { rows: [] };
    });

    const status = await getSubscriptionStatus('user-1');

    expect(status).toBe('free');
    const downgrade = executedStatements().find((s) => s.sql.includes('UPDATE users SET subscription_status = ?'));
    expect(downgrade?.args?.[0]).toBe('free');
  });

  test('getSubscriptionStatus leaves a monthly subscriber Pro past the recorded period end', async () => {
    getMockClient().execute.mockImplementation(async (statement: unknown) => {
      const sql = typeof statement === 'string' ? statement : (statement as Statement).sql;
      if (sql.includes('FROM users WHERE id = ?')) return { rows: [ACCOUNTS[0]] };
      return { rows: [] };
    });

    expect(await getSubscriptionStatus('user-1')).toBe('active');
    expect(executedStatements().some((s) => s.sql.includes('UPDATE users'))).toBe(false);
  });
});
