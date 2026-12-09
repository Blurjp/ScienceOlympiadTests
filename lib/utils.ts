import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import type { Question, UserAnswer } from './types';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${minutes}:${secs.toString().padStart(2, '0')}`;
}

// Number words accepted in place of a digit ("three" for "3")
const NUMBER_WORDS: Record<string, string[]> = {
  '0': ['zero'], '1': ['one', 'first', '1st'], '2': ['two', 'second', '2nd'],
  '3': ['three', 'third', '3rd'], '4': ['four', 'fourth', '4th'],
  '5': ['five', 'fifth', '5th'], '6': ['six', 'sixth', '6th'],
  '7': ['seven', 'seventh', '7th'], '8': ['eight', 'eighth', '8th'],
  '9': ['nine', 'ninth', '9th'], '10': ['ten', 'tenth', '10th'],
};

// Normalize answer for comparison
function normalizeAnswer(answer: string): string {
  return answer
    .trim()
    .toLowerCase()
    // Remove common punctuation
    .replace(/[,;:!?'"()[\]{}]/g, '')
    .replace(/\.(?!\d)/g, '')
    // Normalize whitespace
    .replace(/\s+/g, ' ')
    // Remove common filler words at start
    .replace(/^(the|a|an)\s+/g, '')
    .trim();
}

// Check if user answer matches correct answer with flexibility
function isAnswerCorrect(userAnswer: string, correctAnswer: string): boolean {
  const normalizedUser = normalizeAnswer(userAnswer);
  const normalizedCorrect = normalizeAnswer(correctAnswer);

  if (!normalizedUser || !normalizedCorrect) return false;

  // Exact match after normalization
  if (normalizedUser === normalizedCorrect) {
    return true;
  }

  // Numeric answers compare by value and unit: "1.5" is not "15", and "142"
  // does not contain "42". Only a key that is itself a number (plus an
  // optional unit) takes this path, so answers like "H2O" still match as text.
  const numericAnswer = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([a-z°%/²³]*)$/i;
  const expected = correctAnswer.trim().replace(/−/g, '-').match(numericAnswer);
  if (expected) {
    const actual = userAnswer.trim().replace(/−/g, '-').match(numericAnswer);
    if (!actual) return NUMBER_WORDS[expected[1]]?.includes(normalizedUser) ?? false;
    return Number(expected[1]) === Number(actual[1]) &&
      expected[2].toLowerCase() === actual[2].toLowerCase();
  }

  // Check if user answer contains the correct answer (for short answers)
  if (normalizedCorrect.length <= 30 && normalizedUser.includes(normalizedCorrect)) {
    return true;
  }

  // Check if correct answer contains user answer (for abbreviations)
  if (normalizedUser.length >= 3 && normalizedCorrect.includes(normalizedUser)) {
    return true;
  }

  // Handle common number variations (1 vs one, 1st vs first)
  const numberWords = NUMBER_WORDS;

  for (const [num, words] of Object.entries(numberWords)) {
    const allForms = [num, ...words];
    const userHas = allForms.find(f => normalizedUser.includes(f));
    const correctHas = allForms.find(f => normalizedCorrect.includes(f));
    if (userHas && correctHas) {
      // Both have the same number, check rest of answer
      let userWithoutNum = normalizedUser;
      let correctWithoutNum = normalizedCorrect;
      allForms.forEach(f => {
        userWithoutNum = userWithoutNum.replace(f, '').trim();
        correctWithoutNum = correctWithoutNum.replace(f, '').trim();
      });
      if (userWithoutNum === correctWithoutNum ||
          (correctWithoutNum.length > 0 && userWithoutNum.includes(correctWithoutNum))) {
        return true;
      }
    }
  }

  return false;
}

export function resolveOptionAnswer(answer: string, options: string[]): string | undefined {
  const key = answer.trim().toLowerCase();
  if (!key) return undefined;
  const exact = options.find((option) => option.trim().toLowerCase() === key);
  if (exact !== undefined) return exact;
  const letter = /^\(?([a-z])[).:\]]?$/i.exec(key);
  if (letter) return options[letter[1].charCodeAt(0) - 97];
  const unlabelled = (text: string) => text.trim().toLowerCase().replace(/^\(?[a-z][).:]\s+/, '');
  const matches = options.filter((option) => unlabelled(option) === unlabelled(answer));
  return matches.length === 1 ? matches[0] : undefined;
}

type ScoredQuestion = Pick<Question, 'id' | 'correctAnswer' | 'points'> &
  Partial<Pick<Question, 'type' | 'options'>>;

export function questionAnswerKey(question: ScoredQuestion): string | undefined {
  const key = question.correctAnswer?.trim();
  if (!key) return undefined;
  return question.type === 'multiple-choice' ? resolveOptionAnswer(key, question.options ?? []) : key;
}

export function isQuestionAnswerCorrect(answer: string, question: ScoredQuestion): boolean {
  const key = questionAnswerKey(question);
  if (!key) return false;
  return question.type === 'multiple-choice'
    ? answer.trim().toLowerCase() === key.trim().toLowerCase()
    : isAnswerCorrect(answer, key);
}

export function calculateScore(userAnswers: UserAnswer[], questions: ScoredQuestion[]): {
  score: number;
  correctAnswers: number;
  totalPoints: number;
} {
  let score = 0;
  let correctAnswers = 0;

  let totalPoints = 0;
  const answers = new Map(userAnswers.map(({ questionId, answer }) => [questionId, answer]));
  for (const question of questions) {
    const points = Number(question.points);
    if (!questionAnswerKey(question) || !Number.isFinite(points) || points <= 0) continue;
    totalPoints += points;
    if (isQuestionAnswerCorrect(answers.get(question.id) ?? '', question)) {
      score += points;
      correctAnswers++;
    }
  }

  return { score, correctAnswers, totalPoints };
}

// Export for use in results screen
export { isAnswerCorrect };

export function getDifficultyColor(difficulty: string): string {
  switch (difficulty) {
    // Competition levels
    case 'Invitational':
      return 'bg-green-100 text-green-800 border-green-200';
    case 'Regional':
      return 'bg-blue-100 text-blue-800 border-blue-200';
    case 'State':
      return 'bg-yellow-100 text-yellow-800 border-yellow-200';
    case 'National':
      return 'bg-red-100 text-red-800 border-red-200';
    // Legacy levels (backwards compatibility)
    case 'Easy':
      return 'bg-green-100 text-green-800 border-green-200';
    case 'Medium':
      return 'bg-yellow-100 text-yellow-800 border-yellow-200';
    case 'Hard':
      return 'bg-red-100 text-red-800 border-red-200';
    default:
      return 'bg-gray-100 text-gray-800 border-gray-200';
  }
}

// UUIDs (crypto.randomUUID) instead of timestamp+random: unguessable
// without being sequential, stable as URL segments (/tests/...), and the
// shape private-test enumeration defenses assume. Legacy timestamp-style
// ids remain valid; only NEW tests get UUIDs.
export function generateId(): string {
  return crypto.randomUUID();
}
