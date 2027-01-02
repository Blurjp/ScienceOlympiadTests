import { createClient, Client, InStatement } from '@libsql/client';
import crypto from 'crypto';
import { Test, Question, QuestionSource, TestSummary, UserAnswer } from './types';
import { normalizeTopic } from './topic-utils';
import { mapDifficultyForDatabase } from './difficulty';
import { computeStreaks, type StreakStats } from './streaks';
import { QUESTION_REPORT_REASONS, type QuestionReportReason } from './question-reports';
import { SEASON_2027_DIVISIONS, topicsForDivision } from './divisions';
import {
  normalizeDivision,
  resolveArchiveUrl,
  type ArchiveDivision,
  type OnlineTestFacets,
  type ScrapedArchiveFacets,
  type ScrapedEventGroup,
} from './test-archive';
import { isWinBackCampaign, type WinBackCampaign } from './win-back-campaigns';
import { isProSubscription } from './subscription-status';

let db: Client | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;

/** Fill tests.division from the current season's roster for rows that
 * predate the column or were inserted without one. Idempotent, and one
 * cheap SELECT per cold start once everything is filled. */
async function backfillTestDivisions(database: Client): Promise<void> {
  try {
    const pending = await database.execute('SELECT DISTINCT topic FROM tests WHERE division IS NULL');
    for (const row of pending.rows) {
      const topic = (row as { topic?: string | null }).topic;
      if (!topic) continue;
      const division = SEASON_2027_DIVISIONS[topic];
      // 'past' (off the current slate) and unknown events stay untagged
      if (division !== 'B' && division !== 'C' && division !== 'BC') continue;
      await database.execute({
        sql: 'UPDATE tests SET division = ? WHERE division IS NULL AND topic = ?',
        args: [division, topic],
      });
    }
  } catch (error) {
    // Another instance may have added the column first; those rows simply
    // get tagged on the next start.
    console.error('Failed to backfill test divisions:', error);
  }
}

function getClient(): Client {
  if (!db) {
    // Use Turso in production, local file in development
    if (process.env.TURSO_DATABASE_URL) {
      db = createClient({
        url: process.env.TURSO_DATABASE_URL,
        authToken: process.env.TURSO_AUTH_TOKEN,
      });
    } else {
      // Local SQLite file for development
      db = createClient({
        url: 'file:scioly.db',
      });
    }
  }
  return db;
}

async function initializeDatabase() {
  if (initialized) return;
  // Memoize the in-flight initialization so concurrent cold-start requests
  // don't re-run the DDL in parallel
  if (initPromise) return initPromise;
  initPromise = doInitializeDatabase().then(() => {
    initialized = true;
  }).catch((error) => {
    initPromise = null;
    throw error;
  });
  return initPromise;
}

