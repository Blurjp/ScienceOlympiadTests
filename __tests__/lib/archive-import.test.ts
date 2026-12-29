/**
 * Tests for lib/archive-import.ts: an archived exam's parsed items as a test
 * the library can store and grade, and what reaches the database from it.
 *
 * The PDF parser is never called. The items have the shape the parser
 * returns (lib/pdf-parser-pipeline.ts), which is not the shape the
 * text-import route's normalizer reads; fed to it directly, every question
 * was stored as an empty string. So the first thing checked here is the
 * question text that reaches the INSERT.
 */
jest.mock('@libsql/client', () => {
  // What saveTest() uses when it opens a transaction
  const transaction = {
    execute: jest.fn().mockResolvedValue({ rows: [] }),
    batch: jest.fn().mockResolvedValue([]),
    commit: jest.fn().mockResolvedValue(undefined),
    close: jest.fn(),
  };
  const mockClient = {
    execute: jest.fn().mockResolvedValue({ rows: [] }),
    batch: jest.fn().mockResolvedValue([]),
    transaction: jest.fn().mockResolvedValue(transaction),
  };
  return { createClient: jest.fn(() => mockClient) };
});

import { createClient } from '@libsql/client';
import {
  MIN_ARCHIVE_QUESTIONS,
  ArchiveImportRefusedError,
  archiveImportSeason,
  buildArchiveTest,
  levelInText,
  parserItemsToQuestions,
  type ArchiveImportRefusal,
  type ParserItem,
} from '@/lib/archive-import';
import { markScrapedTestImported, recordScrapedTestImportError, saveTest } from '@/lib/database';
import { isValidTestPayload } from '@/lib/test-validation';

// The factory hands every createClient() call the same client object, which
// is the one lib/database.ts caches on first use.
function getMockClient() {
  return (createClient as unknown as () => {
    execute: jest.Mock;
    batch: jest.Mock;
    transaction: jest.Mock;
  })();
}

interface Statement {
  sql: string;
  args: unknown[];
}

function executedSql(): Statement[] {
  return getMockClient().execute.mock.calls.map(([statement]) =>
    typeof statement === 'string' ? { sql: statement, args: [] } : (statement as Statement)
  );
}

/** What parseQuestionsFromPDF() returns for a five-question exam. The last
 * item is a diagram question whose answer lives in the separate key file. */
const PARSER_ITEMS: ParserItem[] = [
  {
    questionText: 'Which planet has the most eccentric orbit?',
    questionType: 'multiple-choice',
    correctAnswer: 'B) Mercury',
    options: ['A) Venus', 'B) Mercury', 'C) Mars'],
    subtopic: ' Orbital mechanics ',
  },
  {
    questionText: 'Define perihelion.',
    questionType: 'short-answer',
    correctAnswer: 'The point of an orbit closest to the Sun',
  },
  {
    questionText: 'Compute the escape velocity of Earth.',
    questionType: 'calculation',
    correctAnswer: '11.2 km/s',
    subtopic: 'Gravity',
  },
  {
    questionText: 'Name the largest mare on the Moon.',
    questionType: 'short-answer',
    correctAnswer: 'Oceanus Procellarum',
    subtopic: 'Surfaces',
  },
  { questionText: 'Label the crater marked X on the image.', questionType: 'diagram', correctAnswer: '' },
];

/** The scraped_tests row for PA_2014_state_exam_questions.pdf. */
const ROW = { topic: 'Astronomy', title: 'Test', year: 2014, tournament: 'PA', division: 'C' };
const FILE = 'PA_2014_state_exam_questions.pdf';

function build(overrides: Partial<Parameters<typeof buildArchiveTest>[0]> = {}) {
  return buildArchiveTest({ source: ROW, fileName: FILE, items: PARSER_ITEMS, ...overrides });
}

/** The refusal a build throws, failing the test if it saves instead. */
function refusalOf(buildAttempt: () => unknown): ArchiveImportRefusal {
  try {
    buildAttempt();
  } catch (error) {
    if (error instanceof ArchiveImportRefusedError) return error.refusal;
    throw error;
  }
  throw new Error('expected the file to be refused, but it was built');
}

