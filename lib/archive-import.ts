/**
 * One archived exam (a PDF from the scioly.org Test Archive) as a test the
 * library can store, serve, and grade.
 *
 * Used by scripts/import-archive-pdfs.js and tested offline: the caller hands
 * in the parser's items, so nothing here downloads or calls a model.
 *
 * Two pipelines meet here and they do not speak the same shape. The PDF
 * parser (lib/pdf-parser-pipeline.ts, page images) returns `questionText`,
 * `questionType`, and `subtopic`; normalizeParsedQuestions() was written for
 * the text-import route, whose model answers with `question`, `type`, and
 * `category`. parserItemsToQuestions() is the one place that translates.
 * Fed the parser's shape directly, the normalizer stores an empty string for
 * every question, which the database accepts.
 */
import { normalizeParsedQuestions } from './question-parser';
import { isValidQuestion, isValidTestPayload, MAX_TITLE } from './test-validation';
import { archiveFileName, divisionLabel, normalizeDivision } from './test-archive';
import { yearsIn } from './scioly-archive-parser';
import { generateId, questionAnswerKey } from './utils';
import { isValidTopic, normalizeTopic } from './topic-utils';
import type { Question, Test } from './types';

export type CompetitionLevel = NonNullable<Test['difficulty']>;

/** One item as lib/pdf-parser-pipeline.ts returns it (its ParsedQuestion). */
export interface ParserItem {
  questionText: string;
  questionType: string;
  correctAnswer: string;
  options?: string[] | null;
  subtopic?: string | null;
}

/** What the archive records for the file (its scraped_tests row). */
export interface ArchiveImportSource {
  topic: string;
  /** Link text from the archive page; usually just "Test". */
  title?: string | null;
  year?: number | null;
  tournament?: string | null;
  division?: string | null;
}

const LEVEL_WORDS: [RegExp, CompetitionLevel][] = [
  [/\bnationals?\b|\bnats\b/i, 'National'],
  [/\bstates?\b/i, 'State'],
  [/\bregionals?\b|\bregions?\b/i, 'Regional'],
  [/\binvitationals?\b|\binvit\b/i, 'Invitational'],
];

/** The competition level a file name or link text names: "PA_2014_state_exam"
 * is a State exam. An underscore does not end a word for \b, so file-name
 * separators become spaces first. Levels are checked in this order, so a
 * name that mentions two keeps the higher one. */
export function levelInText(text: string): CompetitionLevel | undefined {
  const words = text.replace(/[_\-.]+/g, ' ');
  for (const [pattern, level] of LEVEL_WORDS) {
    if (pattern.test(words)) return level;
  }
  return undefined;
}

/** The parser's items as questions the library stores. `defaultCategory` is
 * used where the parser named no subtopic. */
export function parserItemsToQuestions(items: ParserItem[], defaultCategory: string): Question[] {
  return normalizeParsedQuestions(
    items.map((item) => ({
      question: item.questionText ?? '',
      type: item.questionType,
      correctAnswer: item.correctAnswer ?? '',
      options: Array.isArray(item.options) ? item.options : undefined,
      category: item.subtopic?.trim() || defaultCategory,
    })),
    defaultCategory
  );
}

/** The season a file name states, when it states exactly one. */
function seasonInFileName(fileName: string): number | undefined {
  const years = yearsIn(fileName.replace(/[_+]+/g, ' '));
  return years.length === 1 ? years[0] : undefined;
}

/** The season an import will file the exam under: the archive row's, else
 * the one season its file name states. Undefined when neither records a
 * season; callers check this before spending a parse on the file. */
export function archiveImportSeason(source: ArchiveImportSource, fileName: string): number | undefined {
  return source.year ?? seasonInFileName(fileName);
}

export type ArchiveImportRefusal =
  /** Neither the row nor the file name records a season. */
  | 'no-season'
  /** Fewer than MIN_ARCHIVE_QUESTIONS questions with text. */
  | 'too-few-questions'
  /** No question has an answer, so nothing could be scored. */
  | 'no-answers'
  | 'invalid-test';

/** The file is not worth saving as it stands. `refusal` tells a run how to
 * report it and whether trying again could help. */
export class ArchiveImportRefusedError extends Error {
  readonly refusal: ArchiveImportRefusal;

