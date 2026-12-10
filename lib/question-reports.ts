/**
 * Vocabulary of a "this question is wrong" report: what the results screen
 * offers, what the API accepts and how the admin queue labels it. Defined
 * once so the three cannot drift apart. Client-safe on purpose: the report
 * form is a client component and must not import the database module.
 */
export const QUESTION_REPORT_REASONS = ['wrong-answer', 'unclear', 'typo', 'other'] as const;

export type QuestionReportReason = (typeof QUESTION_REPORT_REASONS)[number];

/** The options a student picks from, on the results screen. */
export const QUESTION_REPORT_REASON_LABELS: Record<QuestionReportReason, string> = {
  'wrong-answer': 'The answer key is wrong',
  unclear: 'The question is unclear or ambiguous',
  typo: 'Typo or formatting problem',
  other: 'Something else',
};

/** The short badge the admin queue shows for each reason. */
export const QUESTION_REPORT_REASON_BADGES: Record<QuestionReportReason, string> = {
  'wrong-answer': 'Wrong answer key',
  unclear: 'Unclear question',
  typo: 'Typo / formatting',
  other: 'Other',
};

/** Longest optional "details" note, in characters. */
export const MAX_QUESTION_REPORT_COMMENT_LENGTH = 1000;
