import {
  parseGenerationOptions,
  describeDivision,
  divisionScopePrompt,
  subtopicFocusPrompt,
  generationScopeKey,
  MAX_SUBTOPIC_LENGTH,
} from '@/lib/generation-options';

describe('parseGenerationOptions', () => {
  test('defaults to shared B/C content with no subtopic', () => {
    expect(parseGenerationOptions({})).toEqual({ division: 'both', subtopic: '' });
  });

  test('keeps a known division and rejects anything else', () => {
    expect(parseGenerationOptions({ division: 'B' }).division).toBe('B');
    expect(parseGenerationOptions({ division: 'C' }).division).toBe('C');
    expect(parseGenerationOptions({ division: 'D' }).division).toBe('both');
    expect(parseGenerationOptions({ division: 2 }).division).toBe('both');
  });

  test('flattens the subtopic to one trimmed line and caps its length', () => {
    expect(parseGenerationOptions({ subtopic: '  optics\n\nand   waves\t' }).subtopic).toBe('optics and waves');
    expect(parseGenerationOptions({ subtopic: 'x'.repeat(500) }).subtopic).toHaveLength(MAX_SUBTOPIC_LENGTH);
    expect(parseGenerationOptions({ subtopic: 42 }).subtopic).toBe('');
  });
});

describe('prompt helpers', () => {
  test('name the division for people and for the model', () => {
    expect(describeDivision('both')).toBe('Divisions B and C');
    expect(describeDivision('B')).toBe('Division B');
    expect(divisionScopePrompt('B')).toContain('Division B (middle school)');
    expect(divisionScopePrompt('C')).toContain('Division C (high school)');
    expect(divisionScopePrompt('both')).toContain('Division B and Division C alike');
  });

  test('a subtopic focus is one prompt line, or nothing', () => {
    expect(subtopicFocusPrompt('Optics')).toBe(
      'SUBTOPIC FOCUS: Every question in this test must be about Optics.\n'
    );
    expect(subtopicFocusPrompt('')).toBe('');
  });
});

describe('generationScopeKey', () => {
  test('is empty for the default scope so existing cache entries keep being used', () => {
    expect(generationScopeKey({ division: 'both', subtopic: '' })).toBe('');
  });

  test('separates every non-default scope in the cache, ignoring subtopic case', () => {
    expect(generationScopeKey({ division: 'B', subtopic: '' })).toBe('|B|');
    expect(generationScopeKey({ division: 'both', subtopic: 'Optics' })).toBe('|both|optics');
    expect(generationScopeKey({ division: 'both', subtopic: 'OPTICS' })).toBe('|both|optics');
    expect(generationScopeKey({ division: 'C', subtopic: 'optics' })).toBe('|C|optics');
  });
});
