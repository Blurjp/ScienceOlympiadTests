/**
 * Tests for saveTest() in lib/database.ts.
 *
 * Regression guard: deployed databases enforce a narrow CHECK constraint on
 * tests.difficulty (Easy/Medium/Hard only). Callers like the AI generator
 * pass competition levels ('Regional', 'Invitational', ...), which must be
 * mapped before persisting or the INSERT fails with SQLITE_CONSTRAINT and
 * the test silently never appears in the user's library.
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
  saveTest,
  searchQuestions,
  TestWriteForbiddenError,
  updateUserSubscription,
  deleteTest,
  resultsTableCascadesOnTestDelete,
  initializeQuestionReportTables,
  saveQuestionReport,
} from '@/lib/database';

const mockCreateClient = createClient as jest.MockedFunction<typeof createClient>;

function getMockClient() {
  // The client is created lazily on the first saveTest() call and cached
  // module-side, so read the latest createClient() result on demand.
  const results = mockCreateClient.mock.results;
  return results[results.length - 1].value as {
    execute: jest.Mock;
    batch: jest.Mock;
    transaction: jest.Mock;
  };
}

/** Run a save and return the batch statements it produced (latest call). */
async function saveAndCapture(test: any, userId?: string) {
  const { batch } = getMockClient();
  const callCountBefore = batch.mock.calls.length;
  await saveTest(test, undefined, undefined, userId);
  const calls = batch.mock.calls;
  const statements = calls[calls.length - 1][0];
  expect(calls.length).toBe(callCountBefore + 1);
  return statements as Array<{ sql: string; args: any[] }>;
}

function buildTest(difficulty: any) {
  return {
    id: `test-${Math.random().toString(36).slice(2)}`,
    year: 2026,
    title: 'AI Generated: Astronomy Practice Test',
    description: 'generated',
    difficulty,
    totalTime: 900,
    totalPoints: 10,
    topic: 'Astronomy',
    questions: [
      {
        id: 'q-1',
        type: 'multiple-choice' as const,
        question: 'Which planet has the tallest volcano?',
        correctAnswer: 'A) Mars',
        points: 1,
        category: 'Astronomy',
        options: ['A) Mars', 'B) Venus'],
      },
    ],
  };
}

describe('saveTest difficulty mapping', () => {
  beforeAll(async () => {
    delete process.env.TURSO_DATABASE_URL; // force the mocked local client
    // Warm up the lazily-created client so getMockClient() has a result
    await saveTest(buildTest('Medium'));
  });

  test('maps competition levels to database-compatible difficulty', async () => {
    const cases: Array<[string, string]> = [
      ['Invitational', 'Easy'],
      ['Regional', 'Medium'],
      ['State', 'Medium'],
      ['National', 'Hard'],
    ];

    for (const [level, expected] of cases) {
      const statements = await saveAndCapture(buildTest(level), 'user-1');
      // args order: id, user_id, year, title, description, difficulty, ...
      expect(statements[0].args[5]).toBe(expected);
      expect(statements[0].args[1]).toBe('user-1');
    }
  });

  test('keeps already-compatible difficulty values unchanged', async () => {
    for (const value of ['Easy', 'Medium', 'Hard']) {
      const statements = await saveAndCapture(buildTest(value));
      expect(statements[0].args[5]).toBe(value);
    }
  });

  test('persists null difficulty when absent', async () => {
    const statements = await saveAndCapture(buildTest(undefined));
    expect(statements[0].args[5]).toBeNull();
  });

  test('still writes the test, questions, and options in one batch', async () => {
    const statements = await saveAndCapture(buildTest('Regional'), 'user-1');
    // 1 test insert + 1 question + 2 options
    expect(statements).toHaveLength(4);
    expect(statements[0].sql).toContain('INSERT INTO tests');
    expect(statements[0].sql).not.toContain('OR REPLACE');
    expect(statements[1].sql).toContain('INSERT INTO questions');
    expect(statements[2].sql).toContain('INSERT INTO question_options');
    expect(statements[3].sql).toContain('INSERT INTO question_options');
  });

  describe('overwrite protection', () => {
    const setupTransaction = (owner: string | null | undefined) => {
      const transaction = {
        execute: jest.fn().mockResolvedValue({
          // `undefined` = no row (new test); `null` = row exists without an owner
          rows: owner === undefined ? [] : [{ user_id: owner }],
        }),
        batch: jest.fn().mockResolvedValue([]),
        commit: jest.fn().mockResolvedValue(undefined),
        close: jest.fn(),
      };
      getMockClient().transaction.mockResolvedValue(transaction);
      return transaction;
    };

    test("refuses to overwrite another user's test and writes nothing", async () => {
      const transaction = setupTransaction('someone-else');

      await expect(
        saveTest(buildTest('Medium'), undefined, undefined, 'user-1', false, { isAdmin: false })
      ).rejects.toBeInstanceOf(TestWriteForbiddenError);

      expect(transaction.batch).not.toHaveBeenCalled();
      expect(transaction.commit).not.toHaveBeenCalled();
    });

    test('refuses to overwrite an unowned test unless the caller is an admin', async () => {
      setupTransaction(null);

      await expect(
        saveTest(buildTest('Medium'), undefined, undefined, 'user-1', false, { isAdmin: false })
      ).rejects.toBeInstanceOf(TestWriteForbiddenError);

      await expect(
        saveTest(buildTest('Medium'), undefined, undefined, 'user-1', false, { isAdmin: true })
      ).resolves.toBeUndefined();
    });

    test('updates an owned test in place, keeping ownership and visibility', async () => {
      const transaction = setupTransaction('user-1');

      const test = buildTest('Medium');
      await saveTest(test, undefined, undefined, 'user-1', false, { isAdmin: false });

      const statements = transaction.batch.mock.calls[0][0];
      expect(statements[0].sql).toContain('UPDATE tests SET');
      expect(statements[0].sql).not.toMatch(/is_public|user_id|indexable/);
      const updateArgs = statements[0].args as any[];
      // The UPDATE binds year..region in the order its SQL lists them, then the id
      expect(updateArgs).toEqual([
        test.year,
        test.title,
        test.description,
        'Medium',
        test.totalTime,
        test.totalPoints,
        test.topic,
        null,
        test.id,
      ]);
      // Options are removed before their questions so no stale rows linger.
      expect(statements[1].sql).toContain('DELETE FROM question_options');
      expect(statements[2].sql).toContain('DELETE FROM questions');
      expect(statements[3].sql).toContain('INSERT INTO questions');
      expect(transaction.commit).toHaveBeenCalled();
    });
  });

  test('searchQuestions only draws from public tests', async () => {
    await searchQuestions({});

    const calls = getMockClient().execute.mock.calls;
    const { sql } = calls[calls.length - 1][0];
    expect(sql).toContain('WHERE t.is_public = 1');
  });
});

