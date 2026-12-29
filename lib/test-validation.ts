import type { Question, Test } from './types';

/**
 * Shape checks for a test a client sends to the server. Every field that
 * reaches SQL or the PDF renderer is type- and size-checked here, so a
 * malformed payload is rejected with a 400 instead of surfacing as a generic
 * 500 from the database or the renderer.
 */

const MAX_QUESTIONS = 500;
const MAX_OPTIONS = 8;
const MAX_ID = 200;
/** Longest title a saved test may carry (the archive importer trims to it). */
export const MAX_TITLE = 300;
const MAX_TEXT = 5000;
const MAX_OPTION_TEXT = 4000;

const QUESTION_TYPES: ReadonlyArray<Question['type']> = [
  'multiple-choice',
  'short-answer',
  'calculation',
  'diagram',
];

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

const isNonNegativeNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Whether one question can be stored and served as sent. Exported for the
 * archive importer, which drops the few items a model returns over the size
 * limits instead of refusing the whole exam. */
export function isValidQuestion(question: unknown): question is Question {
  if (!question || typeof question !== 'object') return false;
  const candidate = question as Partial<Question>;
  if (!isText(candidate.id, MAX_ID) || !isText(candidate.question, MAX_TEXT)) return false;
  if (typeof candidate.correctAnswer !== 'string' || candidate.correctAnswer.length > MAX_TEXT) {
    return false;
  }
  if (candidate.type === undefined || !QUESTION_TYPES.includes(candidate.type)) return false;
  if (!(typeof candidate.points === 'number' && Number.isFinite(candidate.points) && candidate.points > 0)) {
    return false;
  }
  if (typeof candidate.category !== 'string' || candidate.category.length > MAX_TITLE) return false;

  if (candidate.options !== undefined) {
    if (!Array.isArray(candidate.options) || candidate.options.length === 0) return false;
    if (candidate.options.length > MAX_OPTIONS) return false;
    if (candidate.options.some((option) => typeof option !== 'string' || option.length > MAX_OPTION_TEXT)) {
      return false;
    }
  }
  return true;
}

export function isValidTestPayload(test: unknown): test is Test {
  if (!test || typeof test !== 'object') return false;
  const candidate = test as Partial<Test>;

  if (!isText(candidate.id, MAX_ID) || !isText(candidate.title, MAX_TITLE)) return false;
  if (typeof candidate.description !== 'string') return false;
  if (!Number.isInteger(candidate.year)) return false;
  if (!isNonNegativeNumber(candidate.totalTime) || !isNonNegativeNumber(candidate.totalPoints)) {
    return false;
  }
  if (!isText(candidate.topic, MAX_TITLE) || typeof candidate.difficulty !== 'string') return false;
  if (!Array.isArray(candidate.questions) || candidate.questions.length === 0) return false;
  if (candidate.questions.length > MAX_QUESTIONS) return false;

  return candidate.questions.every(isValidQuestion);
}