async function doInitializeDatabase() {
  if (initialized) return;

  const database = getClient();

  // Create users table
  await database.execute(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      image TEXT,
      provider TEXT,
      provider_account_id TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Create tests table
  await database.execute(`
    CREATE TABLE IF NOT EXISTS tests (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      year INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      difficulty TEXT CHECK(difficulty IN ('Invitational', 'Regional', 'State', 'National', 'Easy', 'Medium', 'Hard')),
      total_time INTEGER NOT NULL,
      total_points INTEGER NOT NULL,
      topic TEXT NOT NULL,
      region TEXT CHECK(region IN ('Invitational', 'Regionals', 'States', 'Nationals')),
      source_url TEXT,
      pdf_path TEXT,
      -- New databases default to private. Existing tables keep their own
      -- default; saveTest() always writes this column explicitly, and there
      -- is a one-off UPDATE (scripts/make-imports-private.sql) for rows
      -- already imported. Third-party exams must never publish by default.
      is_public BOOLEAN DEFAULT 0,
      -- Search-indexing quality bar for per-test pages. Set ONLY via the
      -- admin toggle (POST /api/admin/tests) after a human review; never
      -- derived at render time from question counts. Initial seed:
      -- scripts/apply-curated-indexable.js
      indexable BOOLEAN DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  // Add region column if it doesn't exist (for existing databases)
  try {
    await database.execute(`ALTER TABLE tests ADD COLUMN region TEXT CHECK(region IN ('Invitational', 'Regionals', 'States', 'Nationals'))`);
  } catch (e) {
    // Column already exists, ignore
  }

  // Add indexable column if it doesn't exist (for existing databases).
  // CREATE TABLE IF NOT EXISTS never rewrites an existing table, so the
  // ALTER is what actually brings production up to date.
  try {
    await database.execute(`ALTER TABLE tests ADD COLUMN indexable BOOLEAN DEFAULT 0`);
  } catch (e) {
    // Column already exists, ignore
  }

  // A share token lets a private test be reached through a link without
  // listing it in the public library. NULL = not shared.
  try {
    await database.execute(`ALTER TABLE tests ADD COLUMN share_token TEXT`);
  } catch (e) {
    // Column already exists, ignore
  }

  // Test Archive facets: `tournament` names the competition a past exam
  // came from and `division` is 'B', 'C', or 'BC'. Both stay NULL for
  // AI-generated tests and rows that predate the columns.
  try {
    await database.execute(`ALTER TABLE tests ADD COLUMN tournament TEXT`);
  } catch (e) {
    // Column already exists, ignore
  }
  try {
    await database.execute(`ALTER TABLE tests ADD COLUMN division TEXT`);
  } catch (e) {
    // Column already exists, ignore
  }
  await backfillTestDivisions(database);

  // Add subscription columns to users table if they don't exist
  try {
    await database.execute(`ALTER TABLE users ADD COLUMN stripe_customer_id TEXT UNIQUE`);
  } catch (e) {
    // Column already exists, ignore
  }
  try {
    await database.execute(`ALTER TABLE users ADD COLUMN subscription_status TEXT DEFAULT 'free'`);
  } catch (e) {
    // Column already exists, ignore
  }
  try {
    await database.execute(`ALTER TABLE users ADD COLUMN subscription_id TEXT`);
  } catch (e) {
    // Column already exists, ignore
  }
  try {
    await database.execute(`ALTER TABLE users ADD COLUMN subscription_current_period_end DATETIME`);
  } catch (e) {
    // Column already exists, ignore
  }
  try {
    await database.execute(`ALTER TABLE users ADD COLUMN subscription_cancel_at_period_end BOOLEAN`);
  } catch (e) {
    // Column already exists, ignore
  }

  // Create questions table
  await database.execute(`
    CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY,
      test_id TEXT NOT NULL,
      type TEXT CHECK(type IN ('multiple-choice', 'short-answer', 'diagram', 'calculation')),
      question TEXT NOT NULL,
      correct_answer TEXT NOT NULL,
      points INTEGER NOT NULL,
      category TEXT NOT NULL,
      question_order INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (test_id) REFERENCES tests(id) ON DELETE CASCADE
    )
  `);

  // Where an archive question is printed (JSON QuestionSource); null for others
  try {
    await database.execute(`ALTER TABLE questions ADD COLUMN source TEXT`);
  } catch {
    // Column already exists
  }

  // Create question_options table for multiple choice
  await database.execute(`
    CREATE TABLE IF NOT EXISTS question_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_id TEXT NOT NULL,
      option_text TEXT NOT NULL,
      option_order INTEGER NOT NULL,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
    )
  `);

  // Create test_results table
  // Results are history and outlive the test they belong to: when a test is
  // deleted, every user's attempts stay. test_id therefore deliberately has
  // NO foreign key — a cascade here would wipe that history. (Databases
  // created before this are rebuilt by preserveResultsOnTestDelete below.)
  await database.execute(`
    CREATE TABLE IF NOT EXISTS test_results (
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
      -- Written when a result is saved so history survives a deleted test and
      -- can name a test the viewer may not own (a shared test).
      test_title TEXT,
      -- The user's per-question answers, for "practice your mistakes".
      answers_json TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  // Create indexes
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_tests_year ON tests(year)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_tests_topic ON tests(topic)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_tests_difficulty ON tests(difficulty)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_tests_user_id ON tests(user_id)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_tests_topic_year ON tests(topic, year)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_tests_region ON tests(region)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_questions_test_id ON questions(test_id)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_questions_category ON questions(category)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_question_options_question_id ON question_options(question_id)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_test_results_user_id ON test_results(user_id)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_test_results_test_id ON test_results(test_id)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_tests_share_token ON tests(share_token)`);

  await preserveResultsOnTestDelete(database);

  // Columns added after the results table first shipped. A database that was
  // just rebuilt above already has them; the ALTER is a no-op there.
  for (const column of ['test_title TEXT', 'answers_json TEXT']) {
    try {
      await database.execute(`ALTER TABLE test_results ADD COLUMN ${column}`);
    } catch (e) {
      // Column already exists, ignore
    }
  }

  initialized = true;
}

/**
 * True when a `test_results` table definition still cascades deletes from
 * `tests` (the original schema). Kept pure so the detection is testable.
 */
export function resultsTableCascadesOnTestDelete(createSql: string | null | undefined): boolean {
  if (!createSql) return false;
  return /FOREIGN KEY\s*\(\s*test_id\s*\)\s*REFERENCES\s+tests\s*\(\s*id\s*\)\s*ON\s+DELETE\s+CASCADE/i
    .test(createSql);
}

/**
 * One-off migration for databases created before results were kept on test
 * deletion: rebuild `test_results` without the cascade. sqlite_master is read
 * instead of PRAGMA foreign_key_list so this also works on remote Turso,
 * where PRAGMA support varies. The rebuild is a single atomic batch; if the
 * platform refuses it, the app still starts and the old behaviour remains.
 */
async function preserveResultsOnTestDelete(database: Client) {
  try {
    const { rows } = await database.execute(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'test_results'"
    );
    if (!resultsTableCascadesOnTestDelete(rows[0]?.sql as string | undefined)) return;

    await database.batch([
      {
        sql: `CREATE TABLE test_results_kept (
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
          test_title TEXT,
          answers_json TEXT,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
        )`,
        args: [],
      },
      {
        // Explicit columns: the source table may predate test_title/answers_json
        sql: `INSERT INTO test_results_kept
                (id, test_id, user_id, score, total_points, percentage, correct_answers, total_questions, time_spent, completed_at)
              SELECT id, test_id, user_id, score, total_points, percentage, correct_answers, total_questions, time_spent, completed_at
              FROM test_results`,
        args: [],
      },
      { sql: 'DROP TABLE test_results', args: [] },
      { sql: 'ALTER TABLE test_results_kept RENAME TO test_results', args: [] },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_test_results_user_id ON test_results(user_id)', args: [] },
      { sql: 'CREATE INDEX IF NOT EXISTS idx_test_results_test_id ON test_results(test_id)', args: [] },
    ], 'write');
    console.log('Migrated test_results: attempt history is now kept when a test is deleted');
  } catch (error) {
    console.error('Could not drop the test_results cascade; deleting a test may still remove its results:', error);
  }
}

// Get database with initialization
async function getDatabase(): Promise<Client> {
  await initializeDatabase();
  return getClient();
}

// Test operations
/**
 * Persist a test atomically (test row + questions + options in one batch).
 *
 * `isPublic` defaults to FALSE: anything not explicitly published stays out
 * of the shared library. Only the fully original AI generators (template and
 * LLM question writers) pass true; verbatim imports (URL import,
 * uploaded-PDF parsing) and exam-inspired output (derived from someone
 * else's exam, and an LLM can reproduce source questions near-verbatim)
 * keep the default so third-party material is never re-hosted publicly
 * without an explicit opt-in.
 */
export class TestWriteForbiddenError extends Error {}

export async function saveTest(
  test: Test,
  sourceUrl?: string,
  pdfPath?: string,
  userId?: string,
  isPublic = false,
  edit?: { isAdmin: boolean }
) {
  const database = await getDatabase();

  // Build all statements and execute them in a single atomic batch so a
  // mid-save failure can't leave a test with partial questions.
  // Column values shared by the INSERT and the edit-path UPDATE. Both lists
  // stay explicit: slicing the INSERT args positionally would silently shift
  // values the moment a column is added.
  const testRow = {
    id: test.id,
    userId: userId || null,
    year: test.year,
    title: test.title,
    description: test.description,
    // Existing databases enforce a narrow CHECK constraint on difficulty
    // (Easy/Medium/Hard only), so competition-level values like 'Regional'
    // must always be mapped before persisting. Without this the INSERT
    // fails with SQLITE_CONSTRAINT and the test silently disappears from
    // the user's library ("My Tests Only" shows nothing).
    difficulty: test.difficulty ? mapDifficultyForDatabase(test.difficulty) : null,
    totalTime: test.totalTime,
    totalPoints: test.totalPoints,
    topic: test.topic,
    region: test.region || null,
    sourceUrl: sourceUrl || null,
    pdfPath: pdfPath || null,
    isPublic: isPublic ? 1 : 0,
  };
  const statements: { sql: string; args: any[] }[] = [
    {
      sql: `INSERT INTO tests
        (id, user_id, year, title, description, difficulty, total_time, total_points, topic, region, source_url, pdf_path, is_public)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        testRow.id,
        testRow.userId,
        testRow.year,
        testRow.title,
        testRow.description,
        testRow.difficulty,
        testRow.totalTime,
        testRow.totalPoints,
        testRow.topic,
        testRow.region,
        testRow.sourceUrl,
        testRow.pdfPath,
        testRow.isPublic
      ]
    },
  ];

  for (let index = 0; index < test.questions.length; index++) {
    const question = test.questions[index];
    statements.push({
      sql: `INSERT INTO questions
        (id, test_id, type, question, correct_answer, points, category, question_order, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        question.id,
        test.id,
        question.type,
        question.question,
        question.correctAnswer,
        question.points,
        question.category,
        index,
        question.source ? JSON.stringify(question.source) : null
      ]
    });

    if (question.options) {
      for (let optIndex = 0; optIndex < question.options.length; optIndex++) {
        statements.push({
          sql: 'INSERT INTO question_options (question_id, option_text, option_order) VALUES (?, ?, ?)',
          args: [question.id, question.options[optIndex], optIndex]
        });
      }
    }
  }

  if (!edit) {
    await database.batch(statements, 'write');
    return;
  }

  const transaction = await database.transaction('write');
  try {
    const { rows } = await transaction.execute({
      sql: 'SELECT user_id FROM tests WHERE id = ?',
      args: [test.id],
    });
    const existing = rows[0];
    if (existing && !edit.isAdmin && existing.user_id !== userId) {
      throw new TestWriteForbiddenError('You do not have permission to modify this test');
    }
    if (!existing) {
      await transaction.batch(statements);
    } else {
      await transaction.batch([
        {
          sql: `UPDATE tests SET year = ?, title = ?, description = ?, difficulty = ?,
                total_time = ?, total_points = ?, topic = ?, region = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?`,
          args: [
            testRow.year,
            testRow.title,
            testRow.description,
            testRow.difficulty,
            testRow.totalTime,
            testRow.totalPoints,
            testRow.topic,
            testRow.region,
            testRow.id,
          ],
        },
        {
          sql: 'DELETE FROM question_options WHERE question_id IN (SELECT id FROM questions WHERE test_id = ?)',
          args: [test.id],
        },
        { sql: 'DELETE FROM questions WHERE test_id = ?', args: [test.id] },
        ...statements.slice(1),
      ]);
    }
    await transaction.commit();
  } finally {
    transaction.close();
  }
}

// Lightweight ownership lookup used for auth checks
export async function getTestOwner(testId: string): Promise<{ userId: string | null } | null> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: 'SELECT user_id FROM tests WHERE id = ?',
    args: [testId]
  });
  if (result.rows.length === 0) return null;
  return { userId: ((result.rows[0] as any).user_id ?? null) as string | null };
}

// Batched lightweight summaries (title/topic) for many tests in one query
export async function getTestSummaries(
  testIds: string[],
  viewerId?: string
): Promise<Map<string, { title: string; topic: string }>> {
  const map = new Map<string, { title: string; topic: string }>();
  if (testIds.length === 0) return map;

  const database = await getDatabase();
  for (const idChunk of chunk(testIds, 500)) {
    const placeholders = idChunk.map(() => '?').join(',');
    const result = await database.execute({
      // Only public tests (or the viewer's own) resolve to a title.
      sql: `SELECT id, title, topic FROM tests WHERE id IN (${placeholders}) AND (is_public = 1 OR user_id = ?)`,
      args: [...idChunk, viewerId ?? ''],
    });
    for (const row of result.rows as any[]) {
      map.set(row.id, { title: row.title, topic: row.topic });
    }
  }
  return map;
}

export async function getTest(testId: string): Promise<Test | null> {
  const database = await getDatabase();

  const testResult = await database.execute({
    sql: 'SELECT * FROM tests WHERE id = ?',
    args: [testId]
  });

  if (testResult.rows.length === 0) return null;
  const test = testResult.rows[0] as any;

  return loadTestWithOptions(database, test);
}

// Load one test row's questions + options (shared by getTest and the
// public per-test pages).
async function loadTestWithOptions(database: Client, test: any): Promise<Test> {
  const testId = test.id;
  const questionsResult = await database.execute({
    sql: 'SELECT * FROM questions WHERE test_id = ? ORDER BY question_order',
    args: [testId]
  });

  // Single query for all options of this test's questions (avoids N+1)
  const optionsResult = questionsResult.rows.length > 0
    ? await database.execute({
        sql: `SELECT question_id, option_text FROM question_options
              WHERE question_id IN (SELECT id FROM questions WHERE test_id = ?)
              ORDER BY option_order`,
        args: [testId]
      })
    : { rows: [] as any[] };

  const optionsByQuestion = new Map<string, string[]>();
  for (const o of optionsResult.rows as any[]) {
    const list = optionsByQuestion.get(o.question_id) || [];
    list.push(o.option_text);
    optionsByQuestion.set(o.question_id, list);
  }

  const questionWithOptions: Question[] = (questionsResult.rows as any[]).map(
    (q) => mapQuestionRow(q, optionsByQuestion)
  );

  return {
    id: test.id,
    year: test.year,
    title: test.title,
    description: test.description,
    difficulty: test.difficulty,
    totalTime: test.total_time,
    totalPoints: test.total_points,
    topic: test.topic,
    region: test.region || undefined,
    userId: test.user_id ?? null,
    isPublic: Boolean(test.is_public),
    questions: questionWithOptions,
  };
}

/** One question row plus its options, in the shape the test UI uses. */
function mapQuestionRow(q: any, optionsByQuestion: Map<string, string[]>): Question {
  return {
    id: q.id,
    type: q.type,
    question: q.question,
    correctAnswer: q.correct_answer,
    points: q.points,
    category: q.category,
    options: optionsByQuestion.has(q.id) ? optionsByQuestion.get(q.id)! : undefined,
    ...(q.source ? { source: parseQuestionSource(q.source) } : {}),
  };
}

function parseQuestionSource(json: string): QuestionSource | undefined {
  try {
    const source = JSON.parse(json);
    return typeof source?.file === 'string' && Number.isInteger(source.page) ? source : undefined;
  } catch {
    return undefined;
  }
}

/** This user's copy of an archive test, by the source it was saved with. */
export async function getUserTestIdBySource(userId: string, sourceUrl: string): Promise<string | null> {
  const database = await getDatabase();
  const { rows } = await database.execute({
    sql: 'SELECT id FROM tests WHERE user_id = ? AND source_url = ? ORDER BY created_at DESC LIMIT 1',
    args: [userId, sourceUrl],
  });
  return (rows[0]?.id as string | undefined) ?? null;
}

// --- Test sharing ----------------------------------------------------------
// A share token makes a private test reachable through a link without listing
// it in the public library. Only its owner can create or revoke one.

function generateShareToken(): string {
  return crypto.randomBytes(12).toString('base64url');
}

/**
 * The test's share token, creating it on first use. Returns null when the
 * user does not own the test. Calling it again returns the same token, so a
 * link that was already sent keeps working.
 */
export async function getOrCreateTestShare(testId: string, userId: string): Promise<string | null> {
  const database = await getDatabase();
  const existing = await database.execute({
    sql: 'SELECT share_token FROM tests WHERE id = ? AND user_id = ?',
    args: [testId, userId],
  });
  const row = existing.rows[0] as { share_token?: string | null } | undefined;
  if (!row) return null;
  if (row.share_token) return row.share_token;

  const token = generateShareToken();
  await database.execute({
    sql: 'UPDATE tests SET share_token = ? WHERE id = ? AND user_id = ? AND share_token IS NULL',
    args: [token, testId, userId],
  });
  // Two first-time shares racing: hand out whichever token was stored.
  const stored = await database.execute({
    sql: 'SELECT share_token FROM tests WHERE id = ?',
    args: [testId],
  });
  return ((stored.rows[0] as any)?.share_token as string | undefined) ?? token;
}

/** Invalidate the link. Returns whether the user owned the test. */
export async function revokeTestShare(testId: string, userId: string): Promise<boolean> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: 'UPDATE tests SET share_token = NULL WHERE id = ? AND user_id = ?',
    args: [testId, userId],
  });
  return (result.rowsAffected ?? 0) > 0;
}

/**
 * Whether a share token is the one issued for this test. The route uses it to
 * open a private test to someone who is neither its owner nor an admin.
 */
export async function matchesTestShare(testId: string, token: string): Promise<boolean> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: 'SELECT 1 FROM tests WHERE id = ? AND share_token = ?',
    args: [testId, token],
  });
  return result.rows.length > 0;
}

/** The test's name regardless of visibility, for a result's title snapshot. */
export async function getTestTitle(testId: string): Promise<string | null> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: 'SELECT title FROM tests WHERE id = ?',
    args: [testId],
  });
  return ((result.rows[0] as any)?.title as string | undefined) ?? null;
}

/** Topic and title for many tests, regardless of visibility. */
export async function getTestTopicsByIds(
  testIds: string[]
): Promise<Map<string, { topic: string; title: string }>> {
  const map = new Map<string, { topic: string; title: string }>();
  const database = await getDatabase();
  for (const idChunk of chunk(testIds, 500)) {
    const placeholders = idChunk.map(() => '?').join(',');
    const result = await database.execute({
      sql: `SELECT id, topic, title FROM tests WHERE id IN (${placeholders})`,
      args: idChunk,
    });
    for (const row of result.rows as any[]) {
      map.set(row.id, { topic: row.topic, title: row.title });
    }
  }
  return map;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

/** Questions with options for many tests, in a bounded number of queries. */
export async function getQuestionsByTestIds(testIds: string[]): Promise<Map<string, Question[]>> {
  const map = new Map<string, Question[]>();
  if (testIds.length === 0) return map;
  const database = await getDatabase();

  const rows: any[] = [];
  for (const idChunk of chunk(testIds, 500)) {
    const placeholders = idChunk.map(() => '?').join(',');
    const result = await database.execute({
      sql: `SELECT * FROM questions WHERE test_id IN (${placeholders}) ORDER BY test_id, question_order`,
      args: idChunk,
    });
    rows.push(...(result.rows as any[]));
  }

  const optionsByQuestion = new Map<string, string[]>();
  const questionIds = rows.map((q) => q.id as string);
  for (const idChunk of chunk(questionIds, 500)) {
    const placeholders = idChunk.map(() => '?').join(',');
    const options = await database.execute({
      sql: `SELECT question_id, option_text FROM question_options
            WHERE question_id IN (${placeholders}) ORDER BY option_order`,
      args: idChunk,
    });
    for (const o of options.rows as any[]) {
      const list = optionsByQuestion.get(o.question_id) || [];
      list.push(o.option_text);
      optionsByQuestion.set(o.question_id, list);
    }
  }

  for (const q of rows) {
    const list = map.get(q.test_id) || [];
    list.push(mapQuestionRow(q, optionsByQuestion));
    map.set(q.test_id, list);
  }
  return map;
}

// Load lightweight test summaries (no questions/options) for listings.
// Uses a question_count subquery so the browse grid gets everything it
// needs without the heavy joins.
async function loadTestSummaries(
  database: Client,
  whereClause: string,
  args: any[]
): Promise<TestSummary[]> {
  const rows = (await database.execute({
    sql: `SELECT tests.*,
            (SELECT COUNT(*) FROM questions WHERE test_id = tests.id) AS question_count
          FROM tests ${whereClause}`,
    args,
  })).rows;
  return (rows as any[]).map((test) => ({
    id: test.id,
    year: test.year,
    title: test.title,
    description: test.description,
    difficulty: test.difficulty,
    totalTime: test.total_time,
    totalPoints: test.total_points,
    topic: test.topic,
    region: test.region || undefined,
    userId: test.user_id ?? null,
    questionCount: test.question_count ?? 0,
    updatedAt: test.updated_at ?? undefined,
    indexable: Boolean(test.indexable),
    isPublic: Boolean(test.is_public),
    division: test.division || undefined,
    tournament: test.tournament || undefined,
  }));
}

// Load tests (with questions and options) using a fixed number of queries
// instead of one query per question (avoids severe N+1 fan-out)
async function loadTestsBulk(
  database: Client,
  whereClause: string,
  args: any[]
): Promise<Test[]> {
  const testRows = (await database.execute({
    sql: `SELECT * FROM tests ${whereClause}`,
    args,
  })).rows;
  if (testRows.length === 0) return [];

  const testIds = (testRows as any[]).map((t) => t.id);

  const questionsByTest = new Map<string, any[]>();
  for (const idChunk of chunk(testIds, 500)) {
    const placeholders = idChunk.map(() => '?').join(',');
    const qResult = await database.execute({
      sql: `SELECT * FROM questions WHERE test_id IN (${placeholders}) ORDER BY question_order`,
      args: idChunk,
    });
    for (const q of qResult.rows as any[]) {
      const list = questionsByTest.get(q.test_id) || [];
      list.push(q);
      questionsByTest.set(q.test_id, list);
    }
  }

  const allQuestionIds = Array.from(questionsByTest.values())
    .flat()
    .map((q: any) => q.id);

  const optionsByQuestion = new Map<string, string[]>();
  for (const idChunk of chunk(allQuestionIds, 500)) {
    const placeholders = idChunk.map(() => '?').join(',');
    const oResult = await database.execute({
      sql: `SELECT question_id, option_text FROM question_options WHERE question_id IN (${placeholders}) ORDER BY option_order`,
      args: idChunk,
    });
    for (const o of oResult.rows as any[]) {
      const list = optionsByQuestion.get(o.question_id) || [];
      list.push(o.option_text);
      optionsByQuestion.set(o.question_id, list);
    }
  }

  return (testRows as any[]).map((test) => ({
    id: test.id,
    year: test.year,
    title: test.title,
    description: test.description,
    difficulty: test.difficulty,
    totalTime: test.total_time,
    totalPoints: test.total_points,
    topic: test.topic,
    region: test.region || undefined,
    userId: test.user_id ?? null,
    questions: (questionsByTest.get(test.id) || []).map((q: any) => ({
      id: q.id,
      type: q.type,
      question: q.question,
      correctAnswer: q.correct_answer,
      points: q.points,
      category: q.category,
      options: optionsByQuestion.has(q.id) ? optionsByQuestion.get(q.id)! : undefined,
    })),
  }));
}

export async function getAllTests(): Promise<Test[]> {
  const database = await getDatabase();
  // Public-only: these legacy helpers back anonymous browse requests.
  return loadTestsBulk(database, 'WHERE is_public = 1 ORDER BY year DESC, title', []);
}

export async function getTestsByYear(year: number): Promise<Test[]> {
  const database = await getDatabase();
  return loadTestsBulk(database, 'WHERE is_public = 1 AND year = ? ORDER BY title', [year]);
}

export async function getTestsByTopic(topic: string): Promise<Test[]> {
  const database = await getDatabase();
  return loadTestsBulk(database, 'WHERE is_public = 1 AND topic = ? ORDER BY year DESC, title', [topic]);
}

export async function getTestsByYearAndTopic(year: number, topic: string): Promise<Test[]> {
  const database = await getDatabase();
  return loadTestsBulk(database, 'WHERE is_public = 1 AND year = ? AND topic = ? ORDER BY title', [year, topic]);
}

/**
 * A single test for the public per-test page (/tests/[topic]/[slug]).
 * Eligibility is enforced in SQL, not just in the page component: the test
 * must be public original content. Third-party imports (source_url set or
 * 'Imported from%'/'Parsed from%' descriptions) and generate-from-pdf
 * output ('Original Practice:%' titles) never get public pages.
 * Returns the test plus its updated_at timestamp for caching/sitemap use.
 */
export async function getPublicOriginalTest(
  testId: string
): Promise<{ test: Test; updatedAt: string | null } | null> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: `SELECT * FROM tests
          WHERE id = ?
            AND ${PAGE_ELIGIBLE_SQL}`,
    args: [testId],
  });
  if (result.rows.length === 0) return null;
  const row = result.rows[0] as any;
  const test = await loadTestWithOptions(database, row);
  test.isPublic = true;
  // The indexing quality bar lives in the row, set only via the admin
  // toggle - never derived here from question counts.
  test.indexable = Boolean(row.indexable);
  return { test, updatedAt: row.updated_at ?? null };
}

/** Public summaries for one topic (sibling-difficulty links on per-test
 * pages). Page eligibility is re-checked by the caller. */
export async function getPublicTestSummariesByTopic(
  topic: string
): Promise<TestSummary[]> {
  const database = await getDatabase();
  return loadTestSummaries(
    database,
    'WHERE is_public = 1 AND topic = ? ORDER BY difficulty, question_count DESC',
    [topic]
  );
}

/** Summaries for explicit test ids (sitemap lastmod for curated pages). */
export async function getTestSummariesByIds(
  ids: string[]
): Promise<TestSummary[]> {
  if (ids.length === 0) return [];
  const database = await getDatabase();
  const out: TestSummary[] = [];
  for (const idChunk of chunk(ids, 100)) {
    const placeholders = idChunk.map(() => '?').join(',');
    const rows = await loadTestSummaries(
      database,
      `WHERE id IN (${placeholders})`,
      idChunk
    );
    out.push(...rows);
  }
  return out;
}

// Page eligibility as SQL - must stay in sync with isPageEligibleTest() in
// lib/test-pages.ts (the page component re-checks with that predicate).
const PAGE_ELIGIBLE_SQL = `is_public = 1
      AND source_url IS NULL
      AND title NOT LIKE 'Original Practice:%'
      AND COALESCE(description, '') NOT LIKE 'Imported from%'
      AND COALESCE(description, '') NOT LIKE 'Parsed from%'`;

/**
 * All tests whose per-test pages search engines may INDEX (the `indexable`
 * flag, set only via the admin toggle). Backs the sitemap and the event-page
 * "indexed practice tests" links. Real updated_at is included for lastmod.
 */
export async function getIndexableTestSummaries(): Promise<TestSummary[]> {
  const database = await getDatabase();
  return loadTestSummaries(
    database,
    `WHERE ${PAGE_ELIGIBLE_SQL} AND indexable = 1 ORDER BY topic, difficulty`,
    []
  );
}

/** Indexable test summaries for one event page. */
export async function getIndexableTestsByTopic(
  topic: string
): Promise<TestSummary[]> {
  const database = await getDatabase();
  return loadTestSummaries(
    database,
    `WHERE ${PAGE_ELIGIBLE_SQL} AND indexable = 1 AND topic = ? ORDER BY difficulty`,
    [topic]
  );
}

/**
 * Every page-eligible public test regardless of indexable state, for the
 * admin toggle UI. Imports and generate-from-pdf output never appear here:
 * they have no public page to index.
 */
export async function getPageEligibleTestSummaries(): Promise<TestSummary[]> {
  const database = await getDatabase();
  return loadTestSummaries(
    database,
    `WHERE ${PAGE_ELIGIBLE_SQL} ORDER BY topic, difficulty, question_count DESC`,
    []
  );
}

/**
 * Admin toggle for the per-test-page indexing quality bar. Flipping ON is
 * refused for ineligible tests and for tests with fewer than 10 questions
 * (the documented bar); the human review itself is the admin's judgment and
 * is not derivable. Toggling bumps updated_at so the sitemap lastmod stays
 * truthful.
 */
export async function setTestIndexable(
  testId: string,
  indexed: boolean
): Promise<{ ok: boolean; reason?: string }> {
  const database = await getDatabase();
  if (indexed) {
    const check = await database.execute({
      sql: `SELECT (SELECT COUNT(*) FROM questions WHERE test_id = tests.id) AS question_count
            FROM tests WHERE id = ? AND ${PAGE_ELIGIBLE_SQL}`,
      args: [testId],
    });
    if (check.rows.length === 0) {
      return { ok: false, reason: 'Test not found or not eligible for a public page' };
    }
    if (Number((check.rows[0] as any).question_count) < 10) {
      return { ok: false, reason: 'Below the 10-question quality bar' };
    }
  }
  await database.execute({
    sql: 'UPDATE tests SET indexable = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    args: [indexed ? 1 : 0, testId],
  });
  return { ok: true };
}

/**
 * Flexible test search used by /api/tests. All filters are optional and
 * combined with AND. `search` matches (case-insensitively, ASCII) against
 * title, description, and topic; `userId` restricts to tests the user
 * generated or imported themselves; `viewerId` (the signed-in caller, when
 * not filtering to their own tests) additionally exposes the viewer's own
 * private tests alongside public ones.
 */
export interface TestFilters {
  topic?: string;
  year?: number;
  search?: string;
  userId?: string;
  viewerId?: string;
  /** 'B' or 'C'. Matches rows tagged with that division, 'BC' rows, and
   * untagged rows whose event runs in that division this season. */
  division?: string;
  /** Exact stored difficulty ('Easy' | 'Medium' | 'Hard' or a legacy level). */
  difficulty?: string;
  /** Tournament a past exam came from (Test Archive imports). */
  tournament?: string;
}

function buildTestFilterClause(filters: TestFilters): { whereClause: string; args: any[] } {
  const conditions: string[] = [];
  const args: any[] = [];

  // Visibility: private tests only ever appear for their owner.
  if (filters.userId) {
    // "My tests only" already implies ownership; private rows are expected.
    conditions.push('user_id = ?');
    args.push(filters.userId);
  } else if (filters.viewerId) {
    conditions.push('(is_public = 1 OR user_id = ?)');
    args.push(filters.viewerId);
  } else {
    conditions.push('is_public = 1');
  }

  if (filters.topic) {
    conditions.push('topic = ?');
    args.push(filters.topic);
  }
  if (filters.year) {
    conditions.push('year = ?');
    args.push(filters.year);
  }
  if (filters.division === 'B' || filters.division === 'C') {
    // Untagged rows are matched through the event roster so legacy data
    // still filters correctly.
    const topics = topicsForDivision(filters.division);
    if (topics.length > 0) {
      const placeholders = topics.map(() => '?').join(', ');
      conditions.push(`(division IN (?, 'BC') OR (division IS NULL AND topic IN (${placeholders})))`);
      args.push(filters.division, ...topics);
    } else {
      conditions.push("division IN (?, 'BC')");
      args.push(filters.division);
    }
  }
  if (filters.difficulty) {
    conditions.push('difficulty = ?');
    args.push(filters.difficulty);
  }
  if (filters.tournament) {
    conditions.push('tournament = ?');
    args.push(filters.tournament);
  }
  if (filters.search) {
    // Escape LIKE wildcards in user input so "%"/"_" match literally
    const pattern = `%${filters.search.replace(/([%_\\])/g, '\\$1')}%`;
    conditions.push(
      "(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR topic LIKE ? ESCAPE '\\')"
    );
    args.push(pattern, pattern, pattern);
  }

  const whereClause = conditions.length
    ? `WHERE ${conditions.join(' AND ')} ORDER BY year DESC, title`
    : 'ORDER BY year DESC, title';

  return { whereClause, args };
}

export async function searchTests(filters: TestFilters): Promise<Test[]> {
  const database = await getDatabase();
  const { whereClause, args } = buildTestFilterClause(filters);
  return loadTestsBulk(database, whereClause, args);
}

/** Summary variant of searchTests - no questions/options payload. */
export async function searchTestSummaries(filters: TestFilters): Promise<TestSummary[]> {
  const database = await getDatabase();
  const { whereClause, args } = buildTestFilterClause(filters);
  return loadTestSummaries(database, whereClause, args);
}

/** Lightweight summaries of tests for the homepage SSR payload.
 * Anonymous visitors see public tests only; a signed-in viewer also sees
 * their own private tests (imports) so their library doesn't vanish. */
export async function getAllTestSummaries(viewerId?: string): Promise<TestSummary[]> {
  const database = await getDatabase();
  const whereClause = viewerId
    ? 'WHERE (is_public = 1 OR user_id = ?) ORDER BY year DESC, title'
    : 'WHERE is_public = 1 ORDER BY year DESC, title';
  return loadTestSummaries(database, whereClause, viewerId ? [viewerId] : []);
}

export async function searchQuestions(filters: {
  topic?: string;
  category?: string;
  type?: string;
  difficulty?: string;
  year?: number;
  region?: string;
}): Promise<Question[]> {
  const database = await getDatabase();

  let query = `
    SELECT DISTINCT q.*, t.year as test_year, t.region as test_region FROM questions q
    JOIN tests t ON q.test_id = t.id
    WHERE t.is_public = 1
  `;
  const args: any[] = [];

  if (filters.topic) {
    query += ' AND t.topic = ?';
    args.push(filters.topic);
  }

  if (filters.category) {
    query += ' AND q.category = ?';
    args.push(filters.category);
  }

  if (filters.type) {
    query += ' AND q.type = ?';
    args.push(filters.type);
  }

  if (filters.difficulty) {
    query += ' AND t.difficulty = ?';
    args.push(filters.difficulty);
  }

  if (filters.year) {
    query += ' AND t.year = ?';
    args.push(filters.year);
  }

  if (filters.region) {
    query += ' AND t.region = ?';
    args.push(filters.region);
  }

  const result = await database.execute({ sql: query, args });

  // Batch-load options for all matched questions (avoids N+1)
  const optionsByQuestion = await loadOptionsByQuestion(
    database,
    (result.rows as any[]).map((q) => q.id as string)
  );

  return (result.rows as any[]).map((q) => ({
    id: q.id,
    type: q.type,
    question: q.question,
    correctAnswer: q.correct_answer,
    points: q.points,
    category: q.category,
    options: optionsByQuestion.has(q.id) ? optionsByQuestion.get(q.id)! : undefined,
  }));
}

// ---------------------------------------------------------------------------
// Quick practice: random questions that already exist in the public library
// ---------------------------------------------------------------------------

/** The choices of a set of questions, in order, in one query per chunk. */
async function loadOptionsByQuestion(database: Client, questionIds: string[]) {
  const optionsByQuestion = new Map<string, string[]>();
  for (const idChunk of chunk(questionIds, 500)) {
    const placeholders = idChunk.map(() => '?').join(',');
    const optionsResult = await database.execute({
      sql: `SELECT question_id, option_text FROM question_options WHERE question_id IN (${placeholders}) ORDER BY option_order`,
      args: idChunk,
    });
    for (const o of optionsResult.rows as any[]) {
      const list = optionsByQuestion.get(o.question_id) || [];
      list.push(o.option_text);
      optionsByQuestion.set(o.question_id, list);
    }
  }
  return optionsByQuestion;
}

/** Every question a student could be served: graded, and answerable as its type asks. */
const SERVABLE_QUESTION_SQL = `TRIM(COALESCE(q.correct_answer, '')) <> ''
  AND NOT (q.type = 'multiple-choice'
           AND NOT EXISTS (SELECT 1 FROM question_options o WHERE o.question_id = q.id))`;

/**
 * Reports take a question out of the pool only once two different students
 * have filed one. Any signed-in visitor can report a public question without
 * taking its test, so a single report must not hide it from everyone.
 */
const HIDDEN_BY_REPORTS_SQL = `(SELECT COUNT(DISTINCT r.user_id) FROM question_reports r
  WHERE r.question_id = q.id AND r.status = 'open' AND r.user_id IS NOT NULL) >= 2`;

/**
 * A random sample of questions from the public tests of a topic. Private
 * tests are never drawn from, and a question two students have reported is
 * left out until its reports are resolved.
 */
export async function getQuickPracticeCandidates(topic: string, limit: number): Promise<Question[]> {
  await initializeQuestionReportTables();
  const database = await getDatabase();
  const result = await database.execute({
    sql: `SELECT q.* FROM questions q
          JOIN tests t ON t.id = q.test_id
          WHERE t.is_public = 1
            AND t.topic = ?
            AND ${SERVABLE_QUESTION_SQL}
            AND NOT ${HIDDEN_BY_REPORTS_SQL}
          ORDER BY RANDOM()
          LIMIT ${Math.max(1, Math.floor(limit))}`,
    args: [topic],
  });
  const rows = result.rows as any[];
  const optionsByQuestion = await loadOptionsByQuestion(database, rows.map((row) => row.id as string));
  return rows.map((row) => mapQuestionRow(row, optionsByQuestion));
}

/**
 * Whether an event has anything to serve; used to show or hide the entry
 * points. Asks exactly what the draw asks, so an entry point that is shown
 * never answers "nothing to serve".
 */
export async function hasQuickPracticeQuestions(topic: string): Promise<boolean> {
  await initializeQuestionReportTables();
  const database = await getDatabase();
  const result = await database.execute({
    sql: `SELECT 1 AS found FROM questions q
          JOIN tests t ON t.id = q.test_id
          WHERE t.is_public = 1 AND t.topic = ? AND ${SERVABLE_QUESTION_SQL}
            AND NOT ${HIDDEN_BY_REPORTS_SQL}
          LIMIT 1`,
    args: [topic],
  });
  return result.rows.length > 0;
}

/** The most recent attempts whose answers are read to tell seen questions from new ones. */
const MAX_ANSWERED_ATTEMPTS = 100;

/** Ids of the questions a user has answered, from their recorded attempts. */
export async function getAnsweredQuestionIds(userId: string): Promise<Set<string>> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: `SELECT answers_json FROM test_results WHERE user_id = ?
          ORDER BY completed_at DESC LIMIT ${MAX_ANSWERED_ATTEMPTS}`,
    args: [userId],
  });
  const ids = new Set<string>();
  for (const row of result.rows as { answers_json?: string | null }[]) {
    for (const answer of parseStoredAnswers(row.answers_json) ?? []) ids.add(answer.questionId);
  }
  return ids;
}

/**
 * Questions by id, each with the topic of the test it belongs to. For sets
 * that were never stored as a test (a quick practice), which are known only
 * from the answers saved with an attempt.
 *
 * Only questions of public tests are returned. A quick practice draws from
 * public tests alone, and the ids arrive in a payload the client wrote: an
 * id from a private test, learned while it was shared, must not be a way to
 * read that test's questions and answer keys back.
 */
export async function getQuestionsWithTopicByIds(
  ids: string[]
): Promise<Map<string, { question: Question; topic?: string }>> {
  const map = new Map<string, { question: Question; topic?: string }>();
  if (ids.length === 0) return map;
  const database = await getDatabase();

  for (const idChunk of chunk(Array.from(new Set(ids)), 500)) {
    const placeholders = idChunk.map(() => '?').join(',');
    const result = await database.execute({
      sql: `SELECT q.*, t.topic AS test_topic FROM questions q
            JOIN tests t ON t.id = q.test_id
            WHERE t.is_public = 1 AND q.id IN (${placeholders})`,
      args: idChunk,
    });
    const rows = result.rows as any[];
    const optionsByQuestion = await loadOptionsByQuestion(database, rows.map((row) => row.id as string));
    for (const row of rows) {
      map.set(row.id as string, {
        question: mapQuestionRow(row, optionsByQuestion),
        topic: row.test_topic ?? undefined,
      });
    }
  }
  return map;
}

export async function getAvailableYears(): Promise<number[]> {
  const database = await getDatabase();
  // Public browse facets only: private imports must not reveal that an
  // exam from a given year/region exists.
  const result = await database.execute('SELECT DISTINCT year FROM tests WHERE is_public = 1 ORDER BY year DESC');
  return result.rows.map((y: any) => y.year);
}

export async function getAvailableTopics(): Promise<string[]> {
  const database = await getDatabase();
  const result = await database.execute('SELECT DISTINCT topic FROM tests WHERE is_public = 1 ORDER BY topic');
  return result.rows.map((t: any) => t.topic);
}

export async function getAvailableRegions(): Promise<string[]> {
  const database = await getDatabase();
  const result = await database.execute('SELECT DISTINCT region FROM tests WHERE is_public = 1 AND region IS NOT NULL ORDER BY region');
  return result.rows.map((r: any) => r.region);
}

// Facets for the Test Archive's "Take online" tab: the distinct seasons,
// events, divisions, and difficulty labels across the public library. Public
// rows only, so private imports never leak through the filter options.
export async function getPublicTestFacets(): Promise<OnlineTestFacets> {
  const database = await getDatabase();
  const [years, topics, divisions, difficulties] = await Promise.all([
    database.execute('SELECT DISTINCT year FROM tests WHERE is_public = 1 AND year IS NOT NULL ORDER BY year DESC'),
    database.execute('SELECT DISTINCT topic FROM tests WHERE is_public = 1 ORDER BY topic'),
    database.execute('SELECT DISTINCT division FROM tests WHERE is_public = 1 AND division IS NOT NULL'),
    database.execute(`
      SELECT DISTINCT difficulty FROM tests
      WHERE is_public = 1 AND difficulty IS NOT NULL
      ORDER BY CASE difficulty
        WHEN 'Invitational' THEN 1 WHEN 'Easy' THEN 1
        WHEN 'Regional' THEN 2 WHEN 'Medium' THEN 2
        WHEN 'State' THEN 3
        WHEN 'Hard' THEN 4 WHEN 'National' THEN 4
        ELSE 5 END
    `),
  ]);

  // 'BC' rows belong to both divisions
  const divisionSet = new Set<ArchiveDivision>();
  for (const row of divisions.rows) {
    const division = normalizeDivision((row as { division?: string | null }).division);
    if (division === 'B' || division === 'BC') divisionSet.add('B');
    if (division === 'C' || division === 'BC') divisionSet.add('C');
  }

  return {
    years: years.rows.map((r: any) => r.year),
    topics: topics.rows.map((r: any) => r.topic),
    divisions: Array.from(divisionSet).sort(),
    difficulties: difficulties.rows.map((r: any) => r.difficulty),
  };
}

export async function deleteTest(testId: string) {
  const database = await getDatabase();
  // Attempt history is kept: other users' (and the owner's) results for this
  // test stay in test_results and show up as "Unknown Test" in history.
  await database.batch([
    { sql: 'DELETE FROM question_options WHERE question_id IN (SELECT id FROM questions WHERE test_id = ?)', args: [testId] },
    { sql: 'DELETE FROM questions WHERE test_id = ?', args: [testId] },
    { sql: 'DELETE FROM tests WHERE id = ?', args: [testId] },
  ], 'write');
}

// Subscription status types
export type SubscriptionStatus = 'free' | 'active' | 'canceled' | 'past_due';

// User operations
export interface User {
  id: string;
  email: string;
  name?: string;
  image?: string;
  provider?: string;
  providerAccountId?: string;
  stripeCustomerId?: string;
  subscriptionStatus?: SubscriptionStatus;
  subscriptionId?: string;
  subscriptionCurrentPeriodEnd?: string;
  subscriptionCancelAtPeriodEnd?: boolean;
}

export async function createUser(user: User) {
  const database = await getDatabase();
  await database.execute({
    sql: `INSERT INTO users
      (id, email, name, image, provider, provider_account_id)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name,
        image = excluded.image, provider = excluded.provider,
        provider_account_id = excluded.provider_account_id, updated_at = CURRENT_TIMESTAMP`,
    args: [
      user.id,
      user.email,
      user.name || null,
      user.image || null,
      user.provider || null,
      user.providerAccountId || null
    ]
  });
  return user;
}

function mapUserRow(user: any): User {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image,
    provider: user.provider,
    providerAccountId: user.provider_account_id,
    stripeCustomerId: user.stripe_customer_id,
    subscriptionStatus: user.subscription_status || 'free',
    subscriptionId: user.subscription_id,
    subscriptionCurrentPeriodEnd: user.subscription_current_period_end,
    subscriptionCancelAtPeriodEnd: !!user.subscription_cancel_at_period_end,
  };
}

export async function getUserByEmail(email: string): Promise<User | null> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: 'SELECT * FROM users WHERE email = ?',
    args: [email]
  });

  if (result.rows.length === 0) return null;
  return mapUserRow(result.rows[0]);
}

export async function getUserById(id: string): Promise<User | null> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: 'SELECT * FROM users WHERE id = ?',
    args: [id]
  });

  if (result.rows.length === 0) return null;
  return mapUserRow(result.rows[0]);
}

export async function updateUser(userId: string, updates: Partial<User>) {
  const database = await getDatabase();
  const fields: string[] = [];
  const values: any[] = [];

  if (updates.name !== undefined) {
    fields.push('name = ?');
    values.push(updates.name);
  }
  if (updates.image !== undefined) {
    fields.push('image = ?');
    values.push(updates.image);
  }
  // A provider can report a new address; users.email is UNIQUE, so a clash
  // with another row surfaces as a constraint error the caller decides on.
  if (updates.email !== undefined) {
    fields.push('email = ?');
    values.push(updates.email);
  }

  if (fields.length === 0) return;

  fields.push('updated_at = CURRENT_TIMESTAMP');
  values.push(userId);

  const query = `UPDATE users SET ${fields.join(', ')} WHERE id = ?`;
  await database.execute({ sql: query, args: values });
}

// Subscription operations
export interface SubscriptionData {
  stripeCustomerId?: string | null;
  subscriptionStatus?: SubscriptionStatus;
  subscriptionId?: string | null;
  subscriptionCurrentPeriodEnd?: string | null;
  subscriptionCancelAtPeriodEnd?: boolean | null;
}

export interface SubscriptionUpdateGuard {
  /** The subscription this event is about. */
  subscriptionId: string;
  /**
   * Also write when the user has no stored subscription (adopting a plan).
   * When false the stored id must already match — used when clearing a plan
   * so a Season Pass that arrived in the meantime is never wiped.
   */
  allowUnset?: boolean;
}

/**
 * Update subscription columns. With a guard the write only happens while the
 * stored subscription still is the one the event was checked against, so two
 * concurrent events for different plans cannot both "adopt" the user.
 * Returns whether a row was changed.
 */
export async function updateUserSubscription(
  userId: string,
  data: SubscriptionData,
  guard?: SubscriptionUpdateGuard
): Promise<boolean> {
  const database = await getDatabase();
  const fields: string[] = [];
  const values: any[] = [];

  // Note: `null` explicitly clears a column; `undefined` leaves it unchanged.
  if (data.stripeCustomerId !== undefined) {
    fields.push('stripe_customer_id = ?');
    values.push(data.stripeCustomerId);
  }
  if (data.subscriptionStatus !== undefined) {
    fields.push('subscription_status = ?');
    values.push(data.subscriptionStatus);
  }
  if (data.subscriptionId !== undefined) {
    fields.push('subscription_id = ?');
    values.push(data.subscriptionId);
  }
  if (data.subscriptionCurrentPeriodEnd !== undefined) {
    fields.push('subscription_current_period_end = ?');
    values.push(data.subscriptionCurrentPeriodEnd);
  }
  if (data.subscriptionCancelAtPeriodEnd !== undefined) {
    fields.push('subscription_cancel_at_period_end = ?');
    values.push(data.subscriptionCancelAtPeriodEnd === null ? null : data.subscriptionCancelAtPeriodEnd ? 1 : 0);
  }

  if (fields.length === 0) return false;

  fields.push('updated_at = CURRENT_TIMESTAMP');
  values.push(userId);

  let query = `UPDATE users SET ${fields.join(', ')} WHERE id = ?`;
  if (guard) {
    query += guard.allowUnset === false
      ? ' AND subscription_id = ?'
      : ' AND (subscription_id IS NULL OR subscription_id = ?)';
    values.push(guard.subscriptionId);
  }

  const result = await database.execute({ sql: query, args: values });
  return (result.rowsAffected ?? 0) > 0;
}

export async function getUserByStripeCustomerId(customerId: string): Promise<User | null> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: 'SELECT * FROM users WHERE stripe_customer_id = ?',
    args: [customerId]
  });

  if (result.rows.length === 0) return null;
  return mapUserRow(result.rows[0]);
}

export async function getSubscriptionStatus(userId: string): Promise<SubscriptionStatus> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: 'SELECT subscription_status, subscription_id, subscription_current_period_end FROM users WHERE id = ?',
    args: [userId]
  });

  if (result.rows.length === 0) return 'free';
  const row = result.rows[0] as any;
  const status = (row.subscription_status as SubscriptionStatus) || 'free';

  // Season Pass expiry (isProSubscription holds the rule: active with no
  // Stripe subscription object, whose season has ended). Persist the
  // downgrade so session tokens and other readers stay accurate.
  if (
    status === 'active' &&
    !isProSubscription({
      subscriptionStatus: status,
      subscriptionId: row.subscription_id,
      subscriptionCurrentPeriodEnd: row.subscription_current_period_end,
    })
  ) {
    try {
      await updateUserSubscription(userId, {
        subscriptionStatus: 'free',
        subscriptionCurrentPeriodEnd: null,
      });
    } catch (error) {
      console.error('Failed to persist expired Season Pass downgrade:', error);
    }
    return 'free';
  }

  return status;
}

export async function getUserMonthlyAIGenerations(userId: string): Promise<number> {
  const database = await getDatabase();
  await initializeAnalyticsTables();

  // Count successful AI generations for this user in the current calendar month.
  // Covers both free-tier features: the topic-based AI Test Generator and the
  // Exam-Inspired Generator (generate-from-pdf). Keep in sync with the pricing FAQ.
  const result = await database.execute({
    sql: `SELECT COUNT(*) as count FROM api_usage
          WHERE user_id = ?
          AND endpoint IN ('generate-ai-test', 'generate-from-pdf')
          AND success = 1
          AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')`,
    args: [userId]
  });

  return (result.rows[0] as any)?.count || 0;
}

