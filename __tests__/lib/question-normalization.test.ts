/**
 * normalizeParsedQuestions must hand the test UI playable questions:
 * multiple-choice keys must be the option text the UI submits, and a
 * "multiple choice" item without usable options needs a text answer box.
 */
import { normalizeGeneratedQuestion, normalizeParsedQuestions } from '@/lib/question-parser';

describe('normalizeParsedQuestions', () => {
  test('resolves a letter key to the option it names (as the vision prompt emits)', () => {
    const [question] = normalizeParsedQuestions([
      {
        type: 'multiple-choice',
        question: 'Which planet is hottest?',
        options: ['A) Mars', 'B) Venus', 'C) Earth', 'D) Jupiter'],
        correctAnswer: 'B',
      },
    ]);

    expect(question.type).toBe('multiple-choice');
    expect(question.correctAnswer).toBe('B) Venus');
  });

  test('keeps an option-text key as-is', () => {
    const [question] = normalizeParsedQuestions([
      {
        type: 'multiple-choice',
        question: 'Which planet is hottest?',
        options: ['A) Mars', 'B) Venus'],
        correctAnswer: 'A) Mars',
      },
    ]);

    expect(question.correctAnswer).toBe('A) Mars');
  });

  test('turns multiple choice with fewer than two usable options into a text question', () => {
    const [question] = normalizeParsedQuestions([
      {
        type: 'multiple-choice',
        question: 'Name the process plants use to make food.',
        options: ['A) Photosynthesis', '   '],
        correctAnswer: 'Photosynthesis',
      },
    ]);

    expect(question.type).toBe('short-answer');
    expect(question.options).toBeUndefined();
    expect(question.correctAnswer).toBe('Photosynthesis');
  });

  test('drops blank options instead of rendering empty choices', () => {
    const [question] = normalizeParsedQuestions([
      {
        type: 'multiple-choice',
        question: 'Pick one.',
        options: ['A) X', '', 'C) Z'],
        correctAnswer: 'C) Z',
      },
    ]);

    expect(question.options).toEqual(['A) X', 'C) Z']);
    expect(question.correctAnswer).toBe('C) Z');
  });

  test('leaves a converted text question ungraded when its letter key names no remaining option', () => {
    const [question] = normalizeParsedQuestions([
      {
        type: 'multiple-choice',
        question: 'Pick one.',
        options: ['A) Photosynthesis', '   '],
        correctAnswer: 'B',
      },
    ]);

    expect(question.type).toBe('short-answer');
    expect(question.options).toBeUndefined();
    // "B" pointed at an option that was dropped; option A would be a guess
    expect(question.correctAnswer).toBe('');
  });
});

describe('normalizeGeneratedQuestion', () => {
  test('falls back to a text question when the model omits the type', () => {
    const question = normalizeGeneratedQuestion(
      { question: 'Which organ pumps blood?', correctAnswer: 'Heart' },
      'Anatomy'
    );

    expect(question).toMatchObject({
      type: 'short-answer',
      correctAnswer: 'Heart',
      points: 1,
      category: 'Anatomy',
    });
    expect(question?.options).toBeUndefined();
  });

  test('a multiple-choice item with a single usable option becomes a text question', () => {
    const question = normalizeGeneratedQuestion(
      { type: 'multiple-choice', question: 'Pick one.', options: ['A) Only'], correctAnswer: 'A) Only' },
      'General'
    );

    expect(question).toMatchObject({ type: 'short-answer', correctAnswer: 'A) Only' });
    expect(question?.options).toBeUndefined();
  });

  test('keeps fractional points and replaces unusable ones', () => {
    expect(normalizeGeneratedQuestion({ question: 'q', points: 0.5 }, 'General')?.points).toBe(0.5);
    expect(normalizeGeneratedQuestion({ question: 'q', points: 'two' }, 'General')?.points).toBe(1);
    expect(normalizeGeneratedQuestion({ question: 'q', points: -3 }, 'General')?.points).toBe(1);
  });

  test('rejects items without question text; unusable categories fall back', () => {
    expect(normalizeGeneratedQuestion({ type: 'short-answer' }, 'General')).toBeNull();
    expect(normalizeGeneratedQuestion({ question: 'q', category: 42 }, 'Anatomy')?.category).toBe('Anatomy');
  });
});
