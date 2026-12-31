/**
 * Turns a tournament's test and its separate answer key into questions.
 *
 * Read in two passes, because the two documents together are often longer
 * than one model call can answer: first the test, a few pages at a time,
 * noting the page each question is on; then the key, against the full list of
 * questions. Answers only ever come from the key.
 */
import type { ChatCompletion, ChatCompletionContentPart } from 'openai/resources/chat/completions';
import { computeCostUsd, createChatCompletion, PARSING_MODEL, type CreateChatCompletionOptions } from './openai';
import type { PdfPages } from './pdf-pages';
import { normalizeParsedQuestions } from './question-parser';
import { isValidQuestion } from './test-validation';
import type { Question, QuestionSource } from './types';
import { generateId, questionAnswerKey } from './utils';

export const MAX_TEST_PAGES = 60;
export const MAX_KEY_PAGES = 60;
const TEST_PAGES_PER_CALL = 4;
const KEY_PAGES_PER_CALL = 8;
const PARALLEL_CALLS = 8;
const MIN_QUESTIONS = 5;
/** Below this share of answered questions, the key is probably another test's. */
const MIN_ANSWERED = 1 / 3;
const MAX_OPTIONS = 8;
const MAX_QUESTION_TEXT = 5000;

/** The test cannot be converted as it is; the message is for the student. */
export class ExamRefusedError extends Error {}

export interface ConversionUsage {
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
}

interface FoundQuestion {
  number: string;
  section: string;
  page: number;
  type: string;
  question: string;
  options: string[];
  points: number;
  figure: boolean;
}

/** "Based on the map shown in Figure D", which the model does not always flag. */
const MENTIONS_PICTURE =
  /\b(?:[Ff]igures?|[Ii]mages?|[Dd]iagrams?|[Gg]raphs?|[Mm]aps?|[Cc]harts?|[Pp]hotos?|[Pp]ictures?)\s+(?:[A-Z]?-?\d+|[A-Z]\b|above|below|shown)/;

type Ask = (options: CreateChatCompletionOptions) => Promise<ChatCompletion>;

const QUESTION_PROMPT = `You transcribe Science Olympiad tests from page images. Extract EVERY question on the images you are told to cover, in order, word for word.

Rules:
- One entry per answer a student gives. Never return a question that has lettered or numbered parts as one entry: return each part (a, b, c) as its own entry, with the shared stem in front.
- If questions share a passage, table, scenario or station description, include what is needed to answer in each of them.
- "image" is the label given before the image on which the question starts. Page numbers printed on the test are different; ignore them.
- "number" is the printed number including any part letter ("12", "3b"). "section" is the printed section, part or station heading it is under, or "".
- "type": "multiple-choice" when the choices are printed, otherwise "calculation" or "short-answer".
- "options": the choices exactly as printed, each starting with its letter, like "A) text". Use [] when none are printed.
- "needsPicture": true only when the question cannot be answered without a picture, diagram, graph or map.
- "points": the printed point value, or 1.
- Never answer a question or add anything that is not printed. Leave out instructions, cover pages, name lines, answer blanks and answer sheets.

Return JSON: {"questions":[{"number":"1","section":"","image":2,"type":"multiple-choice","question":"...","options":["A) ..."],"points":1,"needsPicture":false}]}`;

const ANSWER_PROMPT = `You match a Science Olympiad answer key to a list of questions.

You get the questions as JSON and page images of the key. For each question whose answer is on these pages, return its "id" and the answer given by the key.

Rules:
- Match by section and printed number, and check that the answer fits the question. Numbers can restart in each section.
- For multiple choice, "answer" is only the letter or letters the key marks, like "B" or "A, C". When the key also prints the choices, copy the marked one into "choice", without its letter: the key may letter its choices differently.
- Otherwise copy the key's answer, including sample answers and what it accepts. Leave out points and scoring notes. If one listed question covers several parts of the key, give the answers of all of them.
- The key may be the test itself with the answers marked, circled, highlighted or written in.
- Never work an answer out yourself. If the key does not show it on these pages, or you cannot tell which question an answer belongs to, leave the question out. Never give one question the answer of its neighbour.

Return JSON: {"answers":[{"id":1,"answer":"B","choice":"Venus"}]}`;

/** Runs the jobs a few at a time and keeps their order. */
async function inParallel<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL_CALLS, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index]);
      }
    })
  );
  return results;
}

function pageRanges(count: number, size: number): [first: number, last: number][] {
  const ranges: [number, number][] = [];
  for (let first = 1; first <= count; first += size) ranges.push([first, Math.min(first + size - 1, count)]);
  return ranges;
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';

/** Printed letter of an option: "B) Venus" is b. */
const labelOf = (option: string) => /^\(?([a-z])[).:\]]/i.exec(option.trim())?.[1].toLowerCase();
const NOT_WORDS = new RegExp('[^\\p{L}\\p{N}]+', 'gu');
/** For comparing text two calls read from the same or a similar print. */
const plain = (value: string) =>
  value.replace(/^\s*\(?[a-z][).:\]]\s*/i, '').toLowerCase().replace(NOT_WORDS, ' ').trim();