/** Archive tests this user has added this calendar month (see /api/drive-archive/take). */
export async function getUserMonthlyArchiveTests(userId: string): Promise<number> {
  const database = await getDatabase();
  await initializeAnalyticsTables();
  const { rows } = await database.execute({
    sql: `SELECT COUNT(*) AS count FROM api_usage
          WHERE user_id = ? AND endpoint = 'archive-take-online' AND success = 1
          AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')`,
    args: [userId],
  });
  return Number(rows[0]?.count ?? 0);
}

// Test results operations
export interface TestResultData {
  id: string;
  testId: string;
  userId?: string;
  score: number;
  totalPoints: number;
  percentage: number;
  correctAnswers: number;
  totalQuestions: number;
  timeSpent: number;
  completedAt?: string;
  /** The test's name as it was when the attempt was saved. */
  testTitle?: string | null;
  /** The user's per-question answers, when the client sent them. */
  answers?: UserAnswer[];
}

const MAX_STORED_ANSWERS = 500;
const MAX_STORED_ANSWER_LENGTH = 5000;

/** Keep only well-formed answers so a tampered payload cannot bloat a row. */
export function sanitizeAnswers(value: unknown): UserAnswer[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const answers: UserAnswer[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const { questionId, answer } = item as Record<string, unknown>;
    if (typeof questionId !== 'string' || typeof answer !== 'string') continue;
    answers.push({ questionId, answer: answer.slice(0, MAX_STORED_ANSWER_LENGTH) });
    if (answers.length >= MAX_STORED_ANSWERS) break;
  }
  return answers.length > 0 ? answers : undefined;
}

