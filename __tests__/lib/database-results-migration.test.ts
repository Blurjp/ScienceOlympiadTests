/**
 * Integration test for the one-off migration that keeps attempt history when
 * a test is deleted. Unlike database.test.ts (mocked client), this runs the
 * real lib/database.ts startup against a real libSQL file database created
 * with the ORIGINAL schema — test_results.test_id ON DELETE CASCADE — so the
 * rebuild, the preserved rows and the delete are exercised end to end.
 */
import { createClient, type Client } from '@libsql/client';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as database from '@/lib/database';

// The schema as it was before results were kept: the only difference that
// matters here is the cascade on test_results.test_id.
const ORIGINAL_SCHEMA = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    name TEXT,
    image TEXT,
    provider TEXT,
    provider_account_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE tests (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    year INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    difficulty TEXT,
    total_time INTEGER NOT NULL,
    total_points INTEGER NOT NULL,
    topic TEXT NOT NULL,
    source_url TEXT,
    pdf_path TEXT,
    is_public BOOLEAN DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE TABLE questions (
    id TEXT PRIMARY KEY,
    test_id TEXT NOT NULL,
    type TEXT,
    question TEXT NOT NULL,
    correct_answer TEXT NOT NULL,
    points INTEGER NOT NULL,
    category TEXT NOT NULL,
    question_order INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE CASCADE
  );
  CREATE TABLE question_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id TEXT NOT NULL,
    option_text TEXT NOT NULL,
    question_order INTEGER NOT NULL,
    FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
  );
  CREATE TABLE test_results (
    id TEXT PRIMARY KEY,
    test_id TEXT NOT NULL,
    user_id TEXT,
    score INTEGER NOT NULL,
    total_points INTEGER NOT NULL,
    percentage REAL NOT NULL,
    correct_answers INTEGER NOT NULL,
    total_questions INTEGER NOT NULL,
    time_spent INTEGER NOT NULL,
    completed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
  );
`;

describe('test_results migration (real libSQL file)', () => {
  let dir: string;
  let dbPath: string;
  let inspector: Client;
  const previousUrl = process.env.TURSO_DATABASE_URL;
  const previousToken = process.env.TURSO_AUTH_TOKEN;

  const scalar = async (sql: string) =>
    ((await inspector.execute(sql)).rows[0] as Record<string, unknown> | undefined)?.value;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sot-results-migration-'));
    dbPath = path.join(dir, 'results.db');

    // A database exactly as an older deployment would have it, with attempts
    // by the owner and by another user.
    const seed = createClient({ url: `file:${dbPath}` });
    await seed.executeMultiple(ORIGINAL_SCHEMA);
    await seed.batch([
      { sql: "INSERT INTO users (id, email) VALUES ('owner', 'owner@example.com')", args: [] },
      { sql: "INSERT INTO users (id, email) VALUES ('someone', 'someone@example.com')", args: [] },
      {
        sql: `INSERT INTO tests (id, user_id, year, title, difficulty, total_time, total_points, topic, is_public)
              VALUES ('test-1', 'owner', 2026, 'Astronomy', 'Medium', 600, 10, 'Astronomy', 1)`,
        args: [],
      },
      {
        sql: `INSERT INTO questions (id, test_id, type, question, correct_answer, points, category, question_order)
              VALUES ('q-1', 'test-1', 'short-answer', 'Q?', 'A', 5, 'Astronomy', 0)`,
        args: [],
      },
      {
        sql: `INSERT INTO question_options (question_id, option_text, question_order) VALUES ('q-1', 'A', 0)`,
        args: [],
      },
      {
        sql: `INSERT INTO test_results
                (id, test_id, user_id, score, total_points, percentage, correct_answers, total_questions, time_spent)
              VALUES
                ('r-1', 'test-1', 'owner', 5, 10, 50, 1, 2, 120),
                ('r-2', 'test-1', 'someone', 10, 10, 100, 2, 2, 100)`,
        args: [],
      },
    ], 'write');
    await seed.close();

    inspector = createClient({ url: `file:${dbPath}` });

    // Point the app's client at the copy. Deleting the token keeps a stray
    // CI variable from being passed to a file URL.
    delete process.env.TURSO_AUTH_TOKEN;
    process.env.TURSO_DATABASE_URL = `file:${dbPath}`;
  });

  afterAll(async () => {
    if (previousUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previousUrl;
    if (previousToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = previousToken;
    await inspector?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('the original schema would have cascaded deletes from tests', async () => {
    const { rows } = await inspector.execute('PRAGMA foreign_key_list(test_results)');
    const testIdKey = rows.find((row) => row.from === 'test_id');
    expect(testIdKey).toMatchObject({ table: 'tests', on_delete: 'CASCADE' });
  });

  test('startup rebuilds the table without the cascade and keeps every attempt', async () => {
    const logged = jest.spyOn(console, 'log').mockImplementation(() => {});

    // Any exported function runs the (once per process) startup DDL + migration
    await expect(database.getTestOwner('test-1')).resolves.toEqual({ userId: 'owner' });

    expect(logged).toHaveBeenCalledWith(expect.stringContaining('Migrated test_results'));
    logged.mockRestore();

    const { rows } = await inspector.execute(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'test_results'"
    );
    const definition = String(rows[0].sql);
    expect(definition).not.toMatch(/test_id[\s\S]*ON DELETE CASCADE/);
    expect(database.resultsTableCascadesOnTestDelete(definition)).toBe(false);

    // The user_id key survives the rebuild; the test_id key is gone
    const keys = await inspector.execute('PRAGMA foreign_key_list(test_results)');
    expect(keys.rows.map((row) => row.from)).toEqual(['user_id']);
    expect(keys.rows[0]).toMatchObject({ table: 'users', on_delete: 'SET NULL' });

    // Both users' attempts are intact, values included
    const attempts = await inspector.execute(
      'SELECT id, user_id, score, percentage FROM test_results ORDER BY id'
    );
    expect(attempts.rows).toEqual([
      { id: 'r-1', user_id: 'owner', score: 5, percentage: 50 },
      { id: 'r-2', user_id: 'someone', score: 10, percentage: 100 },
    ]);
  });

  test('deleting the test afterwards keeps the history for both users', async () => {
    await database.deleteTest('test-1');

    await expect(scalar('SELECT COUNT(*) AS value FROM tests')).resolves.toBe(0);
    await expect(scalar('SELECT COUNT(*) AS value FROM questions')).resolves.toBe(0);
    await expect(scalar('SELECT COUNT(*) AS value FROM question_options')).resolves.toBe(0);
    await expect(scalar('SELECT COUNT(*) AS value FROM test_results')).resolves.toBe(2);
    await expect(database.getUserTestResults('someone')).resolves.toHaveLength(1);
  });

  test('the migrated table carries the title snapshot and per-question answers', async () => {
    const columns = (await inspector.execute('PRAGMA table_info(test_results)')).rows.map((row) => row.name);
    expect(columns).toEqual(expect.arrayContaining(['test_title', 'answers_json']));

    await database.saveTestResult({
      id: 'r-3', testId: 'not-persisted', userId: 'someone', score: 1, totalPoints: 2,
      percentage: 50, correctAnswers: 1, totalQuestions: 2, timeSpent: 60,
      testTitle: 'Mistake review: Astronomy',
      answers: [{ questionId: 'q9', answer: 'wrong' }],
    });

    const stored = (await database.getUserTestResults('someone')).find((result) => result.id === 'r-3');
    expect(stored).toMatchObject({
      testTitle: 'Mistake review: Astronomy',
      answers: [{ questionId: 'q9', answer: 'wrong' }],
    });
  });
});
