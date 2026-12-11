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
  getQuestionReports,
  resolveQuestionReport,
  countOpenQuestionReports,
  getUserStats,
  getTestSummariesByIds,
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

/** The one-transaction snapshot read: the question's row, then its choices. */
function mockSnapshot(question: Record<string, unknown> | null, options: string[] = []) {
  getMockClient().batch.mockResolvedValueOnce([
    { rows: question ? [question] : [] },
    { rows: options.map((option_text) => ({ option_text })) },
  ]);
}

const inserts = (execute: jest.Mock) =>
  execute.mock.calls.filter(([statement]) => statement.sql.includes('INSERT'));

describe('saveQuestionReport', () => {
  test('does not open a second report for the same user and question', async () => {
    // The table setup runs once for this file, so give it a clean client:
    // results queued by earlier tests must not leak into its statements
    const execute = getMockClient().execute;
    execute.mockReset();
    execute.mockResolvedValue({ rows: [] });
    await initializeQuestionReportTables();

    // …so that the lookup below is the next executed query
    execute.mockClear();
    execute.mockResolvedValue({ rows: [] });
    execute.mockResolvedValueOnce({ rows: [{ id: 'report-1' }] });

    await expect(
      saveQuestionReport({ questionId: 'q-1', userId: 'user-1', reason: 'typo' })
    ).resolves.toEqual({ id: 'report-1', duplicate: true });

    // Nothing was inserted or looked up after the duplicate was found
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test('treats a lost race as a duplicate rather than a second open report', async () => {
    await initializeQuestionReportTables();
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [] });                    // no earlier report… yet
    execute.mockResolvedValueOnce({ rows: [], rowsAffected: 0 });   // the INSERT was ignored
    execute.mockResolvedValue({ rows: [{ id: 'report-raced' }] });  // the other request's row
    mockSnapshot({ question: 'Which organ pumps blood?', correct_answer: 'B', test_id: 'test-1', test_title: 'Anatomy Test' });

    const result = await saveQuestionReport({ questionId: 'q-1', userId: 'user-1', reason: 'typo' });

    expect(result).toEqual({ id: 'report-raced', duplicate: true });
    expect(execute).toHaveBeenCalledTimes(3);
    // The INSERT defers to the index that allows one open report per user and question
    expect(execute.mock.calls[1][0].sql).toContain("ON CONFLICT (question_id, user_id) WHERE status = 'open' DO NOTHING");
  });

  test('inserts after all when the report it lost to is resolved a moment later', async () => {
    await initializeQuestionReportTables();
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [] });                    // no earlier report… yet
    execute.mockResolvedValueOnce({ rows: [], rowsAffected: 0 });   // the INSERT was ignored…
    execute.mockResolvedValueOnce({ rows: [] });                    // …but nothing is open any more
    execute.mockResolvedValue({ rows: [], rowsAffected: 1 });       // so a second INSERT lands
    mockSnapshot({ question: 'Q?', correct_answer: 'A', test_id: 'test-1', test_title: 'T' });

    const result = await saveQuestionReport({ questionId: 'q-1', userId: 'user-1', reason: 'typo' });

    expect(result).toMatchObject({ duplicate: false });
    expect(inserts(execute)).toHaveLength(2);
  });

  test('refuses a question that cannot be reported, instead of filing an empty one', async () => {
    await initializeQuestionReportTables();
    const execute = getMockClient().execute;
    const batch = getMockClient().batch;
    execute.mockClear();
    batch.mockClear();
    execute.mockResolvedValue({ rows: [] });
    mockSnapshot(null); // not stored, or not from a test this user may see

    await expect(
      saveQuestionReport({ questionId: 'made-up', userId: 'user-1', reason: 'typo' })
    ).resolves.toBeNull();

    // Nothing was inserted, and no test id was needed from the request
    expect(inserts(execute)).toHaveLength(0);
    expect(batch).toHaveBeenCalledTimes(1);
    const [statements, mode] = batch.mock.calls[0];
    expect(mode).toBe('read');
    // What may be reported: a public test, the viewer's own, a shared one, or one they attempted
    expect(statements[0].sql).toContain('t.is_public = 1');
    expect(statements[0].sql).toContain('t.user_id = ?');
    expect(statements[0].sql).toContain('t.share_token IS NOT NULL');
    expect(statements[0].sql).toContain('EXISTS (SELECT 1 FROM test_results r');
    expect(statements[0].args).toEqual(['made-up', 'user-1', 'user-1']);
  });

  test('stores a new report with snapshots taken from the question, not the request', async () => {
    await initializeQuestionReportTables();
    const execute = getMockClient().execute;
    const batch = getMockClient().batch;
    execute.mockClear();
    batch.mockClear();
    execute.mockResolvedValueOnce({ rows: [] });                    // no earlier report
    execute.mockResolvedValueOnce({ rows: [], rowsAffected: 1 });   // the INSERT
    // The test id and title come from the test that holds the question
    mockSnapshot(
      { question: 'Which organ pumps blood?', correct_answer: 'B', test_id: 'test-1', test_title: 'Anatomy Test' },
      ['Lung', 'Heart']
    );

    const result = await saveQuestionReport({
      questionId: 'q-1', userId: 'user-1',
      reason: 'wrong-answer', comment: '  The key should be B  ',
    });

    expect(result).toMatchObject({ duplicate: false });
    expect(execute).toHaveBeenCalledTimes(2);
    const insert = execute.mock.calls[1][0];
    expect(insert.sql).toContain('INSERT INTO question_reports');
    // the test id, question id, user, reason, trimmed comment, then the four snapshots
    expect(insert.args.slice(1)).toEqual([
      'test-1', 'q-1', 'user-1', 'wrong-answer', 'The key should be B',
      'Which organ pumps blood?', '["Lung","Heart"]', 'B', 'Anatomy Test',
    ]);
    // The prompt and the choices were read together, in order
    expect(batch.mock.calls[0][0][1].args).toEqual(['q-1']);
  });
});