export async function saveTestResult(result: TestResultData) {
  const database = await getDatabase();
  const answers = sanitizeAnswers(result.answers);
  await database.execute({
    sql: `INSERT INTO test_results
      (id, test_id, user_id, score, total_points, percentage, correct_answers, total_questions, time_spent, test_title, answers_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      result.id,
      result.testId,
      result.userId || null,
      result.score,
      result.totalPoints,
      result.percentage,
      result.correctAnswers,
      result.totalQuestions,
      result.timeSpent,
      result.testTitle ?? null,
      answers ? JSON.stringify(answers) : null
    ]
  });
  return result;
}

/** Read stored answers back; anything malformed reads as "not recorded". */
function parseStoredAnswers(json: unknown): UserAnswer[] | undefined {
  if (typeof json !== 'string' || json.length === 0) return undefined;
  try {
    return sanitizeAnswers(JSON.parse(json));
  } catch {
    return undefined;
  }
}

export async function getUserStats(userId: string): Promise<{
  testsCompleted: number;
  averageScore: number;
  testsCreated: number;
  streak: StreakStats;
}> {
  const database = await getDatabase();

  const [resultsStats, testsCreated, attemptDays] = await Promise.all([
    database.execute({
      sql: `SELECT COUNT(*) as count, AVG(percentage) as avg_score
        FROM test_results WHERE user_id = ?`,
      args: [userId]
    }),
    database.execute({
      sql: `SELECT COUNT(*) as count FROM tests WHERE user_id = ?`,
      args: [userId]
    }),
    database.execute({
      // One row per practised day is all the streak needs
      sql: `SELECT DISTINCT date(completed_at) AS day FROM test_results WHERE user_id = ?`,
      args: [userId]
    }),
  ]);

  const stats = resultsStats.rows[0] as any;
  const created = testsCreated.rows[0] as any;

  return {
    testsCompleted: stats?.count || 0,
    averageScore: Math.round(stats?.avg_score || 0),
    testsCreated: created?.count || 0,
    streak: computeStreaks((attemptDays.rows as any[]).map((row) => row.day)),
  };
}

export async function getUserTestResults(userId: string): Promise<TestResultData[]> {
  const database = await getDatabase();
  const result = await database.execute({
    sql: `SELECT * FROM test_results WHERE user_id = ? ORDER BY completed_at DESC`,
    args: [userId]
  });

  return result.rows.map((r: any) => ({
    id: r.id,
    testId: r.test_id,
    userId: r.user_id,
    score: r.score,
    totalPoints: r.total_points,
    percentage: r.percentage,
    correctAnswers: r.correct_answers,
    totalQuestions: r.total_questions,
    timeSpent: r.time_spent,
    completedAt: r.completed_at,
    testTitle: r.test_title ?? null,
    answers: parseStoredAnswers(r.answers_json),
  }));
}

// Generation cache table - caches generated test templates to avoid repeated LLM calls
async function initializeGenerationCacheTable() {
  const database = getClient();

  await database.execute(`
    CREATE TABLE IF NOT EXISTS generation_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cache_key TEXT UNIQUE NOT NULL,
      source_id TEXT NOT NULL,
      source_url TEXT,
      question_count INTEGER NOT NULL,
      generated_questions TEXT NOT NULL,
      meta_info TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_used_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      use_count INTEGER DEFAULT 1
    )
  `);

  await database.execute(`CREATE INDEX IF NOT EXISTS idx_generation_cache_key ON generation_cache(cache_key)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_generation_cache_source ON generation_cache(source_id)`);
}

// Generation cache operations
export interface CachedGeneration {
  id: number;
  cacheKey: string;
  sourceId: string;
  sourceUrl?: string;
  questionCount: number;
  generatedQuestions: string; // JSON string of questions
  metaInfo?: string; // JSON string of meta info
  createdAt: string;
  lastUsedAt: string;
  useCount: number;
}

// Cache version - increment this when making quality improvements to prompts/validation
// This ensures old cached generations are ignored after improvements
export const GENERATION_CACHE_VERSION = 8; // v8: Fix correctAnswer not updated after option prefix repair

// Generate a cache key based on source and parameters
export function generateCacheKey(sourceId: string, questionCount: number): string {
  // Using a simple key format: version + sourceId + questionCount + bucket
  // Bucket allows multiple cached versions for same config
  const bucket = Math.floor(Math.random() * 5); // 5 different cached versions
  return `gen_v${GENERATION_CACHE_VERSION}_${sourceId}_${questionCount}_b${bucket}`;
}

// Get a cached generation if available
export async function getCachedGeneration(sourceId: string, questionCount: number): Promise<CachedGeneration | null> {
  const database = await getDatabase();
  await initializeGenerationCacheTable();

  // Try to find a cached version with matching source, question count, AND current version
  // The cache_key starts with "gen_v{VERSION}_" so we filter by prefix to ignore old versions
  // NOTE: ordering by last_used_at ASC intentionally rotates across the 5
  // cached buckets (least-recently-used first) so users see variety
  const versionPrefix = `gen_v${GENERATION_CACHE_VERSION}_${sourceId}_${questionCount}_%`;
  const result = await database.execute({
    sql: `SELECT * FROM generation_cache
          WHERE source_id = ? AND question_count = ? AND cache_key LIKE ?
          ORDER BY last_used_at ASC
          LIMIT 1`,
    args: [sourceId, questionCount, versionPrefix]
  });

  if (result.rows.length === 0) return null;

  const row = result.rows[0] as any;

  // Update last_used_at and use_count
  await database.execute({
    sql: `UPDATE generation_cache
          SET last_used_at = CURRENT_TIMESTAMP, use_count = use_count + 1
          WHERE id = ?`,
    args: [row.id]
  });

  return {
    id: row.id,
    cacheKey: row.cache_key,
    sourceId: row.source_id,
    sourceUrl: row.source_url,
    questionCount: row.question_count,
    generatedQuestions: row.generated_questions,
    metaInfo: row.meta_info,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    useCount: row.use_count,
  };
}

// Save a generation to cache
export async function saveCachedGeneration(
  sourceId: string,
  sourceUrl: string | undefined,
  questionCount: number,
  generatedQuestions: any[],
  metaInfo?: any
): Promise<void> {
  const database = await getDatabase();
  await initializeGenerationCacheTable();

  const cacheKey = generateCacheKey(sourceId, questionCount);

  try {
    await database.execute({
      sql: `INSERT INTO generation_cache
            (cache_key, source_id, source_url, question_count, generated_questions, meta_info)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [
        cacheKey,
        sourceId,
        sourceUrl || null,
        questionCount,
        JSON.stringify(generatedQuestions),
        metaInfo ? JSON.stringify(metaInfo) : null
      ]
    });
  } catch (e: any) {
    // Ignore unique constraint violations (key already exists)
    if (!e.message?.includes('UNIQUE constraint')) {
      throw e;
    }
  }

  // Opportunistically prune old cache entries so the table doesn't grow
  // unbounded (runs ~5% of the time, keeping the 10 most recent per source)
  if (Math.random() < 0.05) {
    try {
      await cleanupGenerationCache(10);
    } catch {
      // Pruning is best-effort
    }
  }
}

// Clear old cache entries (keep only recent ones per source)
export async function cleanupGenerationCache(maxPerSource: number = 10): Promise<number> {
  const database = await getDatabase();
  await initializeGenerationCacheTable();

  // Delete entries beyond maxPerSource for each source, keeping most recently used
  const result = await database.execute({
    sql: `DELETE FROM generation_cache
          WHERE id NOT IN (
            SELECT id FROM (
              SELECT id, ROW_NUMBER() OVER (PARTITION BY source_id ORDER BY last_used_at DESC) as rn
              FROM generation_cache
            ) WHERE rn <= ?
          )`,
    args: [maxPerSource]
  });

  return result.rowsAffected;
}

// PDF Parse Cache - caches LLM-parsed questions from PDF URLs
async function initializePdfParseCacheTable() {
  const database = getClient();

  await database.execute(`
    CREATE TABLE IF NOT EXISTS pdf_parse_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url_hash TEXT UNIQUE NOT NULL,
      source_url TEXT NOT NULL,
      parsed_questions TEXT NOT NULL,
      metadata TEXT,
      page_count INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_used_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      use_count INTEGER DEFAULT 1
    )
  `);

  await database.execute(`CREATE INDEX IF NOT EXISTS idx_pdf_parse_cache_hash ON pdf_parse_cache(url_hash)`);
}