describe('updateUserSubscription guard', () => {
  const lastQuery = () => {
    const calls = getMockClient().execute.mock.calls;
    return calls[calls.length - 1][0] as { sql: string; args: unknown[] };
  };

  test('writes only while the stored subscription is the one that was checked', async () => {
    getMockClient().execute.mockResolvedValue({ rowsAffected: 1 });

    await expect(
      updateUserSubscription(
        'user-1',
        { subscriptionStatus: 'active', subscriptionId: 'sub_new' },
        { subscriptionId: 'sub_new' }
      )
    ).resolves.toBe(true);

    const query = lastQuery();
    expect(query.sql).toContain('(subscription_id IS NULL OR subscription_id = ?)');
    expect(query.args[query.args.length - 1]).toBe('sub_new');
  });

  test('reports a skipped write so a concurrent event cannot be mistaken for success', async () => {
    getMockClient().execute.mockResolvedValue({ rowsAffected: 0 });

    await expect(
      updateUserSubscription(
        'user-1',
        { subscriptionStatus: 'free', subscriptionId: null },
        { subscriptionId: 'sub_old', allowUnset: false }
      )
    ).resolves.toBe(false);

    expect(lastQuery().sql).toContain('AND subscription_id = ?');
    expect(lastQuery().sql).not.toContain('IS NULL');
  });
});

describe('deleteTest', () => {
  test('removes the test and its questions but keeps every attempt as history', async () => {
    const { batch } = getMockClient();
    const before = batch.mock.calls.length;

    await deleteTest('test-1');

    const statements = (batch.mock.calls[before][0] as Array<{ sql: string }>).map((s) => s.sql);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toContain('DELETE FROM question_options');
    expect(statements[1]).toContain('DELETE FROM questions');
    expect(statements[2]).toContain('DELETE FROM tests');
    expect(statements.some((sql) => sql.includes('test_results'))).toBe(false);
  });
});

describe('resultsTableCascadesOnTestDelete', () => {
  test('flags the original cascade and accepts the current schema', () => {
    const original = `CREATE TABLE test_results (
      id TEXT PRIMARY KEY,
      FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )`;
    const current = `CREATE TABLE test_results (
      id TEXT PRIMARY KEY,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )`;

    expect(resultsTableCascadesOnTestDelete(original)).toBe(true);
    expect(resultsTableCascadesOnTestDelete(current)).toBe(false);
    expect(resultsTableCascadesOnTestDelete(null)).toBe(false);
  });
});

describe('saveQuestionReport', () => {
  test('does not open a second report for the same user and question', async () => {
    // Create the table first so the lookup below is the next executed query
    await initializeQuestionReportTables();
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValue({ rows: [] });
    execute.mockResolvedValueOnce({ rows: [{ id: 'report-1' }] });

    await expect(
      saveQuestionReport({ testId: 'test-1', questionId: 'q-1', userId: 'user-1', reason: 'typo' })
    ).resolves.toEqual({ id: 'report-1', duplicate: true });

    // Nothing was inserted after the duplicate was found
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test('stores a new report with snapshots of the question and the test', async () => {
    await initializeQuestionReportTables();
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [] });                       // no earlier report
    execute.mockResolvedValueOnce({ rows: [{ question: 'Which organ pumps blood?' }] });
    execute.mockResolvedValueOnce({ rows: [{ title: 'Anatomy Test' }] });
    execute.mockResolvedValue({ rows: [] });                            // the INSERT

    const result = await saveQuestionReport({
      testId: 'test-1', questionId: 'q-1', userId: 'user-1',
      reason: 'wrong-answer', comment: '  The key should be B  ',
    });

    expect(result.duplicate).toBe(false);
    expect(execute).toHaveBeenCalledTimes(4);
    const insert = execute.mock.calls[3][0];
    expect(insert.sql).toContain('INSERT INTO question_reports');
    // userId, reason, trimmed comment, then the two snapshots
    expect(insert.args.slice(3)).toEqual([
      'user-1', 'wrong-answer', 'The key should be B', 'Which organ pumps blood?', 'Anatomy Test',
    ]);
  });
});