  constructor(refusal: ArchiveImportRefusal, message: string) {
    super(message);
    this.name = 'ArchiveImportRefusedError';
    this.refusal = refusal;
  }
}

/** Fewer questions than this is not a test. */
export const MIN_ARCHIVE_QUESTIONS = 5;

export interface ArchiveTestDraft {
  test: Test;
  /** Competition level the file or its link text records; undefined when
   * neither does (the test then carries the default, and says so). */
  level: CompetitionLevel | undefined;
  /** Questions the score will count; calculateScore() skips the rest. */
  scored: number;
  /** Parser items left out: no text, or over the stored-size limits. */
  dropped: number;
}

/**
 * Assemble the library test for one archived exam from the parser's items.
 *
 * The archive row supplies the event, season, tournament, and division; the
 * file name supplies the title and, where the row has them, the season and
 * the competition level. Throws ArchiveImportRefusedError for a file that
 * should not be saved, each for a reason a later run can act on.
 */
export function buildArchiveTest({
  source,
  fileName,
  items,
  allowUnscored = false,
}: {
  source: ArchiveImportSource;
  fileName: string;
  items: ParserItem[];
  /** Save a test in which nothing can be scored. */
  allowUnscored?: boolean;
}): ArchiveTestDraft {
  const topic = normalizeTopic(source.topic);
  if (!isValidTopic(topic)) {
    throw new ArchiveImportRefusedError(
      'invalid-test',
      `${fileName}: "${source.topic}" is not an event the library covers`
    );
  }

  // tests.year is NOT NULL, and a made-up season would file an old exam with
  // this year's. A file with no season anywhere is left for a metadata pass.
  const season = archiveImportSeason(source, fileName);
  if (season === undefined) {
    throw new ArchiveImportRefusedError(
      'no-season',
      `${fileName}: no season is recorded and the file name names none`
    );
  }

  const questions = parserItemsToQuestions(items, topic).filter((q) => isValidQuestion(q));
  if (questions.length < MIN_ARCHIVE_QUESTIONS) {
    throw new ArchiveImportRefusedError(
      'too-few-questions',
      `${fileName}: ${questions.length} questions with text, fewer than ${MIN_ARCHIVE_QUESTIONS}`
    );
  }

  // The archive keeps the answer key in a separate file, which this import
  // does not read. A test in which nothing can be scored is not saved unless
  // the caller says so; one in which some questions can is saved, and says
  // in its description which ones cannot.
  const scored = questions.filter((q) => questionAnswerKey(q) !== undefined).length;
  if (scored === 0 && !allowUnscored) {
    throw new ArchiveImportRefusedError(
      'no-answers',
      `${fileName}: no question has an answer; the archive keeps the answer key in a separate file`
    );
  }

  const level = levelInText(fileName) ?? levelInText(source.title ?? '');
  const division = normalizeDivision(source.division);

  const fileTitle = archiveFileName({ url: `/w/images/${encodeURIComponent(fileName)}` });
  const title = fileTitle.length > MAX_TITLE ? `${fileTitle.slice(0, MAX_TITLE - 1)}…` : fileTitle;

  // Always "PA 2014" at least, since a season is required above
  const where = [source.tournament?.trim(), String(season)].filter(Boolean).join(' ');
  const scoring =
    scored === questions.length
      ? 'every question can be scored.'
      : `${questions.length - scored} of ${questions.length} questions have no answer and are not scored.`;

  const test: Test = {
    id: generateId(),
    year: season,
    title,
    description:
      `From the scioly.org Test Archive: ${where}, ${topic}` +
      `${division ? ` (${divisionLabel(division)})` : ''}. ` +
      'Answers were read from the exam PDF only; the archive keeps the answer key in a separate file, ' +
      `which this import does not use, so ${scoring}` +
      (level ? '' : ' The competition level is not recorded.'),
    // The default when nothing records a level, the same one the archive's
    // own listing falls back to; the description then says it is a default.
    difficulty: level ?? 'Invitational',
    totalTime: 3600,
    totalPoints: questions.reduce((sum, q) => sum + q.points, 0),
    topic,
    questions,
  };

  if (!isValidTestPayload(test)) {
    throw new ArchiveImportRefusedError(
      'invalid-test',
      `${fileName}: the assembled test does not pass the save validation`
    );
  }

  return { test, level, scored, dropped: items.length - questions.length };
}