/** A question at a page break can be returned by the calls on both sides. */
function withoutRepeats(found: FoundQuestion[]): FoundQuestion[] {
  return found.filter((item, index) => {
    const text = plain(item.question);
    return !found
      .slice(Math.max(0, index - 40), index)
      .some(
        (earlier) => earlier.number === item.number && item.page - earlier.page <= 1 && plain(earlier.question) === text
      );
  });
}

/** One question with its key, in the shape the question normalizer reads. */
export function toRawQuestion(
  found: FoundQuestion,
  { answer, choice = '' }: { answer: string; choice?: string },
  event: string
): Record<string, unknown> {
  const raw = {
    question: found.question,
    type: found.type,
    options: found.options,
    correctAnswer: answer,
    points: found.points,
    category: (found.section || event).slice(0, 80),
  };
  if (found.type !== 'multiple-choice' || found.options.length === 0) {
    return { ...raw, type: found.type === 'multiple-choice' ? 'short-answer' : found.type, options: [] };
  }

  const marked = choice ? found.options.filter((option) => plain(option) === plain(choice)) : [];
  if (marked.length === 1 && found.options.length <= MAX_OPTIONS) return { ...raw, correctAnswer: marked[0] };

  const labels = found.options.map((option, index) => labelOf(option) ?? String.fromCharCode(97 + index));
  const letters = answer.toLowerCase().split(/[\s,;&/.()]+|\band\b/).filter(Boolean);
  const chosen = letters.map((letter) => labels.indexOf(letter));
  const allLetters = letters.length > 0 && chosen.every((index) => index >= 0);

  // The answer buttons take one choice from a short list. Anything else is
  // typed, with the choices kept in the question.
  if (found.options.length > MAX_OPTIONS || (allLetters && new Set(chosen).size > 1)) {
    return {
      ...raw,
      type: 'short-answer',
      question: `${found.question}\n\n${found.options.join('\n')}`,
      options: [],
      correctAnswer: allLetters ? letters.map((letter) => letter.toUpperCase()).join(', ') : answer,
    };
  }
  if (allLetters) return { ...raw, correctAnswer: found.options[chosen[0]] };
  // A key that says "T" for the choice "True"
  if (/^[tf]$/i.test(answer)) {
    const word = answer.toLowerCase() === 't' ? /\btrue\b/i : /\bfalse\b/i;
    return { ...raw, correctAnswer: found.options.find((option) => word.test(option)) ?? '' };
  }
  return raw;
}