describe('levelInText', () => {
  test('reads the level out of a file name, whatever its separators', () => {
    expect(levelInText('PA_2014_state_exam_questions.pdf')).toBe('State');
    expect(levelInText('Anatomy_Division_B_Exam-_Regionals.pdf')).toBe('Regional');
    expect(levelInText('2023-2024_MIT_Invitational_Thermo_Test.pdf')).toBe('Invitational');
    expect(levelInText('Disease_Detectives_C_National_Test_Answers_2009.pdf')).toBe('National');
    expect(levelInText('SO_2018_Nats_Exam.pdf')).toBe('National');
  });

  test('reads it out of link text too, and returns undefined when nothing names one', () => {
    expect(levelInText('State Test')).toBe('State');
    expect(levelInText('Test')).toBeUndefined();
    expect(levelInText('Anatomy_Test,_Div_B_(Kenston_2018).pdf')).toBeUndefined();
  });
});

describe('parserItemsToQuestions', () => {
  test('carries each item\'s text, type, options, and answer across', () => {
    const [choice, short, calculation] = parserItemsToQuestions(PARSER_ITEMS, 'Astronomy');

    expect(choice).toMatchObject({
      type: 'multiple-choice',
      question: 'Which planet has the most eccentric orbit?',
      options: ['A) Venus', 'B) Mercury', 'C) Mars'],
      correctAnswer: 'B) Mercury',
      category: 'Orbital mechanics',
    });
    expect(short).toMatchObject({ type: 'short-answer', question: 'Define perihelion.' });
    expect(calculation).toMatchObject({ type: 'calculation', category: 'Gravity' });
    expect(choice.id).not.toBe(calculation.id);
  });

  test('uses the event where the parser named no subtopic', () => {
    const [, short] = parserItemsToQuestions(PARSER_ITEMS, 'Astronomy');
    expect(short.category).toBe('Astronomy');
  });
});

describe('buildArchiveTest', () => {
  test('stores every parser question with its text and type', () => {
    const draft = build();

    // The regression this guards: the parser's shape fed to the normalizer
    // unchecked produced empty text and nothing but short-answer items.
    expect(draft.test.questions.map((q) => q.question)).toEqual(PARSER_ITEMS.map((i) => i.questionText));
    expect(draft.test.questions.map((q) => q.type)).toEqual([
      'multiple-choice',
      'short-answer',
      'calculation',
      'short-answer',
      'diagram',
    ]);
    expect(draft.dropped).toBe(0);
    expect(isValidTestPayload(draft.test)).toBe(true);
  });

  test('takes season, tournament, division, and event from the row; title and level from the file name', () => {
    const draft = build();

    expect(draft.test).toMatchObject({
      year: 2014,
      topic: 'Astronomy',
      title: 'PA 2014 state exam questions',
      difficulty: 'State',
    });
    expect(draft.level).toBe('State');
    // The link text is "Test"; the level is in the file name
    expect(draft.test.description).toContain('From the scioly.org Test Archive: PA 2014, Astronomy (Division C).');
  });

  test('reads the season off the file name when the row has none', () => {
    const draft = build({ source: { ...ROW, year: null } });
    expect(draft.test.year).toBe(2014);
  });

  test('refuses a file with no season anywhere rather than filing it under the current year', () => {
    expect(refusalOf(() => build({ source: { ...ROW, year: null }, fileName: 'Astronomy_exam.pdf' }))).toBe('no-season');
    // Known before any parse is paid for
    expect(archiveImportSeason({ ...ROW, year: null }, 'Astronomy_exam.pdf')).toBeUndefined();
    expect(archiveImportSeason({ ...ROW, year: null }, FILE)).toBe(2014);
    // The row's season wins over the file name's
    expect(archiveImportSeason({ ...ROW, year: 2015 }, FILE)).toBe(2015);
  });

  test('a file name with two seasons of its own is no season either', () => {
    expect(
      refusalOf(() => build({ source: { ...ROW, year: null }, fileName: 'Astronomy_2013_and_2014_exam.pdf' }))
    ).toBe('no-season');
  });

  test('says in the description when the competition level is not recorded', () => {
    const draft = build({ fileName: 'Kenston_2018_test.pdf' });

    expect(draft.level).toBeUndefined();
    expect(draft.test.difficulty).toBe('Invitational');
    expect(draft.test.description).toContain('The competition level is not recorded.');
  });

  test('a row without a tournament or division describes the exam by season and event alone', () => {
    const draft = build({ source: { ...ROW, tournament: null, division: null } });

    expect(draft.test.description).toContain('From the scioly.org Test Archive: 2014, Astronomy. ');
  });

  test('counts the questions that cannot be scored and says so', () => {
    const draft = build();

    expect(draft.scored).toBe(4);
    expect(draft.test.description).toContain(
      'the archive keeps the answer key in a separate file, which this import does not use, so 1 of 5 questions have no answer and are not scored.'
    );
  });

  test('says so too when every question can be scored', () => {
    const draft = build({
      items: PARSER_ITEMS.map((item) => ({ ...item, correctAnswer: item.correctAnswer || 'Hale' })),
    });

    expect(draft.scored).toBe(5);
    expect(draft.test.description).toContain('so every question can be scored.');
  });

  test('refuses a file in which nothing can be scored, unless told to save it', () => {
    const unscored = PARSER_ITEMS.map((item) => ({ ...item, correctAnswer: '' }));

    expect(refusalOf(() => build({ items: unscored }))).toBe('no-answers');

    const saved = build({ items: unscored, allowUnscored: true });
    expect(saved.scored).toBe(0);
    expect(saved.test.description).toContain('so 5 of 5 questions have no answer and are not scored.');
  });

  test('refuses a file with too few questions with text', () => {
    const four = PARSER_ITEMS.slice(0, MIN_ARCHIVE_QUESTIONS - 1);

    expect(refusalOf(() => build({ items: four }))).toBe('too-few-questions');
  });

  test('leaves out items with no text or over the stored-size limits, and counts them', () => {
    const draft = build({
      items: [
        ...PARSER_ITEMS,
        // A parser item missing every field is not a question
        ({ questionType: 'short-answer', correctAnswer: null, options: null, subtopic: null } as unknown as ParserItem),
        { questionText: 'x'.repeat(5001), questionType: 'short-answer', correctAnswer: 'Too long' },
      ],
    });

    expect(draft.test.questions).toHaveLength(5);
    expect(draft.dropped).toBe(2);
  });

  test('refuses an event the library does not cover', () => {
    expect(refusalOf(() => build({ source: { ...ROW, topic: 'Competitive Napping' } }))).toBe('invalid-test');
  });

  test('a title over the stored limit is trimmed, not refused', () => {
    const draft = build({ fileName: `${'Very_'.repeat(80)}2014_state_test.pdf` });
    expect(draft.test.title.length).toBe(300);
  });
});

