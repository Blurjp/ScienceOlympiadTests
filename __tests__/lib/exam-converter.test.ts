import { convertExam, copyQuestions, ExamRefusedError, toRawQuestion } from '@/lib/exam-converter';
import type { CreateChatCompletionOptions } from '@/lib/openai';
import type { PdfPages } from '@/lib/pdf-pages';
import { normalizeParsedQuestions } from '@/lib/question-parser';

const pdf = (count: number): PdfPages => ({
  count,
  render: async (page) => Buffer.from(`page ${page}`),
  close: async () => undefined,
});

/** Page numbers of the images in a request. */
const pagesOf = (options: CreateChatCompletionOptions) =>
  (options.messages[1].content as any[])
    .filter((part) => part.type === 'image_url')
    .map((part) => Number(Buffer.from(part.image_url.url.split(',')[1], 'base64').toString().slice(5)));
const isKeyCall = (options: CreateChatCompletionOptions) =>
  String(options.messages[0].content).startsWith('You match');
const reply = (body: unknown, finish_reason = 'stop') =>
  ({
    choices: [{ finish_reason, message: { content: typeof body === 'string' ? body : JSON.stringify(body) } }],
    usage: { prompt_tokens: 1000, completion_tokens: 100 },
  }) as any;

const mc = (number: number, image = 1, extra = {}) => ({
  number: String(number),
  image,
  type: 'multiple-choice',
  question: `Question ${number}?`,
  options: ['A) Mars', 'B) Venus', 'C) Earth'],
  points: 2,
  ...extra,
});
const listOf = (options: CreateChatCompletionOptions) =>
  JSON.parse(/Questions:\n(.*)\n/.exec((options.messages[1].content as any[])[0].text)![1]) as { id: number }[];
const answerAll = (options: CreateChatCompletionOptions) =>
  reply({ answers: listOf(options).map(({ id }) => ({ id, answer: 'B' })) });

let usage = { promptTokens: 0, completionTokens: 0, costUsd: 0 };
beforeEach(() => {
  usage = { promptTokens: 0, completionTokens: 0, costUsd: 0 };
});
const convert = (ask: (options: CreateChatCompletionOptions) => Promise<any>, test = pdf(2), key = pdf(1)) =>
  convertExam({ test, key, event: 'Astronomy', source: { file: 'f1' }, usage, ask });