// Hash function for URL cache keys (SHA-256; collision-resistant unlike the
// old 32-bit hash which could silently return the wrong cached PDF)
function hashUrl(url: string): string {
  return crypto.createHash('sha256').update(url).digest('hex');
}

// Get cached PDF parse result
export async function getCachedPdfParse(url: string): Promise<{
  questions: any[];
  metadata: any;
  pageCount: number;
} | null> {
  const database = await getDatabase();
  await initializePdfParseCacheTable();

  const urlHash = hashUrl(url);
  const result = await database.execute({
    sql: `SELECT * FROM pdf_parse_cache WHERE url_hash = ?`,
    args: [urlHash]
  });

  if (result.rows.length === 0) return null;

  const row = result.rows[0] as any;

  // Update usage stats
  await database.execute({
    sql: `UPDATE pdf_parse_cache SET last_used_at = CURRENT_TIMESTAMP, use_count = use_count + 1 WHERE id = ?`,
    args: [row.id]
  });

  return {
    questions: JSON.parse(row.parsed_questions),
    metadata: row.metadata ? JSON.parse(row.metadata) : null,
    pageCount: row.page_count || 0,
  };
}

// Save parsed PDF to cache
export async function savePdfParseCache(
  url: string,
  questions: any[],
  metadata?: any,
  pageCount?: number
): Promise<void> {
  const database = await getDatabase();
  await initializePdfParseCacheTable();

  const urlHash = hashUrl(url);

  try {
    await database.execute({
      sql: `INSERT OR REPLACE INTO pdf_parse_cache
            (url_hash, source_url, parsed_questions, metadata, page_count)
            VALUES (?, ?, ?, ?, ?)`,
      args: [
        urlHash,
        url,
        JSON.stringify(questions),
        metadata ? JSON.stringify(metadata) : null,
        pageCount || 0
      ]
    });
  } catch (e: any) {
    console.error('Failed to save PDF parse cache:', e);
  }
}

// Analytics tables initialization
async function initializeAnalyticsTables() {
  const database = getClient();

  // API usage tracking table (for LLM token usage)
  await database.execute(`
    CREATE TABLE IF NOT EXISTS api_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      endpoint TEXT NOT NULL,
      model TEXT,
      prompt_tokens INTEGER DEFAULT 0,
      completion_tokens INTEGER DEFAULT 0,
      total_tokens INTEGER DEFAULT 0,
      cost_usd REAL DEFAULT 0,
      topic TEXT,
      difficulty TEXT,
      question_count INTEGER,
      success BOOLEAN DEFAULT 1,
      error_message TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  // Create indexes for analytics queries
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_api_usage_created_at ON api_usage(created_at)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_api_usage_user_id ON api_usage(user_id)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_api_usage_endpoint ON api_usage(endpoint)`);
}

// API Usage tracking
export interface ApiUsageData {
  userId?: string;
  endpoint: string;
  model?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  topic?: string;
  difficulty?: string;
  questionCount?: number;
  success?: boolean;
  errorMessage?: string;
}

export async function logApiUsage(usage: ApiUsageData) {
  const database = await getDatabase();
  await initializeAnalyticsTables();

  await database.execute({
    sql: `INSERT INTO api_usage
      (user_id, endpoint, model, prompt_tokens, completion_tokens, total_tokens, cost_usd, topic, difficulty, question_count, success, error_message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      usage.userId || null,
      usage.endpoint,
      usage.model || null,
      usage.promptTokens || 0,
      usage.completionTokens || 0,
      usage.totalTokens || 0,
      usage.costUsd || 0,
      usage.topic || null,
      usage.difficulty || null,
      usage.questionCount || null,
      usage.success !== false ? 1 : 0,
      usage.errorMessage || null
    ]
  });
}

// Admin analytics functions
export async function getAdminStats(): Promise<{
  totalUsers: number;
  /** Accounts with Pro right now, by the rule sign-in uses (lib/subscription-status.ts). */
  proUsers: number;
  usersToday: number;
  usersThisWeek: number;
  usersThisMonth: number;
  totalTests: number;
  testsGenerated: number;
  testsCompleted: number;
  totalTokensUsed: number;
  totalCost: number;
  apiCallsToday: number;
}> {
  const database = await getDatabase();
  await initializeAnalyticsTables();

  // User counts
  const totalUsers = await database.execute('SELECT COUNT(*) as count FROM users');
  // Counted in code rather than in SQL so that this is the same rule sign-in
  // applies, not a copy of it that can drift.
  const subscriptions = await database.execute(
    'SELECT subscription_status, subscription_id, subscription_current_period_end FROM users'
  );
  const proUsers = subscriptions.rows.filter((row: any) =>
    isProSubscription({
      subscriptionStatus: row.subscription_status,
      subscriptionId: row.subscription_id,
      subscriptionCurrentPeriodEnd: row.subscription_current_period_end,
    })
  ).length;
  const usersToday = await database.execute(
    "SELECT COUNT(*) as count FROM users WHERE created_at >= datetime('now', '-1 day')"
  );
  const usersThisWeek = await database.execute(
    "SELECT COUNT(*) as count FROM users WHERE created_at >= datetime('now', '-7 days')"
  );
  const usersThisMonth = await database.execute(
    "SELECT COUNT(*) as count FROM users WHERE created_at >= datetime('now', '-30 days')"
  );

  // Test counts
  const totalTests = await database.execute('SELECT COUNT(*) as count FROM tests');
  const testsCompleted = await database.execute('SELECT COUNT(*) as count FROM test_results');

  // API usage stats
  const tokenStats = await database.execute(
    'SELECT SUM(total_tokens) as tokens, SUM(cost_usd) as cost FROM api_usage'
  );
  const testsGenerated = await database.execute(
    "SELECT COUNT(*) as count FROM api_usage WHERE endpoint IN ('generate-ai-test', 'generate-from-pdf') AND success = 1"
  );
  const apiCallsToday = await database.execute(
    "SELECT COUNT(*) as count FROM api_usage WHERE created_at >= datetime('now', '-1 day')"
  );

  return {
    totalUsers: (totalUsers.rows[0] as any)?.count || 0,
    proUsers,
    usersToday: (usersToday.rows[0] as any)?.count || 0,
    usersThisWeek: (usersThisWeek.rows[0] as any)?.count || 0,
    usersThisMonth: (usersThisMonth.rows[0] as any)?.count || 0,
    totalTests: (totalTests.rows[0] as any)?.count || 0,
    testsGenerated: (testsGenerated.rows[0] as any)?.count || 0,
    testsCompleted: (testsCompleted.rows[0] as any)?.count || 0,
    totalTokensUsed: (tokenStats.rows[0] as any)?.tokens || 0,
    totalCost: (tokenStats.rows[0] as any)?.cost || 0,
    apiCallsToday: (apiCallsToday.rows[0] as any)?.count || 0,
  };
}

export async function getApiUsageByDay(days: number = 30): Promise<{
  date: string;
  calls: number;
  tokens: number;
  cost: number;
}[]> {
  const database = await getDatabase();
  await initializeAnalyticsTables();

  const result = await database.execute({
    sql: `
      SELECT
        DATE(created_at) as date,
        COUNT(*) as calls,
        SUM(total_tokens) as tokens,
        SUM(cost_usd) as cost
      FROM api_usage
      WHERE created_at >= datetime('now', '-' || ? || ' days')
      GROUP BY DATE(created_at)
      ORDER BY date DESC
    `,
    args: [days]
  });

  return result.rows.map((r: any) => ({
    date: r.date,
    calls: r.calls || 0,
    tokens: r.tokens || 0,
    cost: r.cost || 0,
  }));
}

export async function getTopicUsageStats(): Promise<{
  topic: string;
  count: number;
  tokens: number;
}[]> {
  const database = await getDatabase();
  await initializeAnalyticsTables();

  const result = await database.execute(`
    SELECT
      topic,
      COUNT(*) as count,
      SUM(total_tokens) as tokens
    FROM api_usage
    WHERE topic IS NOT NULL AND success = 1
    GROUP BY topic
    ORDER BY count DESC
  `);

  return result.rows.map((r: any) => ({
    topic: r.topic,
    count: r.count || 0,
    tokens: r.tokens || 0,
  }));
}

export async function getRecentUsers(limit: number = 20): Promise<{
  id: string;
  email: string;
  name: string | null;
  createdAt: string;
}[]> {
  const database = await getDatabase();

  const result = await database.execute({
    sql: 'SELECT id, email, name, created_at FROM users ORDER BY created_at DESC LIMIT ?',
    args: [limit]
  });

  return result.rows.map((r: any) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    createdAt: r.created_at,
  }));
}

export async function getRecentApiCalls(limit: number = 50): Promise<{
  id: number;
  endpoint: string;
  model: string | null;
  totalTokens: number;
  costUsd: number;
  topic: string | null;
  difficulty: string | null;
  success: boolean;
  createdAt: string;
}[]> {
  const database = await getDatabase();
  await initializeAnalyticsTables();

  const result = await database.execute({
    sql: 'SELECT * FROM api_usage ORDER BY created_at DESC LIMIT ?',
    args: [limit]
  });

  return result.rows.map((r: any) => ({
    id: r.id,
    endpoint: r.endpoint,
    model: r.model,
    totalTokens: r.total_tokens || 0,
    costUsd: r.cost_usd || 0,
    topic: r.topic,
    difficulty: r.difficulty,
    success: r.success === 1,
    createdAt: r.created_at,
  }));
}

export interface AdminUserWithActivity {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  provider: string | null;
  createdAt: string;
  subscriptionStatus: string;
  /** Null for a Season Pass; set for a monthly subscription. */
  subscriptionId: string | null;
  subscriptionCurrentPeriodEnd: string | null;
  testsCompleted: number;
  avgScore: number;
  testsCreated: number;
  aiGenerations: number;
  apiCalls: number;
  lastActive: string | null;
}

// All users with registration, subscription status, and activity aggregates
// for the admin dashboard.
export async function getAllUsersWithActivity(): Promise<AdminUserWithActivity[]> {
  const database = await getDatabase();
  await initializeAnalyticsTables();

  const result = await database.execute(`
    SELECT
      u.id,
      u.email,
      u.name,
      u.image,
      u.provider,
      u.created_at,
      u.subscription_status,
      u.subscription_id,
      u.subscription_current_period_end,
      (SELECT COUNT(*) FROM test_results tr WHERE tr.user_id = u.id) AS tests_completed,
      (SELECT AVG(tr.percentage) FROM test_results tr WHERE tr.user_id = u.id) AS avg_score,
      (SELECT COUNT(*) FROM tests t WHERE t.user_id = u.id) AS tests_created,
      (SELECT COUNT(*) FROM api_usage au
        WHERE au.user_id = u.id
          AND au.success = 1
          AND au.endpoint IN ('generate-ai-test', 'generate-from-pdf')) AS ai_generations,
      (SELECT COUNT(*) FROM api_usage au WHERE au.user_id = u.id) AS api_calls,
      MAX(
        COALESCE((SELECT MAX(tr.completed_at) FROM test_results tr WHERE tr.user_id = u.id), ''),
        COALESCE((SELECT MAX(au.created_at) FROM api_usage au WHERE au.user_id = u.id), ''),
        COALESCE(u.updated_at, '')
      ) AS last_active
    FROM users u
    ORDER BY u.created_at DESC
  `);

  return result.rows.map((r: any) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    image: r.image,
    provider: r.provider,
    createdAt: r.created_at,
    subscriptionStatus: r.subscription_status || 'free',
    subscriptionId: r.subscription_id ?? null,
    subscriptionCurrentPeriodEnd: r.subscription_current_period_end,
    testsCompleted: r.tests_completed || 0,
    avgScore: Math.round(r.avg_score || 0),
    testsCreated: r.tests_created || 0,
    aiGenerations: r.ai_generations || 0,
    apiCalls: r.api_calls || 0,
    lastActive: r.last_active,
  }));
}

// ============================================
// Reference Questions Database (Historical Tests)
// ============================================

// Initialize reference questions table.
// The DDL (CREATE TABLE/INDEX + ALTER) is idempotent but it used to re-run on
// every request that touched reference_questions, adding avoidable DB
// round-trips to the generation hot path. Memoize per process instead.
let referenceQuestionsTableInit: Promise<void> | null = null;

function initializeReferenceQuestionsTable(): Promise<void> {
  if (!referenceQuestionsTableInit) {
    const init = doInitializeReferenceQuestionsTable();
    // Reset on failure so the next call retries instead of caching the error.
    init.catch(() => {
      referenceQuestionsTableInit = null;
    });
    referenceQuestionsTableInit = init;
  }
  return referenceQuestionsTableInit;
}

async function doInitializeReferenceQuestionsTable() {
  const database = getClient();

  // Table to store curated reference questions from historical tests
  await database.execute(`
    CREATE TABLE IF NOT EXISTS reference_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      topic TEXT NOT NULL,
      subtopic TEXT,
      division TEXT CHECK(division IN ('B', 'C')) DEFAULT 'C',
      difficulty TEXT CHECK(difficulty IN ('Invitational', 'Regional', 'State', 'National')),
      question_type TEXT CHECK(question_type IN ('multiple-choice', 'short-answer', 'calculation', 'diagram')),
      question_text TEXT NOT NULL,
      correct_answer TEXT NOT NULL,
      options TEXT,
      explanation TEXT,
      source_year INTEGER,
      source_tournament TEXT,
      source_url TEXT,
      tags TEXT,
      quality_score INTEGER DEFAULT 5,
      use_count INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(topic, question_text)
    )
  `);

  // Add division column if it doesn't exist (migration for existing tables)
  try {
    await database.execute(`ALTER TABLE reference_questions ADD COLUMN division TEXT CHECK(division IN ('B', 'C')) DEFAULT 'C'`);
  } catch (e) {
    // Column already exists, ignore
  }

  // Create indexes for fast lookup
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_ref_questions_topic ON reference_questions(topic)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_ref_questions_difficulty ON reference_questions(difficulty)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_ref_questions_type ON reference_questions(question_type)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_ref_questions_quality ON reference_questions(quality_score DESC)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_ref_questions_division ON reference_questions(division)`);
}

// Initialize scraped tests table (metadata for tests found but not yet parsed)
// Upgraded once per process: the import bookkeeping columns are added to an
// existing table here rather than on every call, since every archive query
// runs this function.
let scrapedImportColumnsReady = false;

async function initializeScrapedTestsTable() {
  const database = getClient();

  await database.execute(`
    CREATE TABLE IF NOT EXISTS scraped_tests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      topic TEXT NOT NULL,
      year INTEGER,
      tournament TEXT,
      division TEXT,
      test_type TEXT CHECK(test_type IN ('test', 'key', 'answer_sheet', 'unknown')),
      url TEXT NOT NULL UNIQUE,
      title TEXT,
      parsed BOOLEAN DEFAULT 0,
      parsed_at DATETIME,
      question_count INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      imported_test_id TEXT,
      import_error TEXT
    )
  `);

  await database.execute(`CREATE INDEX IF NOT EXISTS idx_scraped_tests_topic ON scraped_tests(topic)`);
  await database.execute(`CREATE INDEX IF NOT EXISTS idx_scraped_tests_parsed ON scraped_tests(parsed)`);

  if (!scrapedImportColumnsReady) {
    for (const column of ['imported_test_id TEXT', 'import_error TEXT']) {
      try {
        await database.execute(`ALTER TABLE scraped_tests ADD COLUMN ${column}`);
      } catch (e) {
        // Column already exists, ignore
      }
    }
    scrapedImportColumnsReady = true;
  }
}

// Scraped Test interface
export interface ScrapedTest {
  id?: number;
  topic: string;
  year?: number;
  tournament?: string;
  division?: string;
  testType: 'test' | 'key' | 'answer_sheet' | 'unknown';
  url: string;
  title?: string;
  parsed?: boolean;
  parsedAt?: string;
  questionCount?: number;
}

