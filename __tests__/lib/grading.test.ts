/**
 * Grading rules for answers: a keyless question is never auto-correct,
 * numbers compare by value and unit, and multiple-choice keys always name
 * the exact option the test-taker clicked.
 */
import {
  calculateScore,
  isQuestionAnswerCorrect,
  questionAnswerKey,
  resolveOptionAnswer,
} from '@/lib/utils';

describe('answer grading', () => {
  test('questions without an answer key are ungraded, never automatically correct', () => {
    const questions = [
      { id: '1', type: 'short-answer' as const, question: '?', correctAnswer: '  ', points: 2 },
      { id: '2', type: 'short-answer' as const, question: '?', correctAnswer: 'Heart', points: 3 },
    ];

    const result = calculateScore(
      [
        { questionId: '1', answer: 'anything' },
        { questionId: '2', answer: 'heart' },
      ],
      questions
    );

    expect(result).toEqual({ score: 3, correctAnswers: 1, totalPoints: 3 });
    expect(questionAnswerKey(questions[0])).toBeUndefined();
  });

  test('a blank answer is never correct', () => {
    expect(isQuestionAnswerCorrect('   ', { id: '1', correctAnswer: 'Heart', points: 1 })).toBe(false);
  });

  test('decimal points are significant', () => {
    const question = { id: '1', type: 'calculation' as const, correctAnswer: '1.5', points: 1 };

    expect(isQuestionAnswerCorrect('1.50', question)).toBe(true);
    expect(isQuestionAnswerCorrect('15', question)).toBe(false);
  });

  test('a number is not matched inside a different number', () => {
    const question = { id: '1', type: 'short-answer' as const, correctAnswer: '42', points: 1 };

    expect(isQuestionAnswerCorrect('142', question)).toBe(false);
    expect(isQuestionAnswerCorrect('42', question)).toBe(true);
    expect(isQuestionAnswerCorrect('four two', question)).toBe(false);
  });

  test('numeric answers must agree on units and sign', () => {
    const question = { id: '1', type: 'calculation' as const, correctAnswer: '9.8 m/s', points: 1 };
    const negative = { id: '2', type: 'calculation' as const, correctAnswer: '−285.8 kJ', points: 1 };

    expect(isQuestionAnswerCorrect('9.8 M/S', question)).toBe(true);
    expect(isQuestionAnswerCorrect('9.8 J', question)).toBe(false);
    expect(isQuestionAnswerCorrect('-285.8 kJ', negative)).toBe(true);
    expect(isQuestionAnswerCorrect('285.8 kJ', negative)).toBe(false);
  });

  test('a number word is still accepted for a whole-number key', () => {
    const question = { id: '1', type: 'short-answer' as const, correctAnswer: '3', points: 1 };

    expect(isQuestionAnswerCorrect('three', question)).toBe(true);
    expect(isQuestionAnswerCorrect('four', question)).toBe(false);
  });

  test('answers that merely contain a digit still match as text', () => {
    const question = { id: '1', type: 'short-answer' as const, correctAnswer: 'H2O', points: 1 };

    expect(isQuestionAnswerCorrect('h2o', question)).toBe(true);
    expect(isQuestionAnswerCorrect('CO2', question)).toBe(false);
  });

  test('a letter key is resolved to the option it names', () => {
    const options = ['A) Mars', 'B) Venus', 'C) Earth', 'D) Jupiter'];
    const question = { id: '1', type: 'multiple-choice' as const, correctAnswer: 'b', points: 1, options };

    expect(questionAnswerKey(question)).toBe('B) Venus');
    expect(isQuestionAnswerCorrect('B) Venus', question)).toBe(true);
    expect(isQuestionAnswerCorrect('A) Mars', question)).toBe(false);
    expect(resolveOptionAnswer('Venus', ['A) Mars', 'B) Venus'])).toBe('B) Venus');
  });

  test('a multiple-choice key that names no option leaves the question ungraded', () => {
    const question = {
      id: '1',
      type: 'multiple-choice' as const,
      correctAnswer: 'E',
      points: 1,
      options: ['A) Mars', 'B) Venus'],
    };

    expect(questionAnswerKey(question)).toBeUndefined();
  });
});
