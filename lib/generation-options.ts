/**
 * Options both AI generators accept to narrow a test: the division whose
 * rules the questions may rely on, and an optional subtopic focus.
 *
 * Shared so the two routes validate and phrase them identically.
 */

export const DIVISION_OPTIONS = ['B', 'C', 'both'] as const;
export type DivisionOption = (typeof DIVISION_OPTIONS)[number];

export const MAX_SUBTOPIC_LENGTH = 80;

export interface GenerationOptions {
  division: DivisionOption;
  /** One short line of user text; '' when the test should cover the whole topic. */
  subtopic: string;
}

const CONTROL_OR_NEWLINE = /[\u0000-\u001f\u007f]+/g;

/**
 * Read the options from a request body. Unknown divisions fall back to
 * 'both'; the subtopic is flattened to one trimmed line, because it is typed
 * by the user and ends up inside a prompt.
 */
export function parseGenerationOptions(input: {
  division?: unknown;
  subtopic?: unknown;
}): GenerationOptions {
  const division = DIVISION_OPTIONS.find((value) => value === input.division) ?? 'both';
  const subtopic = typeof input.subtopic === 'string'
    ? input.subtopic.replace(CONTROL_OR_NEWLINE, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SUBTOPIC_LENGTH)
    : '';
  return { division, subtopic };
}

/** Human-readable division, e.g. for a test description. */
export function describeDivision(division: DivisionOption): string {
  return division === 'both' ? 'Divisions B and C' : `Division ${division}`;
}

/** The prompt line telling the model which rules it may rely on. */
export function divisionScopePrompt(division: DivisionOption): string {
  switch (division) {
    case 'both':
      return 'DIVISION SCOPE: Write for Division B and Division C alike. Stay within the content the two divisions share and avoid material that only one of them covers.';
    case 'B':
      return 'DIVISION SCOPE: Write for Division B (middle school). Stay within the Division B rules for this event and do not require material that only Division C covers.';
    case 'C':
      return 'DIVISION SCOPE: Write for Division C (high school). Use Division C depth; material that only Division C covers is allowed.';
  }
}

/** The prompt line that narrows every question to one area, or ''. */
export function subtopicFocusPrompt(subtopic: string): string {
  return subtopic ? `SUBTOPIC FOCUS: Every question in this test must be about ${subtopic}.\n` : '';
}

/**
 * Suffix that keeps differently scoped generations apart in the exam-inspired
 * generator's cache, which is keyed by source. '' for the default scope, so
 * links cached before these options existed keep being used.
 */
export function generationScopeKey(options: GenerationOptions): string {
  return options.division === 'both' && !options.subtopic
    ? ''
    : `|${options.division}|${options.subtopic.toLowerCase()}`;
}