// Save a scraped test entry
export async function saveScrapedTest(test: ScrapedTest): Promise<number> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();

  const normalizedTopic = normalizeTopic(test.topic);

  const result = await database.execute({
    sql: `INSERT OR IGNORE INTO scraped_tests
      (topic, year, tournament, division, test_type, url, title)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      normalizedTopic,
      test.year || null,
      test.tournament || null,
      test.division || null,
      test.testType,
      test.url,
      test.title || null,
    ]
  });

  return Number(result.lastInsertRowid);
}

// Save multiple scraped tests in batch
export async function saveScrapedTestsBatch(tests: ScrapedTest[]): Promise<{ inserted: number; skipped: number }> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();

  // Dedupe within the batch itself; ON CONFLICT(url) upserts existing rows so
  // a re-scrape also CORRECTS stale metadata — historically, mis-filed topics
  // (e.g. Thermodynamics tests stored under Chemistry Lab) were kept forever
  // by INSERT OR IGNORE, since the duplicate URL made the fresh, correctly
  // labeled parse a no-op. Season, tournament, and division are only ever
  // filled in, never cleared: the link text rarely names them, so a parse
  // that could not infer one must not erase a value an earlier pass recorded.
  // Parsed state (parsed/parsed_at/question_count) is intentionally preserved.
  const seenUrls = new Set<string>();
  const statements: InStatement[] = [];
  for (const test of tests) {
    if (seenUrls.has(test.url)) continue;
    seenUrls.add(test.url);
    statements.push({
      sql: `INSERT INTO scraped_tests
        (topic, year, tournament, division, test_type, url, title)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(url) DO UPDATE SET
          topic = excluded.topic,
          year = COALESCE(excluded.year, scraped_tests.year),
          tournament = COALESCE(excluded.tournament, scraped_tests.tournament),
          division = COALESCE(excluded.division, scraped_tests.division),
          test_type = excluded.test_type,
          title = excluded.title`,
      args: [
        normalizeTopic(test.topic),
        test.year || null,
        test.tournament || null,
        test.division || null,
        test.testType,
        test.url,
        test.title || null,
      ],
    });
  }

  // Execute in chunked batches: one remote round-trip per chunk instead of
  // one per row (the original row-by-row loop took minutes over a remote
  // libSQL/Turso connection and blew past serverless request timeouts).
  const CHUNK_SIZE = 200;
  let inserted = 0;
  for (let i = 0; i < statements.length; i += CHUNK_SIZE) {
    const chunk = statements.slice(i, i + CHUNK_SIZE);
    try {
      const results = await database.batch(chunk);
      for (const result of results) {
        if (Number(result.rowsAffected) > 0) inserted++;
      }
    } catch (e) {
      console.error(`Scraped-test batch chunk ${Math.floor(i / CHUNK_SIZE)} failed:`, e);
    }
  }

  return { inserted, skipped: tests.length - inserted };
}

// Get scraped tests that haven't been parsed yet
export async function getUnparsedScrapedTests(limit: number = 10): Promise<ScrapedTest[]> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();

  const result = await database.execute({
    sql: `SELECT * FROM scraped_tests WHERE parsed = 0 ORDER BY created_at DESC LIMIT ?`,
    args: [limit]
  });

  return result.rows.map((r: any) => rowToScrapedTest(r));
}

// Get scraped test stats
export async function getScrapedTestStats(): Promise<{
  total: number;
  parsed: number;
  unparsed: number;
  byTopic: { topic: string; count: number }[];
}> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();

  const total = await database.execute('SELECT COUNT(*) as count FROM scraped_tests');
  const parsed = await database.execute('SELECT COUNT(*) as count FROM scraped_tests WHERE parsed = 1');
  const byTopic = await database.execute(
    'SELECT topic, COUNT(*) as count FROM scraped_tests GROUP BY topic ORDER BY count DESC'
  );

  const totalCount = (total.rows[0] as any)?.count || 0;
  const parsedCount = (parsed.rows[0] as any)?.count || 0;

  return {
    total: totalCount,
    parsed: parsedCount,
    unparsed: totalCount - parsedCount,
    byTopic: byTopic.rows.map((r: any) => ({ topic: r.topic, count: r.count })),
  };
}

// Mark a scraped test as parsed
export async function markScrapedTestAsParsed(id: number, questionCount: number): Promise<void> {
  const database = await getDatabase();
  await database.execute({
    sql: `UPDATE scraped_tests SET parsed = 1, parsed_at = CURRENT_TIMESTAMP, question_count = ? WHERE id = ?`,
    args: [questionCount, id],
  });
}

/**
 * Interactive import bookkeeping for the Test Archive
 * (scripts/import-archive-pdfs.js).
 *
 * `imported_test_id` links an archived exam to the library test made from
 * it. That is what tells a later run the file is done, so a reference-question
 * parse (parsed = 1, no test) does not count, and a private import can be
 * published later without parsing the file again.
 *
 * `import_error` remembers why a file was not saved, so a rerun does not pay
 * to parse the same broken file; --retry-failed clears that for one run.
 */

/** Record that an archived exam now backs a library test. One statement, so
 * the parsed state and the link are never written separately. */
export async function markScrapedTestImported(
  id: number,
  testId: string,
  questionCount: number
): Promise<void> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();
  await database.execute({
    sql: `UPDATE scraped_tests
          SET parsed = 1, parsed_at = CURRENT_TIMESTAMP, question_count = ?,
              imported_test_id = ?, import_error = NULL
          WHERE id = ?`,
    args: [questionCount, testId, id],
  });
}

/** Remember why an archived exam was not saved, so later runs skip it. */
export async function recordScrapedTestImportError(id: number, message: string): Promise<void> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();
  await database.execute({
    sql: 'UPDATE scraped_tests SET import_error = ? WHERE id = ?',
    args: [message.slice(0, 500), id],
  });
}

/** Archive imports that exist but are not in the shared library yet. */
export async function getPrivateArchiveImports(
  ownerId?: string
): Promise<{ testId: string; title: string; userId: string | null }[]> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();

  const result = await database.execute({
    sql: `SELECT t.id AS test_id, t.title, t.user_id
          FROM scraped_tests s
          JOIN tests t ON t.id = s.imported_test_id
          WHERE t.is_public = 0 ${ownerId ? 'AND t.user_id = ?' : ''}
          ORDER BY t.topic, t.year, t.title`,
    args: ownerId ? [ownerId] : [],
  });
  return (result.rows as any[]).map((r) => ({
    testId: String(r.test_id),
    title: r.title,
    userId: r.user_id ?? null,
  }));
}

/** Put tests into the shared library. Returns how many rows changed. */
export async function publishTests(testIds: string[]): Promise<number> {
  if (testIds.length === 0) return 0;
  const database = await getDatabase();
  let published = 0;
  for (const idChunk of chunk(testIds, 500)) {
    const placeholders = idChunk.map(() => '?').join(', ');
    const result = await database.execute({
      sql: `UPDATE tests SET is_public = 1, updated_at = CURRENT_TIMESTAMP
            WHERE is_public = 0 AND id IN (${placeholders})`,
      args: idChunk,
    });
    published += Number(result.rowsAffected || 0);
  }
  return published;
}

/** Close the cached client. For one-off scripts that also hold a client of
 * their own, so the process can exit when the work is done. */
export async function closeDatabase(): Promise<void> {
  if (db) {
    await db.close();
    db = null;
  }
}

// Dynamic exam source for the Exam-Inspired Generator (Division C only)
export interface DynamicExamSource {
  id: string;
  topic: string;
  level: 'Invitational' | 'Regional' | 'State' | 'National';
  testCount: number;
  years: number[];
}

// Infer difficulty level from title/tournament name
function inferDifficultyLevel(title: string, tournament: string): 'Invitational' | 'Regional' | 'State' | 'National' {
  const lowerTitle = (title || '').toLowerCase();
  const lowerTournament = (tournament || '').toLowerCase();
  const combined = lowerTitle + ' ' + lowerTournament;

  if (combined.includes('national')) return 'National';
  if (combined.includes('state')) return 'State';
  if (combined.includes('regional')) return 'Regional';
  return 'Invitational';
}

// Generate a stable source ID from topic and level
export function generateSourceId(topic: string, level: string): string {
  // Use a simple, reversible format that preserves exact topic
  // Base64 encode the topic to avoid slug parsing issues
  const topicEncoded = Buffer.from(topic).toString('base64').replace(/=/g, '');
  return `src-${topicEncoded}-${level.toLowerCase()}`;
}

// Parse a source ID back to topic and level (pure function, no database)
// Returns null if the format is invalid
export function parseSourceId(sourceId: string): { topic: string; level: 'Invitational' | 'Regional' | 'State' | 'National' } | null {
  if (!sourceId.startsWith('src-')) {
    return null;
  }

  const parts = sourceId.split('-');
  if (parts.length < 3) return null;

  const levelStr = parts[parts.length - 1];
  const topicEncoded = parts.slice(1, -1).join('-');

  // Decode the topic from base64
  let topic: string;
  try {
    topic = Buffer.from(topicEncoded, 'base64').toString('utf-8');
  } catch {
    return null;
  }

  // Map level string to proper case
  const levelMap: Record<string, 'Invitational' | 'Regional' | 'State' | 'National'> = {
    'invitational': 'Invitational',
    'regional': 'Regional',
    'state': 'State',
    'national': 'National',
  };

  const level = levelMap[levelStr.toLowerCase()];
  if (!level) return null;

  return { topic, level };
}

// Get available exam sources dynamically from scraped_tests table
// Filtered to Division C only (or NULL for backwards compatibility)
// ---------------------------------------------------------------------------
// Test Archive: the public PDF archive over scraped_tests
// ---------------------------------------------------------------------------

function rowToScrapedTest(r: any): ScrapedTest {
  return {
    id: r.id,
    topic: r.topic,
    year: r.year,
    tournament: r.tournament,
    division: r.division,
    testType: r.test_type,
    url: resolveArchiveUrl(r.url),
    title: r.title,
    parsed: Boolean(r.parsed),
    parsedAt: r.parsed_at,
    questionCount: r.question_count,
  };
}

export interface ScrapedArchiveFilters {
  /** Matches link text, event, and the file name inside the URL. */
  search?: string;
  year?: number;
  /** 'B' or 'C'; files tagged 'BC' match both. */
  division?: string;
}

// WHERE builder shared by the public archive queries. The search matches the
// link text, the event, the tournament recorded for the file, and the stored
// URL: the descriptive part of an archived file usually lives in its file
// name, the last segment of the URL, while a tournament read off the page's
// link text or headings is only in its column.
function buildScrapedArchiveFilterClause(
  filters: ScrapedArchiveFilters
): { whereClause: string; args: any[] } {
  const conditions: string[] = [];
  const args: any[] = [];

  if (filters.search) {
    // Escape LIKE wildcards in user input so "%"/"_" match literally
    const pattern = `%${filters.search.replace(/([%_\\])/g, '\\$1')}%`;
    conditions.push(
      "(title LIKE ? ESCAPE '\\' OR topic LIKE ? ESCAPE '\\' OR tournament LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\')"
    );
    args.push(pattern, pattern, pattern, pattern);
  }
  if (filters.year !== undefined) {
    conditions.push('year = ?');
    args.push(filters.year);
  }
  if (filters.division === 'B' || filters.division === 'C') {
    conditions.push("division IN (?, 'BC')");
    args.push(filters.division);
  }

  return { whereClause: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', args };
}

/** Per-event counts for the archive's event grid. With filters, the counts
 * are of matching files, so the grid narrows with them. */
export async function getScrapedEventGroups(
  filters: ScrapedArchiveFilters = {}
): Promise<ScrapedEventGroup[]> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();
  const { whereClause, args } = buildScrapedArchiveFilterClause(filters);

  const result = await database.execute({
    sql: `
      SELECT topic,
             COUNT(*) AS total,
             SUM(CASE WHEN test_type = 'test' THEN 1 ELSE 0 END) AS test_count,
             SUM(CASE WHEN test_type = 'key' THEN 1 ELSE 0 END) AS key_count,
             SUM(CASE WHEN test_type = 'answer_sheet' THEN 1 ELSE 0 END) AS sheet_count,
             SUM(CASE WHEN test_type = 'unknown' OR test_type IS NULL THEN 1 ELSE 0 END) AS other_count
      FROM scraped_tests
      ${whereClause}
      GROUP BY topic
      ORDER BY topic
    `,
    args,
  });

  return (result.rows as any[]).map((r) => ({
    topic: r.topic,
    total: r.total ?? 0,
    tests: r.test_count ?? 0,
    keys: r.key_count ?? 0,
    sheets: r.sheet_count ?? 0,
    other: r.other_count ?? 0,
  }));
}

/** Archived files for one event, ordered by type then file name. */
export async function getScrapedTestsForEvent(
  topic: string,
  filters: ScrapedArchiveFilters = {}
): Promise<ScrapedTest[]> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();
  const { whereClause, args } = buildScrapedArchiveFilterClause(filters);
  const extraConditions = whereClause ? `AND ${whereClause.replace(/^WHERE /, '')}` : '';

  const result = await database.execute({
    sql: `
      SELECT * FROM scraped_tests
      WHERE topic = ?
      ${extraConditions}
      ORDER BY test_type, url
    `,
    args: [topic, ...args],
  });

  return (result.rows as any[]).map(rowToScrapedTest);
}

/** Archive-wide facts: how many files, across how many events and seasons,
 * and how many rows record a season or a division. */
export async function getScrapedArchiveFacets(): Promise<ScrapedArchiveFacets> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();

  const [byTopic, byYear, byDivision, coverage] = await Promise.all([
    database.execute('SELECT topic, COUNT(*) AS total FROM scraped_tests GROUP BY topic'),
    database.execute(
      'SELECT year, COUNT(*) AS total FROM scraped_tests WHERE year IS NOT NULL GROUP BY year ORDER BY year DESC'
    ),
    database.execute(
      "SELECT division, COUNT(*) AS total FROM scraped_tests WHERE division IN ('B', 'C', 'BC') GROUP BY division"
    ),
    database.execute(
      "SELECT SUM(year IS NOT NULL) AS with_year, SUM(division IN ('B', 'C', 'BC')) AS with_division FROM scraped_tests"
    ),
  ]);

  const topicRows = byTopic.rows as any[];
  const divisionCounts = new Map<ArchiveDivision, number>();
  for (const row of byDivision.rows as any[]) {
    const division = normalizeDivision(row.division);
    const count = Number(row.total ?? 0);
    if (division === 'B' || division === 'BC') divisionCounts.set('B', (divisionCounts.get('B') ?? 0) + count);
    if (division === 'C' || division === 'BC') divisionCounts.set('C', (divisionCounts.get('C') ?? 0) + count);
  }
  const coverageRow = (coverage.rows[0] ?? {}) as any;
  const total = topicRows.reduce((sum, r) => sum + Number(r.total ?? 0), 0);

  return {
    topics: topicRows.map((r) => r.topic).filter(Boolean).sort(),
    total,
    years: (byYear.rows as any[]).map((r) => ({ year: r.year, count: r.total ?? 0 })),
    divisions: Array.from(divisionCounts.entries())
      .map(([division, count]) => ({ division, count }))
      .sort((a, b) => a.division.localeCompare(b.division)),
    withYear: Number(coverageRow.with_year ?? 0),
    withDivision: Number(coverageRow.with_division ?? 0),
  };
}

/** One archived file by id (the /import hand-off resolves its URL here so
 * the query string is never trusted on its own). */
export async function getScrapedTestById(id: number): Promise<ScrapedTest | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const database = await getDatabase();
  await initializeScrapedTestsTable();

  const result = await database.execute({
    sql: 'SELECT * FROM scraped_tests WHERE id = ?',
    args: [id],
  });
  const row = result.rows[0];
  return row ? rowToScrapedTest(row) : null;
}

/** Stamp archive provenance (tournament, division, season) onto a test that
 * was just imported from an archived file. */
export async function applyTestArchiveMetadata(
  testId: string,
  metadata: { tournament?: string; division?: string; year?: number }
): Promise<void> {
  const sets: string[] = [];
  const args: any[] = [];
  if (metadata.tournament) {
    sets.push('tournament = ?');
    args.push(metadata.tournament);
  }
  if (metadata.division) {
    sets.push('division = ?');
    args.push(metadata.division);
  }
  if (typeof metadata.year === 'number') {
    sets.push('year = ?');
    args.push(metadata.year);
  }
  if (sets.length === 0) return;

  const database = await getDatabase();
  await database.execute({
    sql: `UPDATE tests SET ${sets.join(', ')} WHERE id = ?`,
    args: [...args, testId],
  });
}

export async function getAvailableExamSources(): Promise<DynamicExamSource[]> {
  const database = await getDatabase();
  await initializeScrapedTestsTable();

  // Get Division C tests only (or NULL for legacy data)
  const result = await database.execute(`
    SELECT topic, title, tournament, year, division
    FROM scraped_tests
    WHERE test_type IN ('test', 'unknown')
      AND (division = 'C' OR division IS NULL)
    ORDER BY topic, year DESC
  `);

  // Group by topic + inferred level
  const sourceMap = new Map<string, {
    topic: string;
    level: 'Invitational' | 'Regional' | 'State' | 'National';
    testCount: number;
    years: Set<number>;
  }>();

  for (const row of result.rows as any[]) {
    const level = inferDifficultyLevel(row.title || '', row.tournament || '');
    const key = `${row.topic}-${level}`;

    if (!sourceMap.has(key)) {
      sourceMap.set(key, {
        topic: row.topic,
        level,
        testCount: 0,
        years: new Set(),
      });
    }

    const source = sourceMap.get(key)!;
    source.testCount++;
    if (row.year) {
      source.years.add(row.year);
    }
  }

  // Convert to array and sort by topic, then level
  const levelOrder = { 'National': 0, 'State': 1, 'Regional': 2, 'Invitational': 3 };

  return Array.from(sourceMap.values())
    .map(s => ({
      id: generateSourceId(s.topic, s.level),
      topic: s.topic,
      level: s.level,
      testCount: s.testCount,
      years: Array.from(s.years).sort((a, b) => b - a),
    }))
    .sort((a, b) => {
      const topicCompare = a.topic.localeCompare(b.topic);
      if (topicCompare !== 0) return topicCompare;
      return levelOrder[a.level] - levelOrder[b.level];
    });
}

// Look up an exam source by ID - returns exact topic/level
export async function getExamSourceById(sourceId: string): Promise<DynamicExamSource | null> {
  // Use parseSourceId for the parsing logic
  const parsed = parseSourceId(sourceId);
  if (!parsed) return null;

  const { topic, level } = parsed;

  // Verify this source exists in the database
  const database = await getDatabase();
  await initializeScrapedTestsTable();

  const result = await database.execute({
    sql: `
      SELECT title, tournament, year
      FROM scraped_tests
      WHERE topic = ?
        AND test_type IN ('test', 'unknown')
        AND (division = 'C' OR division IS NULL)
    `,
    args: [topic],
  });

  const rows = result.rows as any[];
  const matching = rows.filter((r) => {
    const inferred = inferDifficultyLevel(r.title || '', r.tournament || '');
    return inferred === level;
  });

  if (matching.length === 0) return null;

  const years = Array.from(
    new Set(
      matching
        .map(r => r.year)
        .filter((y: number | null | undefined) => typeof y === 'number')
    )
  ).sort((a, b) => b - a);

  return {
    id: sourceId,
    topic,
    level,
    testCount: matching.length,
    years,
  };
}

// Reference Question interface
export interface ReferenceQuestion {
  id?: number;
  topic: string;
  subtopic?: string;
  division?: 'B' | 'C'; // Science Olympiad division (default: C)
  difficulty: 'Invitational' | 'Regional' | 'State' | 'National';
  questionType: 'multiple-choice' | 'short-answer' | 'calculation' | 'diagram';
  questionText: string;
  correctAnswer: string;
  options?: string[];
  explanation?: string;
  sourceYear?: number;
  sourceTournament?: string;
  sourceUrl?: string;
  tags?: string[];
  qualityScore?: number;
  useCount?: number;
}

// Save a reference question (idempotent - ignores duplicates based on topic+question_text)
export async function saveReferenceQuestion(question: ReferenceQuestion): Promise<number> {
  const database = await getDatabase();
  await initializeReferenceQuestionsTable();

  // Normalize topic name
  const normalizedTopic = normalizeTopic(question.topic);

  const result = await database.execute({
    sql: `INSERT OR IGNORE INTO reference_questions
      (topic, subtopic, division, difficulty, question_type, question_text, correct_answer, options, explanation, source_year, source_tournament, source_url, tags, quality_score)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      normalizedTopic,
      question.subtopic || null,
      question.division || 'C', // Default to Division C
      question.difficulty,
      question.questionType,
      question.questionText,
      question.correctAnswer,
      question.options ? JSON.stringify(question.options) : null,
      question.explanation || null,
      question.sourceYear || null,
      question.sourceTournament || null,
      question.sourceUrl || null,
      question.tags ? JSON.stringify(question.tags) : null,
      question.qualityScore || 5
    ]
  });

  return Number(result.lastInsertRowid);
}