export async function convertExam({
  test,
  key,
  event,
  source,
  usage,
  ask = createChatCompletion,
}: {
  test: PdfPages;
  key: PdfPages;
  event: string;
  source: Pick<QuestionSource, 'file' | 'images'>;
  /** Added to as calls are made, so a failed conversion's cost is known too. */
  usage: ConversionUsage;
  ask?: Ask;
}): Promise<{ questions: Question[]; scored: number }> {
  if (test.count > MAX_TEST_PAGES || key.count > MAX_KEY_PAGES) {
    throw new ExamRefusedError(
      `This test is too long to take online: the test has ${test.count} pages and the key ${key.count}, and the limit is ${MAX_TEST_PAGES}.`
    );
  }

  /** Items under `field`, or null when the answer did not fit in one call. */
  const askForList = async (
    system: string,
    content: ChatCompletionContentPart[],
    field: string
  ): Promise<Record<string, unknown>[] | null> => {
    for (let attempt = 1; ; attempt++) {
      const response = await ask({
        model: PARSING_MODEL,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content },
        ],
        maxCompletionTokens: 16000,
        reasoningEffort: 'low',
        responseFormatJson: true,
      });
      usage.promptTokens += response.usage?.prompt_tokens ?? 0;
      usage.completionTokens += response.usage?.completion_tokens ?? 0;
      usage.costUsd += computeCostUsd(response.usage, { model: PARSING_MODEL });
      const choice = response.choices[0];
      if (choice?.finish_reason === 'length') return null;
      try {
        const list = JSON.parse(choice?.message?.content ?? '')[field];
        if (Array.isArray(list)) return list.filter((item) => item && typeof item === 'object');
      } catch {
        // Not JSON; asked once more below
      }
      if (attempt === 2) throw new Error(`The model returned no "${field}" list`);
    }
  };

  // Labelled by position: a page number would be confused with the printed one
  const images = async (pages: PdfPages, first: number, last: number) => {
    const content: ChatCompletionContentPart[] = [];
    for (let page = first; page <= last; page++) {
      const image = await pages.render(page);
      content.push(
        { type: 'text', text: `Image ${page - first + 1}:` },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${image.toString('base64')}`, detail: 'high' } }
      );
    }
    return content;
  };

  const readQuestions = async ([first, last]: [number, number]): Promise<FoundQuestion[]> => {
    // The page after the range lets a question that runs over be finished
    const lookahead = Math.min(last + 1, test.count);
    const items = await askForList(
      QUESTION_PROMPT,
      [
        {
          type: 'text',
          text:
            `Event: ${event}. Cover images 1 to ${last - first + 1}.` +
            (lookahead > last
              ? ` Image ${lookahead - first + 1} is only there to finish a question that starts earlier; leave out questions that start on it.`
              : ''),
        },
        ...(await images(test, first, lookahead)),
      ],
      'questions'
    );
    if (!items) {
      if (first === last) throw new Error(`Page ${first} has more questions than one call can return`);
      const middle = Math.floor((first + last) / 2);
      return [...(await readQuestions([first, middle])), ...(await readQuestions([middle + 1, last]))];
    }
    return items
      .map((item) => ({
        number: text(item.number),
        section: text(item.section),
        page: Number.isInteger(item.image) && Number(item.image) > 0 ? first + (item.image as number) - 1 : first,
        type: text(item.type),
        // The points are shown on their own
        question: text(item.question)
          .replace(/^\[\d+(?:\.\d+)?\s*(?:pts?\.?|points?)?\]\s*/i, '')
          .slice(0, MAX_QUESTION_TEXT),
        options: Array.isArray(item.options) ? item.options.map(text).filter(Boolean) : [],
        points: Number(item.points) > 0 ? Number(item.points) : 1,
        figure: item.needsPicture === true || MENTIONS_PICTURE.test(text(item.question)),
      }))
      .filter((item) => item.question && item.page >= first && item.page <= last);
  };

  const found = withoutRepeats(
    (await inParallel(pageRanges(test.count, TEST_PAGES_PER_CALL), readQuestions)).flat()
  );
  if (found.length < MIN_QUESTIONS) {
    throw new ExamRefusedError('No set of questions could be read from this file, so it cannot be taken online.');
  }

  const answers = new Map<number, { answer: string; choice: string }>();
  /** The questions the key has not answered yet. */
  const unanswered = () =>
    found.map((item, index) => ({
      id: index + 1,
      section: item.section || undefined,
      number: item.number,
      question: item.question.slice(0, 240),
      options: item.type === 'multiple-choice' ? item.options.map((option) => option.slice(0, 60)) : undefined,
    })).filter((item) => !answers.has(item.id));

  const readAnswers = async (list: string, [first, last]: [number, number]): Promise<Record<string, unknown>[]> => {
    const items = await askForList(
      ANSWER_PROMPT,
      [
        { type: 'text', text: `Event: ${event}. Questions:\n${list}\n\nKey, part ${first} to ${last} of ${key.count} pages:` },
        ...(await images(key, first, last)),
      ],
      'answers'
    );
    if (items) return items;
    if (first === last) throw new Error(`Page ${first} of the key has more answers than one call can return`);
    const middle = Math.floor((first + last) / 2);
    return [...(await readAnswers(list, [first, middle])), ...(await readAnswers(list, [middle + 1, last]))];
  };
  // Long answers are sometimes passed over; what is left is looked for once
  // more. A key that answered nothing belongs to something else.
  for (let look = 1; look <= 2; look++) {
    const left = unanswered();
    if (look === 2 && (left.length < 3 || answers.size === 0)) break;
    const list = JSON.stringify(left);
    const items = await inParallel(pageRanges(key.count, KEY_PAGES_PER_CALL), (range) => readAnswers(list, range));
    for (const item of items.flat()) {
      const id = Number(item.id);
      const answer = text(item.answer).slice(0, MAX_QUESTION_TEXT);
      if (answer && !answers.has(id)) answers.set(id, { answer, choice: text(item.choice) });
    }
  }

  const questions = normalizeParsedQuestions(
    found.map((item, index) => toRawQuestion(item, answers.get(index + 1) ?? { answer: '' }, event)),
    event
  )
    .map((question, index) => ({
      ...question,
      source: {
        ...source,
        page: found[index].page,
        pages: test.count,
        ...(found[index].figure ? { figure: true } : {}),
      },
    }))
    .filter((question) => isValidQuestion(question));

  const scored = questions.filter((question) => questionAnswerKey(question) !== undefined).length;
  if (questions.length < MIN_QUESTIONS || scored < questions.length * MIN_ANSWERED) {
    throw new ExamRefusedError(
      `The answer key could be matched to only ${scored} of ${questions.length} questions, so this test cannot be scored online.`
    );
  }
  return { questions, scored };
}

/** The same questions with ids of their own, for another student's copy. */
export function copyQuestions(questions: Question[]): Question[] {
  return questions.map((question) => ({ ...question, id: generateId() }));
}
