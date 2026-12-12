/**
 * "Practice your mistakes": which past answers count as mistakes, and how the
 * review test is assembled from them.
 */
import { collectMistakes, buildMistakeTest, MISTAKE_LIMIT } from '@/lib/mistakes';
import type { Question, UserAnswer } from '@/lib/types';
import type { TestResultData } from '@/lib/database';

function question(id: string, correctAnswer: string, extra: Partial<Question> = {}): Question {
  return { id, type: 'short-answer', question: `Question ${id}?`, correctAnswer, points: 2, category: 'General', ...extra };
}

const choice = question('e', 'B) Moon', {
  type: 'multiple-choice',
  options: ['A) Earth', 'B) Moon'],
});

const questionsByTest = new Map<string, Question[]>([
  ['t1', [question('a', 'Mars'), question('b', 'Venus'), question('c', 'Pluto'), question('x', '')]],
  ['t2', [question('d', '10'), choice]],
]);
const topicsByTest = new Map([
  ['t1', { topic: 'Astronomy', title: 'Test one' }],
  ['t2', { topic: 'Meteorology', title: 'Test two' }],
]);

function attempt(id: string, testId: string, answers?: UserAnswer[]): TestResultData {
  return {
    id, testId, score: 0, totalPoints: 0, percentage: 0, correctAnswers: 0,
    totalQuestions: 0, timeSpent: 0, answers,
  };
}

describe('collectMistakes', () => {
  const sources = { questionsByTest, topicsByTest };

  test('collects wrong, blank and never-reached questions; right answers stay out', () => {
    const mistakes = collectMistakes({
      ...sources,
      results: [attempt('r1', 't1', [{ questionId: 'a', answer: 'mars' }, { questionId: 'b', answer: '   ' }])],
    });

    // a is right, b was left blank, c was never reached, x has no key
    expect(mistakes.map((m) => m.id)).toEqual(['b', 'c']);
  });

  test('uses the same grading as the results screen (option text must match the key)', () => {
    const mistakes = collectMistakes({
      ...sources,
      results: [attempt('r1', 't2', [{ questionId: 'd', answer: '10.0' }, { questionId: 'e', answer: 'A) Earth' }])],
    });

    expect(mistakes.map((m) => m.id)).toEqual(['e']);
  });

  test('the most recent attempt decides whether a question is still a mistake', () => {
    const mistakes = collectMistakes({
      ...sources,
      // Newest first: the user has since answered a correctly
      results: [
        attempt('r2', 't1', [{ questionId: 'a', answer: 'Mars' }]),
        attempt('r1', 't1', [{ questionId: 'a', answer: 'Venus' }, { questionId: 'b', answer: 'x' }]),
      ],
    });

    expect(mistakes.map((m) => m.id)).toEqual(['b', 'c']);
  });

  test('attempts recorded without per-question answers contribute nothing', () => {
    expect(collectMistakes({ ...sources, results: [attempt('r1', 't1')] })).toEqual([]);
    expect(collectMistakes({ ...sources, results: [attempt('r1', 't1', [])] })).toEqual([]);
  });

  test('a topic filter is matched on the test topic, with topic aliases', () => {
    const mistakes = collectMistakes(
      { ...sources, results: [attempt('r1', 't1'), attempt('r2', 't2', [{ questionId: 'd', answer: '5' }])] },
      { topic: 'weather' } // alias of Meteorology
    );

    expect(mistakes.map((m) => m.id)).toEqual(['d', 'e']);
  });
});

describe('buildMistakeTest', () => {
  test('is a takeable test capped at the limit, with points and time derived from its questions', () => {
    const many = Array.from({ length: MISTAKE_LIMIT + 5 }, (_, index) => question(`q${index}`, 'key'));
    const test = buildMistakeTest(many, 'Astronomy');

    expect(test.questions).toHaveLength(MISTAKE_LIMIT);
    expect(test.totalPoints).toBe(MISTAKE_LIMIT * 2);
    expect(test.totalTime).toBe(MISTAKE_LIMIT * 90);
    expect(test.title).toBe('Mistake review: Astronomy');
    expect(test.topic).toBe('Astronomy');
    expect(test.id).toMatch(/^mistakes-/);
  });

  test('is titled for all topics when no topic is given', () => {
    expect(buildMistakeTest([], undefined).title).toBe('Mistake review: All topics');
  });
});

describe('quick practice attempts', () => {
  const quickId = 'quick-abc-123';
  const questionsById = new Map([
    ['k1', { question: question('k1', 'Mars'), topic: 'Astronomy' }],
    ['k2', { question: question('k2', 'Venus'), topic: 'Astronomy' }],
    ['k3', { question: question('k3', 'Sun'), topic: 'Meteorology' }],
  ]);
  const onlyQuick = {
    questionsByTest: new Map<string, Question[]>(),
    topicsByTest: new Map<string, { topic: string; title: string }>(),
    questionsById,
  };

  test('a question missed in a quick practice is found from the saved answer', () => {
    const mistakes = collectMistakes({
      ...onlyQuick,
      results: [attempt('r1', quickId, [{ questionId: 'k1', answer: 'Mars' }, { questionId: 'k2', answer: 'Pluto' }])],
    });

    expect(mistakes.map((q) => q.id)).toEqual(['k2']);
  });

  test('a quick practice has no topic of its own, so the question decides', () => {
    const results = [attempt('r1', quickId, [{ questionId: 'k2', answer: 'x' }, { questionId: 'k3', answer: 'x' }])];

    expect(collectMistakes({ ...onlyQuick, results }, { topic: 'Astronomy' }).map((q) => q.id)).toEqual(['k2']);
    expect(collectMistakes({ ...onlyQuick, results }, { topic: 'Meteorology' }).map((q) => q.id)).toEqual(['k3']);
  });

  test('a question that is no longer stored is passed over', () => {
    const mistakes = collectMistakes({
      ...onlyQuick,
      results: [attempt('r1', quickId, [{ questionId: 'gone', answer: 'x' }])],
    });

    expect(mistakes).toEqual([]);
  });

  test('the most recent attempt decides, whichever kind it was', () => {
    // The question of the real test, as the route would look it up for the quick practice
    const both = {
      questionsByTest,
      topicsByTest,
      questionsById: new Map<string, { question: Question; topic: string }>([
        ['a', { question: question('a', 'Mars'), topic: 'Astronomy' }],
        ...Array.from(questionsById),
      ]),
    };
    const answeredRightLater = attempt('r2', quickId, [{ questionId: 'a', answer: 'Mars' }]);
    const answeredWrongEarlier = attempt('r1', 't1', [{ questionId: 'a', answer: 'Pluto' }]);
    const answeredWrongLater = attempt('r2', quickId, [{ questionId: 'a', answer: 'Pluto' }]);
    const answeredRightEarlier = attempt('r1', 't1', [{ questionId: 'a', answer: 'Mars' }]);

    expect(collectMistakes({ ...both, results: [answeredRightLater, answeredWrongEarlier] }).map((q) => q.id))
      .not.toContain('a');
    expect(collectMistakes({ ...both, results: [answeredWrongLater, answeredRightEarlier] }).map((q) => q.id))
      .toContain('a');
  });
});