describe('initializeQuestionReportTables', () => {
  test('fails, and so retries later, when a column upgrade fails for any reason other than "already there"', async () => {
    const { execute } = getMockClient();
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [] });                    // CREATE TABLE IF NOT EXISTS
    execute.mockRejectedValueOnce(new Error('database is locked')); // the first ALTER

    try {
      await jest.isolateModulesAsync(async () => {
        const fresh = await import('@/lib/database');
        await expect(fresh.initializeQuestionReportTables()).rejects.toThrow('database is locked');
      });
    } finally {
      execute.mockResolvedValue({ rows: [] });
    }
    // It stopped at the failure rather than reporting the table as ready
    expect(execute).toHaveBeenCalledTimes(2);
  });

  test('carries on when the column is simply already there', async () => {
    const { execute, batch } = getMockClient();
    execute.mockClear();
    batch.mockClear();
    execute.mockResolvedValueOnce({ rows: [] });                                           // CREATE TABLE IF NOT EXISTS
    execute.mockRejectedValueOnce(new Error('duplicate column name: question_options'));   // the first ALTER
    execute.mockResolvedValue({ rows: [] });                                               // the rest; no unique index yet

    await jest.isolateModulesAsync(async () => {
      const fresh = await import('@/lib/database');
      await expect(fresh.initializeQuestionReportTables()).resolves.toBeUndefined();
    });

    const statements = execute.mock.calls.map(([statement]) => statement.sql ?? statement);
    expect(statements[2]).toContain('ADD COLUMN correct_answer');
    // Closing old duplicates and building the one-open-report index is one write
    expect(batch).toHaveBeenCalledTimes(1);
    const [cleanup, mode] = batch.mock.calls[0];
    expect(mode).toBe('write');
    expect(cleanup.map((statement: { sql: string }) => statement.sql)).toEqual([
      expect.stringContaining('UPDATE question_reports'),
      expect.stringContaining('CREATE UNIQUE INDEX IF NOT EXISTS idx_question_reports_one_open'),
    ]);
  });
});

