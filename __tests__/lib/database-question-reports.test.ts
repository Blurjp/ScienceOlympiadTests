/**
 * Integration test for question reports against a real libSQL file. Unlike
 * database.test.ts (mocked client), this runs the real statements, so the
 * schema, the unique index that allows one open report per user and
 * question, the handling of two racing requests, who may report what, and
 * the snapshots are all exercised end to end.
 */
import { createClient, type Client } from '@libsql/client';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as database from '@/lib/database';

const SCHEMA = `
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
    is_public BOOLEAN DEFAULT 0,
    share_token TEXT,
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
    option_order INTEGER NOT NULL,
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
    completed_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`;

// The reports table as the first cut of this feature created it: no choices
// or answer key in the snapshot, and nothing stopping two open reports.
const FIRST_CUT_REPORTS_TABLE = `
  CREATE TABLE question_reports (
    id TEXT PRIMARY KEY,
    test_id TEXT NOT NULL,
    question_id TEXT NOT NULL,
    user_id TEXT,
    reason TEXT NOT NULL,
    comment TEXT,
    question_text TEXT,
    test_title TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    resolved_at DATETIME
  );
`;

describe('question reports (real libSQL file)', () => {
  let dir: string;
  let inspector: Client;
  const previousUrl = process.env.TURSO_DATABASE_URL;
  const previousToken = process.env.TURSO_AUTH_TOKEN;

  const scalar = async (sql: string) =>
    ((await inspector.execute(sql)).rows[0] as Record<string, unknown> | undefined)?.value;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sot-question-reports-'));
    const dbPath = path.join(dir, 'reports.db');

    const seed = createClient({ url: `file:${dbPath}` });
    await seed.executeMultiple(SCHEMA + FIRST_CUT_REPORTS_TABLE);
    await seed.batch([
      { sql: "INSERT INTO users (id, email) VALUES ('student', 'student@example.com')", args: [] },
      { sql: "INSERT INTO users (id, email) VALUES ('other', 'other@example.com')", args: [] },
      {
        // Two public tests owned by `student`; three private tests owned by `other`:
        // one shared by link, one not, and one that `student` attempted (below)
        sql: `INSERT INTO tests (id, user_id, year, title, difficulty, total_time, total_points, topic, is_public, share_token)
              VALUES ('anatomy', 'student', 2026, 'Anatomy Test', 'Easy', 600, 2, 'Anatomy', 1, NULL),
                     ('astro', 'student', 2026, 'Astronomy Test', 'Easy', 600, 1, 'Astronomy', 1, NULL),
                     ('secret', 'other', 2026, 'Secret Test', 'Easy', 600, 1, 'Anatomy', 0, NULL),
                     ('shared', 'other', 2026, 'Shared Test', 'Easy', 600, 1, 'Anatomy', 0, 'tok-1'),
                     ('retired', 'other', 2026, 'Retired Test', 'Easy', 600, 1, 'Anatomy', 0, NULL)`,
        args: [],
      },
      {
        sql: `INSERT INTO questions (id, test_id, type, question, correct_answer, points, category, question_order)
              VALUES ('mc-1', 'anatomy', 'multiple-choice', 'Which organ pumps blood?', 'B', 1, 'Circulation', 0),
                     ('sa-1', 'anatomy', 'short-answer', 'Name the largest organ', 'Skin', 1, 'Integumentary', 1),
                     ('astro-1', 'astro', 'short-answer', 'The fourth planet is?', 'Mars', 1, 'Planets', 0),
                     ('secret-q', 'secret', 'short-answer', 'Hidden question', 'A', 1, 'Hidden', 0),
                     ('shared-q', 'shared', 'short-answer', 'Shared question', 'A', 1, 'Shared', 0),
                     ('retired-q', 'retired', 'short-answer', 'Retired question', 'A', 1, 'Retired', 0)`,
        args: [],
      },
      {
        sql: `INSERT INTO question_options (question_id, option_text, option_order)
              VALUES ('mc-1', 'Lung', 0), ('mc-1', 'Heart', 1)`,
        args: [],
      },
      {
        // Two open reports for one student and one question, which only the
        // database can now prevent; a different question for the same student;
        // and two without a reporter, which no reporter can have "already sent"
        sql: `INSERT INTO question_reports
                (id, test_id, question_id, user_id, reason, question_text, test_title, created_at)
              VALUES ('report-old-1', 'anatomy', 'sa-1', 'student', 'typo', 'Name the largest organ', 'Anatomy Test', '2026-01-01 09:00:00'),
                     ('report-old-2', 'anatomy', 'sa-1', 'student', 'typo', 'Name the largest organ', 'Anatomy Test', '2026-01-02 09:00:00'),
                     ('report-old-3', 'astro', 'astro-1', 'student', 'other', 'The fourth planet is?', 'Astronomy Test', '2026-01-03 09:00:00'),
                     ('report-anon-1', 'astro', 'astro-1', NULL, 'other', 'The fourth planet is?', 'Astronomy Test', '2026-01-04 09:00:00'),
                     ('report-anon-2', 'astro', 'astro-1', NULL, 'other', 'The fourth planet is?', 'Astronomy Test', '2026-01-05 09:00:00')`,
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

  test('startup brings the first-cut table up to date', async () => {
    await database.initializeQuestionReportTables();

    const columns = (await inspector.execute('PRAGMA table_info(question_reports)')).rows.map((row) => row.name);
    expect(columns).toEqual(expect.arrayContaining(['question_options', 'correct_answer']));

    // The oldest report of a duplicated pair stays open; the newer one is closed
    const duplicates = await inspector.execute(
      "SELECT id, status, resolved_at FROM question_reports WHERE question_id = 'sa-1' ORDER BY id"
    );
    expect(duplicates.rows).toEqual([
      { id: 'report-old-1', status: 'open', resolved_at: null },
      expect.objectContaining({ id: 'report-old-2', status: 'resolved' }),
    ]);
    await expect(scalar("SELECT status AS value FROM question_reports WHERE id = 'report-old-3'")).resolves.toBe('open');
    // Reports without a reporter are not "the same student twice" and keep their place
    const anonymous = await inspector.execute(
      "SELECT id, status FROM question_reports WHERE question_id = 'astro-1' AND user_id IS NULL ORDER BY id"
    );
    expect(anonymous.rows).toEqual([
      { id: 'report-anon-1', status: 'open' },
      { id: 'report-anon-2', status: 'open' },
    ]);

    const indexes = (await inspector.execute('PRAGMA index_list(question_reports)')).rows;
    expect(indexes).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'idx_question_reports_one_open', unique: 1, partial: 1 }),
    ]));
  });

  test('the database itself refuses a second open report for one user and question', async () => {
    await expect(
      inspector.execute(
        "INSERT INTO question_reports (id, test_id, question_id, user_id, reason) VALUES ('manual', 'anatomy', 'sa-1', 'student', 'typo')"
      )
    ).rejects.toThrow(/UNIQUE/);
    // The same question can be reported by another student
    await inspector.execute(
      "INSERT INTO question_reports (id, test_id, question_id, user_id, reason) VALUES ('other-student', 'anatomy', 'sa-1', 'other', 'typo')"
    );
  });

  test('a new report snapshots the question from the test that holds it', async () => {
    // The request names only the question: a mistake review has no test of its own
    const result = await database.saveQuestionReport({
      questionId: 'mc-1', userId: 'student',
      reason: 'wrong-answer', comment: '  The key should be C  ',
    });

    expect(result).toMatchObject({ duplicate: false });
    const saved = (await database.getQuestionReports(200, 'all')).find((report) => report.id === result?.id);
    expect(saved).toMatchObject({
      testId: 'anatomy', questionId: 'mc-1', userId: 'student',
      reason: 'wrong-answer', comment: 'The key should be C',
      questionText: 'Which organ pumps blood?', options: ['Lung', 'Heart'], correctAnswer: 'B',
      testTitle: 'Anatomy Test', status: 'open',
    });
  });

  test('a repeat report is a duplicate that adds nothing', async () => {
    const openBefore = await database.countOpenQuestionReports();

    const repeat = await database.saveQuestionReport({
      questionId: 'mc-1', userId: 'student', reason: 'typo',
    });

    expect(repeat?.duplicate).toBe(true);
    expect(await database.countOpenQuestionReports()).toBe(openBefore);
  });

  test('two requests that race leave a single open report', async () => {
    const request: database.QuestionReportInput = {
      questionId: 'astro-1', userId: 'other', reason: 'unclear',
    };

    const [first, second] = await Promise.all([
      database.saveQuestionReport(request),
      database.saveQuestionReport(request),
    ]);

    const open = (await inspector.execute(
      "SELECT id FROM question_reports WHERE question_id = 'astro-1' AND user_id = 'other' AND status = 'open'"
    )).rows;
    expect(open).toHaveLength(1);
    expect(new Set([first?.id, second?.id])).toEqual(new Set([open[0].id]));
    expect([first?.duplicate, second?.duplicate].sort()).toEqual([false, true]);
  });

  test("a question from a test this user may not see cannot be reported, and is not confirmed", async () => {
    // `secret` is private, unshared, and not this user's; they never attempted it
    const hidden = await database.saveQuestionReport({ questionId: 'secret-q', userId: 'student', reason: 'typo' });
    const unknown = await database.saveQuestionReport({ questionId: 'no-such-question', userId: 'student', reason: 'typo' });

    // The same answer for both: a hidden id is never confirmed
    expect(hidden).toBeNull();
    expect(unknown).toBeNull();
    await expect(
      scalar("SELECT COUNT(*) AS value FROM question_reports WHERE question_id = 'secret-q' AND user_id = 'student'")
    ).resolves.toBe(0);
  });

  test('the owner of a private test can report its questions', async () => {
    const result = await database.saveQuestionReport({ questionId: 'secret-q', userId: 'other', reason: 'typo' });

    expect(result).toMatchObject({ duplicate: false });
    const saved = (await database.getQuestionReports(200, 'all')).find((report) => report.id === result?.id);
    expect(saved).toMatchObject({ questionId: 'secret-q', userId: 'other', testId: 'secret', testTitle: 'Secret Test' });
  });

  test('someone the owner shared a test with can report its questions', async () => {
    const result = await database.saveQuestionReport({ questionId: 'shared-q', userId: 'student', reason: 'unclear' });

    expect(result).toMatchObject({ duplicate: false });
  });

  test('someone who attempted a private test can still report its questions', async () => {
    // Shared, attempted, then unshared: the questions are still in their mistake review
    await inspector.batch([
      {
        sql: `INSERT INTO test_results
                (id, test_id, user_id, score, total_points, percentage, correct_answers, total_questions, time_spent)
              VALUES ('r-retired', 'retired', 'student', 0, 1, 0, 0, 1, 60)`,
        args: [],
      },
    ], 'write');

    const result = await database.saveQuestionReport({ questionId: 'retired-q', userId: 'student', reason: 'typo' });

    expect(result).toMatchObject({ duplicate: false });
  });

  test('the snapshot outlives the test it was reported from', async () => {
    await database.deleteTest('anatomy');
    await expect(scalar('SELECT COUNT(*) AS value FROM questions')).resolves.toBe(4);

    const reports = await database.getQuestionReports(200, 'all');
    expect(reports.filter((report) => report.questionId === 'mc-1')).toEqual([
      expect.objectContaining({
        questionText: 'Which organ pumps blood?', options: ['Lung', 'Heart'],
        correctAnswer: 'B', testTitle: 'Anatomy Test',
      }),
    ]);
  });

  test('resolving closes a report exactly once', async () => {
    await expect(database.resolveQuestionReport('report-old-3')).resolves.toBe(true);
    await expect(database.resolveQuestionReport('report-old-3')).resolves.toBe(false);

    const openReports = await database.getQuestionReports(9999);
    expect(openReports).toHaveLength(await database.countOpenQuestionReports());
    expect(openReports.map((report) => report.id)).not.toContain('report-old-3');
  });

  test('the listing is newest first and bounded', async () => {
    const newestTwo = await database.getQuestionReports(2, 'all');
    const everything = await database.getQuestionReports(9999, 'all');

    expect(newestTwo).toHaveLength(2);
    expect(everything.length).toBeGreaterThan(2);
    // The seeded report from January is the oldest, so it is last and left out
    expect(everything[everything.length - 1]?.id).toBe('report-old-1');
    expect(newestTwo.map((report) => report.id)).not.toContain('report-old-1');
  });

  test('profile stats need only one row per practised day', async () => {
    await inspector.batch([
      {
        sql: `INSERT INTO test_results
                (id, test_id, user_id, score, total_points, percentage, correct_answers, total_questions, time_spent, completed_at)
              VALUES ('r-1', 'anatomy', 'other', 1, 2, 50, 1, 2, 60, '2026-01-01 09:00:00'),
                     ('r-2', 'anatomy', 'other', 2, 2, 100, 2, 2, 50, '2026-01-01 18:00:00'),
                     ('r-3', 'anatomy', 'other', 1, 2, 50, 1, 2, 70, '2026-01-02 08:00:00')`,
        args: [],
      },
    ], 'write');

    const stats = await database.getUserStats('other');

    expect(stats).toMatchObject({ testsCompleted: 3, averageScore: 67, testsCreated: 3 });
    // Three attempts over two consecutive days, long ago
    expect(stats.streak).toEqual({ current: 0, longest: 2, activeDays: 2 });
  });
});
