/**
 * "Practice your mistakes": turn the answers saved with a user's past attempts
 * into a new test made of the questions they got wrong or skipped.
 *
 * Pure logic — the route supplies the stored results and the questions.
 */
import { Test, Question } from './types';
import type { TestResultData } from './database';
import { isQuestionAnswerCorrect, questionAnswerKey } from './utils';
import { normalizeTopic } from './topic-utils';
import { isQuickPracticeId } from './quick-practice';

/** Upper bound for one review test, matching the largest generated test. */
export const MISTAKE_LIMIT = 40;

export interface MistakeSources {
  /** The user's attempts, most recent first. */
  results: readonly TestResultData[];
  /** Questions (with options) per test id. */
  questionsByTest: ReadonlyMap<string, Question[]>;
  /** The topic of each test, used to filter and to title the review. */
  topicsByTest: ReadonlyMap<string, { topic: string; title: string }>;
  /**
   * Questions by id, each with its test's topic, for a quick practice: it
   * is never stored as a test, so its questions are known only from the
   * answers saved with the attempt.
   */
  questionsById?: ReadonlyMap<string, { question: Question; topic?: string }>;
}

/**
 * The questions a user answered wrong, left blank or never reached, each once
 * (its most recent attempt decides). Results saved before answers were
 * recorded cannot contribute, and questions without an answer key are never
 * mistakes because they are ungraded.
 */
export function collectMistakes(
  sources: MistakeSources,
  options: { topic?: string } = {}
): Question[] {
  const topic = options.topic ? normalizeTopic(options.topic) : undefined;
  const seen = new Set<string>();
  const mistakes: Question[] = [];

  for (const result of sources.results) {
    // Nothing to review for attempts that predate per-question recording, or
    // that were submitted without a single answer (the route skips these too)
    if (!result.answers?.length) continue;
    const answers = new Map(result.answers.map(({ questionId, answer }) => [questionId, answer]));
    const judge = (question: Question) => {
      if (seen.has(question.id)) return;
      seen.add(question.id);
      if (!questionAnswerKey(question)) return;
      if (!isQuestionAnswerCorrect(answers.get(question.id) ?? '', question)) {
        mistakes.push(question);
      }
    };

    if (isQuickPracticeId(result.testId)) {
      // Only the questions that were answered are on record for a quick practice
      for (const { questionId } of result.answers) {
        const found = sources.questionsById?.get(questionId);
        if (!found) continue;
        if (topic && normalizeTopic(found.topic ?? '') !== topic) continue;
        judge(found.question);
      }
      continue;
    }

    if (topic && normalizeTopic(sources.topicsByTest.get(result.testId)?.topic ?? '') !== topic) {
      continue;
    }
    for (const question of sources.questionsByTest.get(result.testId) ?? []) {
      judge(question);
    }
  }
  return mistakes;
}

/** A takeable test from the collected questions. Not persisted anywhere. */
export function buildMistakeTest(questions: Question[], topic?: string): Test {
  const selected = questions.slice(0, MISTAKE_LIMIT);
  const label = topic ? normalizeTopic(topic) : 'All topics';
  return {
    id: `mistakes-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    year: new Date().getFullYear(),
    title: `Mistake review: ${label}`,
    description:
      `Questions missed or skipped in earlier attempts. ` +
      `Score here is for this review only.`,
    difficulty: 'Regional',
    totalTime: selected.length * 90,
    totalPoints: selected.reduce((sum, question) => sum + (Number(question.points) > 0 ? Number(question.points) : 1), 0),
    topic: label,
    questions: selected,
  };
}