describe('the question report queue', () => {
  beforeEach(async () => {
    await initializeQuestionReportTables();
  });

  test('resolving a report is false when nothing is open', async () => {
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [], rowsAffected: 0 });

    await expect(resolveQuestionReport('gone')).resolves.toBe(false);
    // Only an open report can be resolved, so resolving twice is not a success
    expect(execute.mock.calls[0][0].sql).toContain("WHERE id = ? AND status = 'open'");
  });

  test('lists reports newest first with their snapshots', async () => {
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValueOnce({
      rows: [
        {
          id: 'report-1', test_id: 'test-1', question_id: 'q-1', user_id: 'user-1', reason: 'bogus',
          comment: null, question_text: 'Q?', question_options: '["Lung","Heart"]', correct_answer: 'B',
          test_title: 'T', status: 'open', created_at: '2026-12-10 09:00:00', resolved_at: null,
        },
        {
          id: 'report-2', test_id: 'test-2', question_id: 'q-2', user_id: null, reason: 'typo',
          comment: 'note', question_text: 'Q2?', question_options: 'not json', correct_answer: null,
          test_title: null, status: 'resolved', created_at: null, resolved_at: '2026-12-11 09:00:00',
        },
      ],
      rowsAffected: 2,
    });

    const reports = await getQuestionReports(9999);

    expect(reports).toEqual([
      {
        id: 'report-1', testId: 'test-1', questionId: 'q-1', userId: 'user-1',
        // A reason the code does not know reads as "other"
        reason: 'other', comment: null, questionText: 'Q?', options: ['Lung', 'Heart'], correctAnswer: 'B',
        testTitle: 'T', status: 'open', createdAt: '2026-12-10 09:00:00', resolvedAt: null,
      },
      {
        id: 'report-2', testId: 'test-2', questionId: 'q-2', userId: null,
        reason: 'typo', comment: 'note', questionText: 'Q2?',
        // A malformed choices snapshot reads as "no choices"
        options: null, correctAnswer: null,
        testTitle: null, status: 'resolved', createdAt: null, resolvedAt: '2026-12-11 09:00:00',
      },
    ]);
    const query = execute.mock.calls[0][0];
    expect(query.sql).toContain('ORDER BY created_at DESC');
    expect(query.sql).toContain('WHERE status = ?');
    expect(query.sql).toContain('LIMIT 200'); // the ceiling
    expect(query.args).toEqual(['open']);
  });

  test('counts the open reports', async () => {
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [{ count: 7 }] });

    await expect(countOpenQuestionReports()).resolves.toBe(7);
    expect(execute.mock.calls[0][0].sql).toContain("WHERE status = 'open'");
  });
});

describe('getUserStats streak', () => {
  /** SQLite date() text for `offset` whole days before today, in UTC. */
  const day = (offset: number) =>
    new Date(Date.now() - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  test('asks the database for one row per practised day, not one per attempt', async () => {
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValue({ rows: [] });

    const stats = await getUserStats('user-1');

    const dayQuery = execute.mock.calls[2][0];
    expect(dayQuery.sql).toContain('SELECT DISTINCT date(completed_at) AS day');
    expect(dayQuery.args).toEqual(['user-1']);
    expect(stats.streak).toEqual({ current: 0, longest: 0, activeDays: 0 });
  });

  test('derives the streak from the days the database returns', async () => {
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValueOnce({ rows: [{ count: 3, avg_score: 80 }] });
    execute.mockResolvedValueOnce({ rows: [{ count: 5 }] });
    execute.mockResolvedValueOnce({ rows: [{ day: day(0) }, { day: day(1) }, { day: day(1) }, { day: null }] });

    const stats = await getUserStats('user-1');

    expect(stats).toMatchObject({ testsCompleted: 3, averageScore: 80, testsCreated: 5 });
    expect(stats.streak).toEqual({ current: 2, longest: 2, activeDays: 2 });
  });
});

describe('getTestSummariesByIds', () => {
  test('says which tests are public, which is what decides whether sharing is offered', async () => {
    const execute = getMockClient().execute;
    execute.mockClear();
    execute.mockResolvedValueOnce({
      rows: [
        { id: 'public-1', year: 2026, title: 'P', topic: 'A', difficulty: 'Easy', total_time: 60, total_points: 5, is_public: 1, question_count: 5 },
        { id: 'private-1', year: 2026, title: 'Q', topic: 'A', difficulty: 'Easy', total_time: 60, total_points: 5, is_public: 0, question_count: 5 },
      ],
    });

    const summaries = await getTestSummariesByIds(['public-1', 'private-1']);

    expect(summaries.map((summary) => [summary.id, summary.isPublic])).toEqual([
      ['public-1', true],
      ['private-1', false],
    ]);
    // Read from the row itself, alongside the rest of the listing
    expect(execute.mock.calls[0][0].sql).toContain('tests.*');
  });
});