// Save multiple reference questions in batch
export async function saveReferenceQuestionsBatch(questions: ReferenceQuestion[]): Promise<number> {
  const database = await getDatabase();
  await initializeReferenceQuestionsTable();

  let inserted = 0;
  for (const question of questions) {
    try {
      await saveReferenceQuestion(question);
      inserted++;
    } catch (e) {
      console.error('Failed to save reference question:', e);
    }
  }
  return inserted;
}

// Placeholder answer patterns to filter out from few-shot examples
const PLACEHOLDER_ANSWER_PATTERNS = [
  'see answer key',
  'see key',
  'answer key',
  'not provided',
  'not shown',
  'n/a',
  'tbd',
  'unknown',
];

function isPlaceholderAnswer(answer: string | null | undefined): boolean {
  if (!answer || answer.trim() === '') return true;
  const lower = answer.toLowerCase().trim();
  return PLACEHOLDER_ANSWER_PATTERNS.some(pattern => lower.includes(pattern));
}

// Get reference questions for AI prompt generation
export async function getReferenceQuestions(options: {
  topic: string;
  division?: 'B' | 'C'; // Filter by Science Olympiad division (default: C)
  difficulty?: string;
  questionType?: string;
  limit?: number;
  minQuality?: number;
  requireAnswer?: boolean; // If true, exclude placeholder answers
}): Promise<ReferenceQuestion[]> {
  const database = await getDatabase();
  await initializeReferenceQuestionsTable();

  // Normalize topic name for query
  const normalizedTopic = normalizeTopic(options.topic);

  let sql = `SELECT * FROM reference_questions WHERE topic = ?`;
  const args: any[] = [normalizedTopic];

  // Default to Division C to prevent Division B content from leaking
  const division = options.division || 'C';
  sql += ` AND (division = ? OR division IS NULL)`;
  args.push(division);

  if (options.difficulty) {
    sql += ` AND difficulty = ?`;
    args.push(options.difficulty);
  }

  if (options.questionType) {
    sql += ` AND question_type = ?`;
    args.push(options.questionType);
  }

  if (options.minQuality) {
    sql += ` AND quality_score >= ?`;
    args.push(options.minQuality);
  }

  // Filter out empty/null answers at SQL level (application-level filter handles placeholders)
  if (options.requireAnswer) {
    sql += ` AND correct_answer IS NOT NULL AND correct_answer != ''`;
  }

  // Order by quality and randomize within quality tiers
  // Request more than needed to allow for filtering
  const fetchLimit = (options.limit || 10) * 2;
  sql += ` ORDER BY quality_score DESC, RANDOM() LIMIT ?`;
  args.push(fetchLimit);

  const result = await database.execute({ sql, args });

  // Map to ReferenceQuestion format
  let questions: ReferenceQuestion[] = result.rows.map((r: any) => ({
    id: r.id,
    topic: r.topic,
    subtopic: r.subtopic,
    division: r.division,
    difficulty: r.difficulty,
    questionType: r.question_type,
    questionText: r.question_text,
    correctAnswer: r.correct_answer,
    options: r.options ? JSON.parse(r.options) : undefined,
    explanation: r.explanation,
    sourceYear: r.source_year,
    sourceTournament: r.source_tournament,
    sourceUrl: r.source_url,
    tags: r.tags ? JSON.parse(r.tags) : undefined,
    qualityScore: r.quality_score,
    useCount: r.use_count,
  }));

  // Filter out placeholder answers at application level (catches patterns SQL missed)
  if (options.requireAnswer) {
    questions = questions.filter(q => !isPlaceholderAnswer(q.correctAnswer));
  }

  // Apply the original limit after filtering
  questions = questions.slice(0, options.limit || 10);

  // Update use count for returned questions (single batched statement)
  const idsToUpdate = questions.filter(q => q.id).map(q => q.id!);
  if (idsToUpdate.length > 0) {
    await database.execute({
      sql: `UPDATE reference_questions
            SET use_count = use_count + 1
            WHERE id IN (${idsToUpdate.map(() => '?').join(',')})`,
      args: idsToUpdate
    });
  }

  return questions;
}

// Get reference question stats
export async function getReferenceQuestionStats(): Promise<{
  totalQuestions: number;
  byTopic: { topic: string; count: number }[];
  byDifficulty: { difficulty: string; count: number }[];
}> {
  const database = await getDatabase();
  await initializeReferenceQuestionsTable();

  const total = await database.execute('SELECT COUNT(*) as count FROM reference_questions');
  const byTopic = await database.execute(
    'SELECT topic, COUNT(*) as count FROM reference_questions GROUP BY topic ORDER BY count DESC'
  );
  const byDifficulty = await database.execute(
    'SELECT difficulty, COUNT(*) as count FROM reference_questions GROUP BY difficulty ORDER BY count DESC'
  );

  return {
    totalQuestions: (total.rows[0] as any)?.count || 0,
    byTopic: byTopic.rows.map((r: any) => ({ topic: r.topic, count: r.count })),
    byDifficulty: byDifficulty.rows.map((r: any) => ({ difficulty: r.difficulty, count: r.count })),
  };
}

// Get per-topic metadata from reference questions for realistic generation
// Simplified: only returns subtopics since we generate MC-only
export interface TopicMeta {
  subtopics: { subtopic: string; count: number }[];
  subtopicCount: number; // Count of questions with subtopics (for accurate display)
  hasData: boolean;
}

export async function getTopicMeta(topic: string, difficulty?: string): Promise<TopicMeta> {
  const database = await getDatabase();
  await initializeReferenceQuestionsTable();

  const normalizedTopic = normalizeTopic(topic);

  // Build query with optional difficulty filter
  const difficultyFilter = difficulty ? ' AND difficulty = ?' : '';
  const args = difficulty ? [normalizedTopic, difficulty] : [normalizedTopic];

  // Get subtopic distribution (only questions with non-empty subtopics)
  const subtopicResult = await database.execute({
    sql: `SELECT subtopic, COUNT(*) as count
          FROM reference_questions
          WHERE topic = ?${difficultyFilter} AND subtopic IS NOT NULL AND subtopic != ''
          GROUP BY subtopic ORDER BY count DESC LIMIT 10`,
    args
  });

  // Get count of questions with subtopics (for accurate "based on N" display)
  const countResult = await database.execute({
    sql: `SELECT COUNT(*) as count
          FROM reference_questions
          WHERE topic = ?${difficultyFilter} AND subtopic IS NOT NULL AND subtopic != ''`,
    args
  });
  const subtopicCount = (countResult.rows[0] as any)?.count || 0;

  if (subtopicResult.rows.length === 0) {
    return {
      subtopics: [],
      subtopicCount: 0,
      hasData: false,
    };
  }

  return {
    subtopics: subtopicResult.rows.map((r: any) => ({
      subtopic: r.subtopic || 'general',
      count: r.count,
    })),
    subtopicCount,
    hasData: true,
  };
}

// Format reference questions for AI prompt (few-shot examples)
export function formatReferenceQuestionsForPrompt(questions: ReferenceQuestion[]): string {
  if (questions.length === 0) return '';

  let formatted = '\n\nHISTORICAL EXAMPLE QUESTIONS (use these as style/quality reference):\n';

  for (const q of questions) {
    formatted += `\n--- Example (${q.difficulty}, ${q.sourceYear || 'Unknown Year'}) ---\n`;
    formatted += `Q: ${q.questionText}\n`;
    if (q.options && q.options.length > 0) {
      formatted += `Options: ${q.options.join(' | ')}\n`;
    }
    formatted += `A: ${q.correctAnswer}\n`;
    if (q.explanation) {
      formatted += `Explanation: ${q.explanation}\n`;
    }
  }

  return formatted;
}

// ============================================
// Win-back emails + user feedback
// ============================================

// Memoized like the reference-questions init: the DDL is idempotent but
// should not run on every request.
let winBackTablesInit: Promise<void> | null = null;

export function initializeWinBackTables(): Promise<void> {
  if (!winBackTablesInit) {
    winBackTablesInit = doInitializeWinBackTables();
    winBackTablesInit.catch(() => {
      winBackTablesInit = null;
    });
  }
  return winBackTablesInit;
}

async function doInitializeWinBackTables() {
  const database = getClient();

  await database.execute(`
    CREATE TABLE IF NOT EXISTS win_back_emails (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      email TEXT NOT NULL,
      new_tests_count INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      status TEXT NOT NULL DEFAULT 'sent',
      campaign TEXT NOT NULL DEFAULT 'new-tests',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await database.execute(`
    CREATE INDEX IF NOT EXISTS idx_win_back_user_time
    ON win_back_emails(user_id, created_at)
  `);
  await database.execute(`
    CREATE TABLE IF NOT EXISTS user_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      email TEXT,
      score INTEGER NOT NULL,
      comment TEXT,
      context TEXT NOT NULL DEFAULT 'win-back',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  // One-click unsubscribe marker on the users table (idempotent).
  try {
    await database.execute(`ALTER TABLE users ADD COLUMN email_unsubscribed_at DATETIME`);
  } catch (e) {
    // Column already exists, ignore
  }
  // Which email was sent (idempotent). Rows from before there was a choice
  // were all the "new tests" email, which is the default.
  try {
    await database.execute(
      `ALTER TABLE win_back_emails ADD COLUMN campaign TEXT NOT NULL DEFAULT 'new-tests'`
    );
  } catch (e) {
    // Column already exists, ignore
  }
}

export interface WinBackCandidate {
  id: string;
  email: string;
  name: string | null;
  /** Derived like getAllUsersWithActivity: MAX(last test, last API call, updated_at). */
  lastActive: string | null;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Users eligible for a win-back email:
 * - has an email address, not unsubscribed
 * - account at least `inactiveDays` old (never win-back brand-new signups)
 * - no activity (test results, API usage, profile updates) in `inactiveDays`
 * - no win-back email already sent in the last `cooldownDays`
 */
export async function getWinBackCandidates(opts: {
  inactiveDays?: number;
  cooldownDays?: number;
  limit?: number;
}): Promise<WinBackCandidate[]> {
  await initializeWinBackTables();
  const database = await getDatabase();
  const inactiveDays = clampInt(opts.inactiveDays, 30, 7, 365);
  const cooldownDays = clampInt(opts.cooldownDays, 30, 1, 365);
  const limit = clampInt(opts.limit, 500, 1, 1000);

  const result = await database.execute(`
    SELECT u.id, u.email, u.name,
      MAX(
        COALESCE((SELECT MAX(tr.completed_at) FROM test_results tr WHERE tr.user_id = u.id), ''),
        COALESCE((SELECT MAX(au.created_at) FROM api_usage au WHERE au.user_id = u.id), ''),
        COALESCE(u.updated_at, '')
      ) AS last_active
    FROM users u
    WHERE u.email IS NOT NULL
      AND u.email_unsubscribed_at IS NULL
      AND u.created_at <= datetime('now', '-${inactiveDays} days')
      AND MAX(
        COALESCE((SELECT MAX(tr.completed_at) FROM test_results tr WHERE tr.user_id = u.id), ''),
        COALESCE((SELECT MAX(au.created_at) FROM api_usage au WHERE au.user_id = u.id), ''),
        COALESCE(u.updated_at, '')
      ) <= datetime('now', '-${inactiveDays} days')
      AND NOT EXISTS (
        SELECT 1 FROM win_back_emails w
        WHERE w.user_id = u.id
          AND w.created_at >= datetime('now', '-${cooldownDays} days')
          AND w.status = 'sent'
      )
    ORDER BY last_active ASC
    LIMIT ${limit}
  `);

  return result.rows.map((r: any) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    lastActive: r.last_active,
  }));
}