describe('convertExam', () => {
  test('reads questions from the test and answers from the key', async () => {
    const { questions, scored } = await convert(async (options) =>
      isKeyCall(options)
        ? answerAll(options)
        : reply({ questions: [1, 2, 3, 4, 5].map((n) => mc(n, n > 3 ? 2 : 1, { needsPicture: n === 5 })) })
    );
    expect(questions).toHaveLength(5);
    expect(scored).toBe(5);
    expect(questions[0]).toMatchObject({ correctAnswer: 'B) Venus', points: 2, source: { file: 'f1', page: 1, pages: 2 } });
    expect(questions[4].source).toMatchObject({ page: 2, figure: true });
    expect(usage.costUsd).toBeGreaterThan(0);
  });

  test('a long test is read in pieces, and a question at a break is kept once', async () => {
    const seen: number[][] = [];
    const { questions } = await convert(async (options) => {
      if (isKeyCall(options)) return answerAll(options);
      const pages = pagesOf(options);
      seen.push(pages);
      // Each call returns its first page's questions, and the first one from
      // the page it was only shown for context, under the wrong image
      return reply({
        questions: [
          mc(pages[0] * 10),
          mc(pages[0] * 10 + 1, 1, { question: '[2 pts] See Figure A' }),
          ...(pages.length === 5 ? [mc(pages[4] * 10, 4), mc(99, 5)] : []),
        ],
      });
    }, pdf(10));
    expect(seen.sort((a, b) => a[0] - b[0])).toEqual([[1, 2, 3, 4, 5], [5, 6, 7, 8, 9], [9, 10]]);
    expect(questions.map((q) => q.question)).toEqual([
      'Question 10?',
      'See Figure A',
      'Question 50?',
      'See Figure A',
      'Question 90?',
      'See Figure A',
    ]);
    expect(questions.map((q) => q.source?.page)).toEqual([1, 1, 4, 5, 8, 9]);
    expect(questions[1].source?.figure).toBe(true);
  });

  test('pages with too much for one call are split', async () => {
    const { questions } = await convert(async (options) => {
      if (isKeyCall(options)) return answerAll(options);
      const pages = pagesOf(options);
      if (pages.length > 2) return reply('', 'length');
      return reply({ questions: [1, 2, 3].map((n) => mc(pages[0] * 10 + n)) });
    }, pdf(3));
    expect(questions).toHaveLength(9);
  });

  test('questions the key passed over are looked for once more', async () => {
    const asked: number[] = [];
    const { scored } = await convert(async (options) => {
      if (!isKeyCall(options)) return reply({ questions: [1, 2, 3, 4, 5, 6].map((n) => mc(n)) });
      const list = listOf(options);
      asked.push(list.length);
      return reply({ answers: (asked.length === 1 ? list.slice(0, 2) : list).map(({ id }) => ({ id, answer: 'A' })) });
    });
    expect(asked).toEqual([6, 4]);
    expect(scored).toBe(6);
  });

  test('a reply that is not JSON is asked for again, then fails', async () => {
    const ask = jest.fn(async () => reply('sorry'));
    await expect(convert(ask)).rejects.toThrow('no "questions" list');
    expect(ask).toHaveBeenCalledTimes(2);
  });

  test('refuses a key of another test, a file without questions and a very long test', async () => {
    const questions = [1, 2, 3, 4, 5, 6].map((n) => mc(n));
    const refusal = async (promise: Promise<unknown>) => {
      const error = await promise.catch((e) => e);
      expect(error).toBeInstanceOf(ExamRefusedError);
      return error as ExamRefusedError;
    };
    const other = await refusal(
      convert(async (o) => (isKeyCall(o) ? reply({ answers: [{ id: 1, answer: 'A' }] }) : reply({ questions })))
    );
    expect(other.message).toContain('only 1 of 6');
    expect(usage.promptTokens).toBeGreaterThan(0);
    await refusal(convert(async () => reply({ questions: [mc(1)] })));
    const ask = jest.fn();
    await refusal(convert(ask, pdf(61)));
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('toRawQuestion', () => {
  const found = {
    number: '1',
    section: '',
    page: 1,
    type: 'multiple-choice',
    question: 'Which?',
    options: ['a. Mars', 'b. Venus', 'c. Earth'],
    points: 1,
    figure: false,
  };
  const key = (answer: string, extra = {}, choice?: string) =>
    normalizeParsedQuestions([toRawQuestion({ ...found, ...extra }, { answer, choice }, 'Astronomy')])[0];

  test('a key that letters its choices differently is matched by text', () => {
    expect(key('Y', {}, 'Earth').correctAnswer).toBe('c. Earth');
    expect(key('A', {}, 'C) Earth').correctAnswer).toBe('c. Earth');
    expect(key('Y').correctAnswer).toBe('');
  });

  test('several right choices become a typed answer that shows the choices', () => {
    expect(key('A and C')).toMatchObject({ type: 'short-answer', correctAnswer: 'A, C', options: undefined });
    expect(key('A, C').question).toContain('b. Venus');
  });

  test('more choices than the buttons hold are typed too', () => {
    const options = Array.from({ length: 12 }, (_, i) => `${String.fromCharCode(65 + i)}) Word ${i}`);
    expect(key('L', { options })).toMatchObject({ type: 'short-answer', correctAnswer: 'L' });
  });

  test('T stands for True', () => {
    expect(key('T', { options: ['True', 'False'] }).correctAnswer).toBe('True');
    expect(key('F', { options: ['True', 'False'] }).correctAnswer).toBe('False');
  });
});

test('another student gets the same questions under new ids', () => {
  const [original] = normalizeParsedQuestions([{ question: 'Q', type: 'short-answer', correctAnswer: 'x' }]);
  const [copy] = copyQuestions([original]);
  expect(copy).toEqual({ ...original, id: copy.id });
  expect(copy.id).not.toBe(original.id);
});