describe('what reaches the database from a parsed exam', () => {
  test('saveTest writes every question with its text, and the archive row is then linked to the test', async () => {
    const client = getMockClient();
    const draft = build();
    const sourceUrl = 'https://scioly.org/w/images/a/ab/PA_2014_state_exam_questions.pdf';

    // The importer's own calls, with the arguments it passes
    await saveTest(draft.test, sourceUrl, undefined, 'user-1', false, { isAdmin: true });
    await markScrapedTestImported(42, draft.test.id, draft.test.questions.length);

    const transaction = await client.transaction.mock.results[0].value;
    const statements: Statement[] = transaction.batch.mock.calls[0][0];

    const questionInserts = statements.filter((s) => s.sql.startsWith('INSERT INTO questions'));
    expect(questionInserts).toHaveLength(5);
    questionInserts.forEach((statement, index) => {
      const [id, testId, type, text, answer, points, category, order] = statement.args;
      const question = draft.test.questions[index];
      expect([id, testId, type, text, answer, points, category, order]).toEqual([
        question.id,
        draft.test.id,
        question.type,
        question.question,
        question.correctAnswer,
        question.points,
        question.category,
        index,
      ]);
      expect(text).not.toBe('');
    });
    expect(statements.filter((s) => s.sql.startsWith('INSERT INTO question_options'))).toHaveLength(3);

    const testInsert = statements[0];
    // (id, user_id, year, title, description, difficulty, total_time, total_points, topic, region, source_url, pdf_path, is_public)
    expect(testInsert.args[0]).toBe(draft.test.id);
    expect(testInsert.args[1]).toBe('user-1');
    expect(testInsert.args[2]).toBe(2014);
    expect(testInsert.args[3]).toBe('PA 2014 state exam questions');
    // State maps to the database's Medium
    expect(testInsert.args[5]).toBe('Medium');
    expect(testInsert.args[8]).toBe('Astronomy');
    expect(testInsert.args[10]).toBe(sourceUrl);
    // Private until published
    expect(testInsert.args[12]).toBe(0);

    // The link is one statement with the parsed state, so they cannot diverge
    const link = executedSql().find((s) => s.sql.includes('imported_test_id = ?'));
    expect(link?.sql).toContain('parsed = 1');
    expect(link?.sql).toContain('import_error = NULL');
    expect(link?.args).toEqual([5, draft.test.id, 42]);
  });

  test('a file that was not saved records why, within a bounded length', async () => {
    await recordScrapedTestImportError(42, 'x'.repeat(600));

    const record = executedSql().find((s) => s.sql.includes('import_error = ?'));
    expect(record?.args[0]).toBe('x'.repeat(500));
    expect(record?.args[1]).toBe(42);
  });
});
