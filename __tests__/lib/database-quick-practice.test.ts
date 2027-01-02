/**
 * Integration test for quick practice against a real libSQL file. Unlike
 * database.test.ts (mocked client), this runs the real statements, so which
 * questions may be served, and how a user's past answers are read back, are
 * exercised end to end.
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
    completed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    test_title TEXT,
    answers_json TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
  );
`;

describe('quick practice questions (real libSQL file)', () => {
  let dir: string;
  let inspector: Client;
  const previousUrl = process.env.TURSO_DATABASE_URL;
  const previousToken = process.env.TURSO_AUTH_TOKEN;

  const ids = (questions: { id: string }[]) => questions.map((question) => question.id).sort();

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sot-quick-practice-'));
    const dbPath = path.join(dir, 'quick.db');

    const seed = createClient({ url: `file:${dbPath}` });
    await seed.executeMultiple(SCHEMA);
    await seed.batch([
      { sql: "INSERT INTO users (id, email) VALUES ('owner', 'owner@example.com')", args: [] },
      { sql: "INSERT INTO users (id, email) VALUES ('student', 'student@example.com')", args: [] },
      { sql: "INSERT INTO users (id, email) VALUES ('other', 'other@example.com')", args: [] },
      {
        sql: `INSERT INTO tests (id, user_id, year, title, difficulty, total_time, total_points, topic, is_public)
              VALUES ('anatomy-public', 'owner', 2026, 'Anatomy Test', 'Easy', 600, 5, 'Anatomy', 1),
                     ('anatomy-private', 'owner', 2026, 'My Anatomy Notes', 'Easy', 600, 1, 'Anatomy', 0),
                     ('astro-public', 'owner', 2026, 'Astronomy Test', 'Easy', 600, 1, 'Astronomy', 1),
                     ('botany-public', 'owner', 2026, 'Botany Test', 'Easy', 600, 1, 'Botany', 1)`,
        args: [],
      },
      {
        sql: `INSERT INTO questions (id, test_id, type, question, correct_answer, points, category, question_order)
              VALUES ('pub-1', 'anatomy-public', 'short-answer', 'Largest organ?', 'Skin', 1, 'General', 0),
                     ('pub-2', 'anatomy-public', 'multiple-choice', 'Which organ pumps blood?', 'B', 1, 'General', 1),
                     ('pub-3', 'anatomy-public', 'short-answer', 'No answer key', '', 1, 'General', 2),
                     ('pub-4', 'anatomy-public', 'multiple-choice', 'Choices missing', 'B', 1, 'General', 3),
                     ('pub-5', 'anatomy-public', 'short-answer', 'A reported question', 'X', 1, 'General', 4),
                     ('priv-1', 'anatomy-private', 'short-answer', 'Private question', 'Y', 1, 'General', 0),
                     ('astro-1', 'astro-public', 'short-answer', 'Fourth planet?', 'Mars', 1, 'Planets', 0),
                     ('botany-1', 'botany-public', 'short-answer', 'Also no key', '', 1, 'General', 0)`,
        args: [],
      },
      {
        sql: `INSERT INTO question_options (question_id, option_text, option_order)
              VALUES ('pub-2', 'Lung', 0), ('pub-2', 'Heart', 1)`,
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

  test('serves only what a student can answer, from public tests of the event', async () => {
    const questions = await database.getQuickPracticeCandidates('Anatomy', 50);

    // Not the question without an answer key, not the choice question without
    // choices, nothing from the private test, nothing from another event
    expect(ids(questions)).toEqual(['pub-1', 'pub-2', 'pub-5']);
    expect(questions.find((question) => question.id === 'pub-2')).toMatchObject({
      type: 'multiple-choice',
      question: 'Which organ pumps blood?',
      correctAnswer: 'B',
      options: ['Lung', 'Heart'],
    });
  });

  test('draws only as many as asked for', async () => {
    await expect(database.getQuickPracticeCandidates('Anatomy', 1)).resolves.toHaveLength(1);
    await expect(database.getQuickPracticeCandidates('Optics', 20)).resolves.toEqual([]);
  });

  test('keeps serving a question through one report, and leaves it out from the second', async () => {
    // Any signed-in visitor can report, so on its own a report hides nothing
    const first = await database.saveQuestionReport({
      questionId: 'pub-5', userId: 'student', reason: 'wrong-answer', comment: 'Key is wrong',
    });
    expect(first).toMatchObject({ duplicate: false });
    expect(ids(await database.getQuickPracticeCandidates('Anatomy', 50))).toEqual(['pub-1', 'pub-2', 'pub-5']);

    const second = await database.saveQuestionReport({
      questionId: 'pub-5', userId: 'other', reason: 'wrong-answer', comment: 'The key is wrong',
    });
    expect(second).toMatchObject({ duplicate: false });
    expect(ids(await database.getQuickPracticeCandidates('Anatomy', 50))).toEqual(['pub-1', 'pub-2']);

    await expect(database.resolveQuestionReport(second?.id ?? '')).resolves.toBe(true);
    expect(ids(await database.getQuickPracticeCandidates('Anatomy', 50))).toEqual(['pub-1', 'pub-2', 'pub-5']);
  });

  test('the entry point follows the draw when reports hide a question', async () => {
    await database.saveQuestionReport({ questionId: 'astro-1', userId: 'student', reason: 'wrong-answer' });
    await expect(database.hasQuickPracticeQuestions('Astronomy')).resolves.toBe(true);

    const second = await database.saveQuestionReport({ questionId: 'astro-1', userId: 'other', reason: 'wrong-answer' });
    await expect(database.hasQuickPracticeQuestions('Astronomy')).resolves.toBe(false);
    await expect(database.getQuickPracticeCandidates('Astronomy', 20)).resolves.toEqual([]);

    await expect(database.resolveQuestionReport(second?.id ?? '')).resolves.toBe(true);
    await expect(database.hasQuickPracticeQuestions('Astronomy')).resolves.toBe(true);
  });

  test('says whether an event has anything to serve', async () => {
    await expect(database.hasQuickPracticeQuestions('Anatomy')).resolves.toBe(true);
    await expect(database.hasQuickPracticeQuestions('Astronomy')).resolves.toBe(true);
    // Public, but its only question cannot be graded
    await expect(database.hasQuickPracticeQuestions('Botany')).resolves.toBe(false);
    // Private questions do not count
    await inspector.execute("UPDATE tests SET is_public = 0 WHERE id = 'anatomy-public'");
    await expect(database.hasQuickPracticeQuestions('Anatomy')).resolves.toBe(false);
    await inspector.execute("UPDATE tests SET is_public = 1 WHERE id = 'anatomy-public'");
  });

  test('reads back the questions a user has answered, and only theirs', async () => {
    await inspector.batch([
      {
        sql: `INSERT INTO test_results
                (id, test_id, user_id, score, total_points, percentage, correct_answers, total_questions, time_spent, answers_json)
              VALUES ('r-1', 'anatomy-public', 'student', 1, 2, 50, 1, 2, 60, '[{"questionId":"pub-1","answer":"Skin"},{"questionId":"pub-2","answer":"A"}]'),
                     ('r-2', 'anatomy-public', 'other', 0, 1, 0, 0, 1, 60, '[{"questionId":"astro-1","answer":"x"}]'),
                     ('r-3', 'anatomy-public', 'student', 0, 1, 0, 0, 1, 60, NULL)`,
        args: [],
      },
    ], 'write');

    await expect(database.getAnsweredQuestionIds('student')).resolves.toEqual(new Set(['pub-1', 'pub-2']));
    await expect(database.getAnsweredQuestionIds('other')).resolves.toEqual(new Set(['astro-1']));
    await expect(database.getAnsweredQuestionIds('nobody')).resolves.toEqual(new Set());
  });

  test('finds public questions by id with the topic of the test they belong to, and no others', async () => {
    // priv-1 is a private test's question, named the way a forged quick-practice attempt would name it
    const found = await database.getQuestionsWithTopicByIds(['pub-2', 'astro-1', 'pub-2', 'missing', 'priv-1']);

    expect(Array.from(found.keys()).sort()).toEqual(['astro-1', 'pub-2']);
    expect(found.get('pub-2')).toEqual({
      topic: 'Anatomy',
      question: expect.objectContaining({ id: 'pub-2', options: ['Lung', 'Heart'], correctAnswer: 'B' }),
    });
    expect(found.get('astro-1')?.topic).toBe('Astronomy');

    // A test made private since the attempt: its questions are not read back either
    await inspector.execute("UPDATE tests SET is_public = 0 WHERE id = 'astro-public'");
    await expect(database.getQuestionsWithTopicByIds(['astro-1'])).resolves.toEqual(new Map());
    await inspector.execute("UPDATE tests SET is_public = 1 WHERE id = 'astro-public'");

    await expect(database.getQuestionsWithTopicByIds([])).resolves.toEqual(new Map());
  });
});
