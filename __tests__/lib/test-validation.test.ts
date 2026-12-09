/**
 * /api/save-test persists whatever shape the client sends; these checks are
 * what keep a malformed payload from reaching SQL as a generic 500.
 */
import { isValidTestPayload } from '@/lib/test-validation';

const validTest = {
  id: 'test-1',
  title: 'Anatomy Test',
  year: 2023,
  topic: 'Anatomy and Physiology',
  difficulty: 'Invitational',
  totalTime: 3600,
  totalPoints: 100,
  description: 'Test description',
  questions: [
    {
      id: 'q-1',
      question: 'What is the heart?',
      type: 'short-answer',
      correctAnswer: 'An organ',
      points: 10,
      category: 'General',
    },
    {
      id: 'q-2',
      question: 'Pick one.',
      type: 'multiple-choice',
      correctAnswer: 'A) Mars',
      points: 1,
      category: 'General',
      options: ['A) Mars', 'B) Venus'],
    },
  ],
};

describe('isValidTestPayload', () => {
  test('accepts a well-formed test', () => {
    expect(isValidTestPayload(validTest)).toBe(true);
  });

  test('rejects a non-string id, a missing title and an empty question list', () => {
    expect(isValidTestPayload({ ...validTest, id: 123 })).toBe(false);
    expect(isValidTestPayload({ ...validTest, title: '   ' })).toBe(false);
    expect(isValidTestPayload({ ...validTest, questions: [] })).toBe(false);
    expect(isValidTestPayload(undefined)).toBe(false);
  });

  test('rejects questions with unusable types, points or options', () => {
    const [shortAnswer, choice] = validTest.questions;
    expect(isValidTestPayload({ ...validTest, questions: [{ ...shortAnswer, type: 'essay' }] })).toBe(false);
    expect(isValidTestPayload({ ...validTest, questions: [{ ...shortAnswer, points: 0 }] })).toBe(false);
    expect(isValidTestPayload({ ...validTest, questions: [{ ...shortAnswer, points: '10' }] })).toBe(false);
    expect(isValidTestPayload({ ...validTest, questions: [{ ...choice, options: 'A) Mars' }] })).toBe(false);
    expect(isValidTestPayload({ ...validTest, questions: [{ ...choice, options: [] }] })).toBe(false);
    expect(isValidTestPayload({ ...validTest, questions: [{ ...shortAnswer, category: undefined }] })).toBe(false);
  });

  test('rejects oversized payloads', () => {
    expect(isValidTestPayload({ ...validTest, questions: Array(501).fill(validTest.questions[0]) })).toBe(false);
    expect(isValidTestPayload({
      ...validTest,
      questions: [{ ...validTest.questions[0], question: 'x'.repeat(5001) }],
    })).toBe(false);
    expect(isValidTestPayload({
      ...validTest,
      questions: [{ ...validTest.questions[1], options: Array(9).fill('A) Mars') }],
    })).toBe(false);
  });
});