export interface PublicTestSinceRow {
  id: string;
  title: string;
  topic: string;
  difficulty: string;
  description: string | null;
  isPublic: boolean;
  createdAt: string;
}

/** Public tests created in the last `days` days (for per-user "new since you left" lists). */
export async function getPublicTestsSince(days: number): Promise<PublicTestSinceRow[]> {
  const database = await getDatabase();
  const d = clampInt(days, 365, 1, 1095);
  const result = await database.execute(`
    SELECT id, title, topic, difficulty, description, is_public, created_at
    FROM tests
    WHERE is_public = 1
      AND created_at >= datetime('now', '-${d} days')
    ORDER BY created_at DESC
    LIMIT 1000
  `);
  return result.rows.map((r: any) => ({
    id: r.id,
    title: r.title,
    topic: r.topic,
    difficulty: r.difficulty,
    description: r.description,
    isPublic: r.is_public === 1,
    createdAt: r.created_at,
  }));
}

/** Win-back emails successfully sent in the last `hours` (enforces the daily cap). */
export async function countWinBackSentSince(hours: number): Promise<number> {
  await initializeWinBackTables();
  const database = await getDatabase();
  const h = clampInt(hours, 24, 1, 720);
  const result = await database.execute(`
    SELECT COUNT(*) AS n
    FROM win_back_emails
    WHERE status = 'sent'
      AND created_at >= datetime('now', '-${h} hours')
  `);
  return Number((result.rows[0] as any)?.n || 0);
}

export async function recordWinBackEmail(entry: {
  userId: string;
  email: string;
  newTestsCount: number;
  note?: string | null;
  status: 'sent' | 'failed';
  /** Which email was sent. Anything but a known campaign records as the default. */
  campaign?: string;
}): Promise<void> {
  await initializeWinBackTables();
  const database = await getDatabase();
  const campaign: WinBackCampaign = isWinBackCampaign(entry.campaign) ? entry.campaign : 'new-tests';
  await database.execute(`
    INSERT INTO win_back_emails (user_id, email, new_tests_count, note, status, campaign)
    VALUES ('${entry.userId.replace(/'/g, "''")}', '${entry.email.replace(/'/g, "''")}',
      ${Math.max(0, Math.floor(entry.newTestsCount || 0))},
      ${entry.note ? `'${entry.note.slice(0, 500).replace(/'/g, "''")}'` : 'NULL'},
      '${entry.status}',
      '${campaign}')
  `);
}

export interface WinBackEmailRecord {
  id: number;
  email: string;
  newTestsCount: number;
  note: string | null;
  status: string;
  campaign: WinBackCampaign;
  createdAt: string;
}

export async function getRecentWinBackEmails(limit: number = 50): Promise<WinBackEmailRecord[]> {
  await initializeWinBackTables();
  const database = await getDatabase();
  const l = clampInt(limit, 50, 1, 200);
  const result = await database.execute(`
    SELECT id, email, new_tests_count, note, status, campaign, created_at
    FROM win_back_emails
    ORDER BY created_at DESC
    LIMIT ${l}
  `);
  return result.rows.map((r: any) => ({
    id: r.id,
    email: r.email,
    newTestsCount: r.new_tests_count,
    note: r.note,
    status: r.status,
    campaign: isWinBackCampaign(r.campaign) ? r.campaign : 'new-tests',
    createdAt: r.created_at,
  }));
}

/** Mark a user as unsubscribed from win-back emails (idempotent). */
export async function setEmailUnsubscribed(userId: string): Promise<void> {
  await initializeWinBackTables();
  const database = await getDatabase();
  await database.execute(`
    UPDATE users
    SET email_unsubscribed_at = datetime('now'),
        updated_at = datetime('now')
    WHERE id = '${userId.replace(/'/g, "''")}'
  `);
}

export interface FeedbackEntry {
  score: number;
  comment?: string;
  userId?: string;
  email?: string;
  context?: string;
}

export async function saveFeedback(entry: FeedbackEntry): Promise<void> {
  await initializeWinBackTables();
  const database = await getDatabase();
  const score = Math.max(1, Math.min(10, Math.floor(entry.score)));
  const comment = entry.comment ? `'${entry.comment.slice(0, 2000).replace(/'/g, "''")}'` : 'NULL';
  const userId = entry.userId ? `'${entry.userId.replace(/'/g, "''")}'` : 'NULL';
  const email = entry.email ? `'${entry.email.replace(/'/g, "''")}'` : 'NULL';
  const context = entry.context === 'general' ? 'general' : 'win-back';
  await database.execute(`
    INSERT INTO user_feedback (user_id, email, score, comment, context)
    VALUES (${userId}, ${email}, ${score}, ${comment}, '${context}')
  `);
}

export interface FeedbackRecord {
  id: number;
  userId: string | null;
  email: string | null;
  score: number;
  comment: string | null;
  context: string;
  createdAt: string;
}

export async function getRecentFeedback(limit: number = 100): Promise<FeedbackRecord[]> {
  await initializeWinBackTables();
  const database = await getDatabase();
  const l = clampInt(limit, 100, 1, 500);
  const result = await database.execute(`
    SELECT id, user_id, email, score, comment, context, created_at
    FROM user_feedback
    ORDER BY created_at DESC
    LIMIT ${l}
  `);
  return result.rows.map((r: any) => ({
    id: r.id,
    userId: r.user_id,
    email: r.email,
    score: r.score,
    comment: r.comment,
    context: r.context,
    createdAt: r.created_at,
  }));
}

// ---------------------------------------------------------------------------
// Question reports: "this question is wrong" from the results screen
// ---------------------------------------------------------------------------

let questionReportTablesInit: Promise<void> | null = null;

export function initializeQuestionReportTables(): Promise<void> {
  if (!questionReportTablesInit) {
    questionReportTablesInit = doInitializeQuestionReportTables();
    questionReportTablesInit.catch(() => {
      questionReportTablesInit = null;
    });
  }
  return questionReportTablesInit;
}

async function doInitializeQuestionReportTables() {
  const database = getClient();
  await database.execute(`
    CREATE TABLE IF NOT EXISTS question_reports (
      id TEXT PRIMARY KEY,
      test_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      user_id TEXT,
      reason TEXT NOT NULL,
      comment TEXT,
      -- Snapshots keep a report readable, and a wrong-key report judgeable,
      -- after its test is edited or deleted
      question_text TEXT,
      question_options TEXT,
      correct_answer TEXT,
      test_title TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      resolved_at DATETIME
    )
  `);

  // Columns added after the table first shipped. CREATE TABLE IF NOT EXISTS
  // never rewrites an existing table, so the ALTER is what brings a database
  // that already has the table up to date (a no-op failure once the column is there).
  for (const column of ['question_options TEXT', 'correct_answer TEXT']) {
    try {
      await database.execute(`ALTER TABLE question_reports ADD COLUMN ${column}`);
    } catch (error) {
      // Only "already there" is expected. Anything else (a locked or
      // unreachable database) must fail the initialization, which resets and
      // is retried on the next call: hiding it would leave every report
      // insert failing until the process restarts.
      if (!/duplicate column name/i.test(String((error as Error)?.message ?? error))) throw error;
    }
  }

  await database.execute(
    `CREATE INDEX IF NOT EXISTS idx_question_reports_status ON question_reports(status, created_at DESC)`
  );
  await database.execute(
    `CREATE INDEX IF NOT EXISTS idx_question_reports_question ON question_reports(question_id)`
  );

  // One open report per user and question. The lookup in saveQuestionReport
  // is the fast path; this index is the guarantee when two requests pass that
  // lookup at once. Reports written before the index existed are closed first
  // (the oldest of each set stays open), or the index could not be built. This
  // runs once per database: afterwards nothing can create a duplicate, and
  // closing reports on every start would hide them from the review queue.
  const hasUniqueIndex = await database.execute({
    sql: "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_question_reports_one_open'",
    args: [],
  });
  if (hasUniqueIndex.rows.length === 0) {
    // One transaction, so a report cannot slip in between the two statements
    await database.batch([
      {
        sql: `UPDATE question_reports
              SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP
              WHERE status = 'open'
                AND user_id IS NOT NULL
                AND id NOT IN (
                  SELECT MIN(id) FROM question_reports
                  WHERE status = 'open' AND user_id IS NOT NULL
                  GROUP BY question_id, user_id
                )`,
        args: [],
      },
      {
        sql: `CREATE UNIQUE INDEX IF NOT EXISTS idx_question_reports_one_open
              ON question_reports(question_id, user_id) WHERE status = 'open'`,
        args: [],
      },
    ], 'write');
  }
}

export interface QuestionReportInput {
  questionId: string;
  userId: string;
  reason: QuestionReportReason;
  comment?: string;
}

const OPEN_REPORT_FOR_USER_SQL = `SELECT id FROM question_reports
          WHERE question_id = ? AND user_id = ? AND status = 'open'`;

/**
 * The question behind a report, with what the admin needs to judge it. Only a
 * question from a test this user may see is returned: a public test, their
 * own, one its owner shares, or one they attempted. Anything else answers the
 * same way as an unknown id, so a hidden id is never confirmed (the rule the
 * test endpoint follows as well).
 */
const REPORTABLE_QUESTION_SQL = `SELECT q.question, q.correct_answer, q.test_id, t.title AS test_title
          FROM questions q
          JOIN tests t ON t.id = q.test_id
          WHERE q.id = ?
            AND (
              t.is_public = 1
              OR t.user_id = ?
              OR t.share_token IS NOT NULL
              OR EXISTS (SELECT 1 FROM test_results r WHERE r.test_id = q.test_id AND r.user_id = ?)
            )`;

const QUESTION_OPTIONS_SQL =
  'SELECT option_text FROM question_options WHERE question_id = ? ORDER BY option_order';

/**
 * Save a report, or return null when the question cannot be reported: there
 * is no stored question with that id, or its test is one this user may not
 * see. A report therefore cannot be filed against a made-up id, a question
 * the student's test never saved, or someone else's private test.
 *
 * Everything the admin reads comes from the question's own row, never from
 * the request: the snapshot, the test title, and the test id (a mistake
 * review has no test of its own).
 *
 * A user has at most one open report per question: a repeat is a no-op that
 * reports `duplicate`, so a button pressed twice cannot flood the review
 * queue. A unique index keeps that true when two requests race.
 */
export async function saveQuestionReport(
  input: QuestionReportInput
): Promise<{ id: string; duplicate: boolean } | null> {
  await initializeQuestionReportTables();
  const database = await getDatabase();

  const openReportArgs = [input.questionId, input.userId];
  const existing = await database.execute({ sql: OPEN_REPORT_FOR_USER_SQL, args: openReportArgs });
  if (existing.rows[0]) {
    return { id: String(existing.rows[0].id), duplicate: true };
  }

  // One transaction, so the prompt, its choices and the key are read as of a
  // single moment even if the test is being edited
  const [questionResult, optionsResult] = await database.batch([
    { sql: REPORTABLE_QUESTION_SQL, args: [input.questionId, input.userId, input.userId] },
    { sql: QUESTION_OPTIONS_SQL, args: [input.questionId] },
  ], 'read');
  const questionRow = questionResult.rows[0];
  if (!questionRow) return null;
  // Rows are untyped: read only what is text, so an unexpected value cannot
  // reach the review queue as a snapshot
  const text = (row: Record<string, unknown>, column: string): string | null => {
    const value = row[column];
    return typeof value === 'string' ? value : null;
  };
  const options = optionsResult.rows.flatMap((row) => {
    const option = text(row, 'option_text');
    return option === null ? [] : [option];
  });
  const args = [
    `report-${Date.now()}-${crypto.randomBytes(5).toString('hex')}`,
    text(questionRow, 'test_id'),
    input.questionId,
    input.userId,
    input.reason,
    input.comment?.trim() || null,
    text(questionRow, 'question'),
    options.length > 0 ? JSON.stringify(options) : null,
    text(questionRow, 'correct_answer'),
    text(questionRow, 'test_title'),
  ];
  const reportId = args[0] as string;

  for (let attempt = 0; attempt < 3; attempt++) {
    const insert = await database.execute({
      sql: `INSERT INTO question_reports
              (id, test_id, question_id, user_id, reason, comment,
               question_text, question_options, correct_answer, test_title)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (question_id, user_id) WHERE status = 'open' DO NOTHING`,
      args,
    });
    // A driver that reports no count is read as a plain, successful insert
    if (insert.rowsAffected !== 0) return { id: reportId, duplicate: false };

    // Ignored: another request opened this report first
    const raced = await database.execute({ sql: OPEN_REPORT_FOR_USER_SQL, args: openReportArgs });
    if (raced.rows[0]) {
      return { id: String(raced.rows[0].id), duplicate: true };
    }
    // Unless that report was resolved again in between, in which case there
    // is room for this one after all: try once more
  }
  throw new Error(`Could not store a question report for question ${input.questionId}`);
}

export type QuestionReportStatus = 'open' | 'resolved';

export interface QuestionReport {
  id: string;
  testId: string;
  questionId: string;
  userId: string | null;
  reason: QuestionReportReason;
  comment: string | null;
  questionText: string | null;
  /** The question's choices at report time; null when it had none. */
  options: string[] | null;
  /** The stored answer key at report time. */
  correctAnswer: string | null;
  testTitle: string | null;
  status: QuestionReportStatus;
  createdAt: string | null;
  resolvedAt: string | null;
}

/** Read a stored choices snapshot back; anything malformed reads as "none". */
function parseStoredOptions(json: unknown): string[] | null {
  if (typeof json !== 'string' || json.length === 0) return null;
  try {
    const options: unknown = JSON.parse(json);
    return Array.isArray(options) && options.every((option) => typeof option === 'string')
      ? (options as string[])
      : null;
  } catch {
    return null;
  }
}

function mapQuestionReport(row: any): QuestionReport {
  return {
    id: row.id,
    testId: row.test_id,
    questionId: row.question_id,
    userId: row.user_id ?? null,
    comment: row.comment ?? null,
    questionText: row.question_text ?? null,
    options: parseStoredOptions(row.question_options),
    correctAnswer: row.correct_answer ?? null,
    testTitle: row.test_title ?? null,
    createdAt: row.created_at ?? null,
    resolvedAt: row.resolved_at ?? null,
    status: row.status === 'resolved' ? 'resolved' : 'open',
    // Only known reasons are ever stored; anything else reads as "other"
    reason: QUESTION_REPORT_REASONS.includes(row.reason) ? row.reason : 'other',
  };
}

/** Newest first. `status: 'all'` returns resolved reports too. */
export async function getQuestionReports(
  limit = 50,
  status: QuestionReportStatus | 'all' = 'open'
): Promise<QuestionReport[]> {
  await initializeQuestionReportTables();
  const database = await getDatabase();
  const capped = clampInt(limit, 50, 1, 200);
  const result = await database.execute({
    sql: `SELECT * FROM question_reports
          ${status === 'all' ? '' : 'WHERE status = ?'}
          ORDER BY created_at DESC, id DESC
          LIMIT ${capped}`,
    args: status === 'all' ? [] : [status],
  });
  return (result.rows as any[]).map(mapQuestionReport);
}

export async function resolveQuestionReport(id: string): Promise<boolean> {
  await initializeQuestionReportTables();
  const database = await getDatabase();
  const result = await database.execute({
    sql: `UPDATE question_reports
          SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP
          WHERE id = ? AND status = 'open'`,
    args: [id],
  });
  return (result.rowsAffected ?? 0) > 0;
}

export async function countOpenQuestionReports(): Promise<number> {
  await initializeQuestionReportTables();
  const database = await getDatabase();
  const result = await database.execute({
    sql: "SELECT COUNT(*) AS count FROM question_reports WHERE status = 'open'",
    args: [],
  });
  return Number((result.rows[0] as any)?.count) || 0;
}
