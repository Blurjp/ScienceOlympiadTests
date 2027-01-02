/**
 * Quick practice: how the options are read, which questions are chosen and
 * how the takeable test is assembled.
 */
import {
  DEFAULT_QUICK_PRACTICE_COUNT,
  SECONDS_PER_QUESTION,
  buildQuickPracticeTest,
  eventRunsInDivision,
  isQuickPracticeId,
  parseQuickPracticeOptions,
  pickQuickPracticeQuestions,
  quickPracticeTopic,
  requestQuickPractice,
} from '@/lib/quick-practice';
import { normalizeTopic } from '@/lib/topic-utils';
import type { Question } from '@/lib/types';

function question(id: string, extra: Partial<Question> = {}): Question {
  return { id, type: 'short-answer', question: `Question ${id}?`, correctAnswer: 'A', points: 1, category: 'General', ...extra };
}

/** A small deterministic generator, so a shuffle can be asserted. */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('parseQuickPracticeOptions', () => {
  test('reads the event, the division and the count', () => {
    expect(parseQuickPracticeOptions({ topic: ' Astronomy ', division: 'C', count: 15 })).toEqual({
      topic: 'Astronomy',
      division: 'C',
      count: 15,
    });
    // A count sent as text, as a form would send it
    expect(parseQuickPracticeOptions({ topic: 'Astronomy', count: '20' })?.count).toBe(20);
  });

  test('there is no default event, so a request without one is rejected', () => {
    expect(parseQuickPracticeOptions({})).toBeNull();
    expect(parseQuickPracticeOptions({ topic: '   ' })).toBeNull();
    expect(parseQuickPracticeOptions({ topic: 42 })).toBeNull();
    expect(parseQuickPracticeOptions(undefined)).toBeNull();
  });

  test('anything else about the request falls back', () => {
    expect(parseQuickPracticeOptions({ topic: 'Astronomy', division: 'bogus', count: 7 })).toEqual({
      topic: 'Astronomy',
      division: 'both',
      count: DEFAULT_QUICK_PRACTICE_COUNT,
    });
    // Not a count anyone can be handed: an arbitrary number is never a way to ask for more
    expect(parseQuickPracticeOptions({ topic: 'Astronomy', count: 1000 })?.count).toBe(10);
  });
});

describe('eventRunsInDivision', () => {
  test('an event that runs in both divisions is open to either', () => {
    expect(eventRunsInDivision('Anatomy and Physiology', 'B')).toBe(true);
    expect(eventRunsInDivision('Anatomy and Physiology', 'C')).toBe(true);
    expect(eventRunsInDivision('Anatomy and Physiology', 'both')).toBe(true);
  });

  test('an event of one division is refused for the other', () => {
    expect(eventRunsInDivision('Astronomy', 'C')).toBe(true);
    expect(eventRunsInDivision('Astronomy', 'B')).toBe(false);
  });

  test('events off this season, and events the table does not list, are open', () => {
    expect(eventRunsInDivision('Optics', 'B')).toBe(true);
    expect(eventRunsInDivision('Some New Event', 'C')).toBe(true);
  });
});

describe('pickQuickPracticeQuestions', () => {
  const candidates = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => question(id));

  test('questions the user has not answered come first', () => {
    const picked = pickQuickPracticeQuestions(candidates, new Set(['a', 'b', 'c']), 3, seeded(1));

    expect(picked).toHaveLength(3);
    expect(picked.map((q) => q.id).sort()).toEqual(['d', 'e', 'f']);
  });

  test('once the new ones run out, the rest is used', () => {
    const picked = pickQuickPracticeQuestions(candidates, new Set(['a', 'b', 'c', 'd', 'e']), 6, seeded(1));

    expect(picked.map((q) => q.id).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    // The unseen question leads
    expect(picked[0].id).toBe('f');
  });

  test('asks for fewer than there are, and gives what exists when there is not enough', () => {
    expect(pickQuickPracticeQuestions(candidates, new Set(), 2, seeded(1))).toHaveLength(2);
    expect(pickQuickPracticeQuestions(candidates.slice(0, 2), new Set(), 10, seeded(1))).toHaveLength(2);
  });

  test('the order is shuffled, and the same draw repeats with the same seed', () => {
    const first = pickQuickPracticeQuestions(candidates, new Set(), 6, seeded(7)).map((q) => q.id);
    const again = pickQuickPracticeQuestions(candidates, new Set(), 6, seeded(7)).map((q) => q.id);

    expect(again).toEqual(first);
    expect(first).not.toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect([...first].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });
});

describe('buildQuickPracticeTest', () => {
  test('is a takeable test at the pace of a mistake review', () => {
    const questions = [question('a', { points: 2 }), question('b', { points: 3 }), question('c')];

    const test = buildQuickPracticeTest(questions, { topic: 'Astronomy', division: 'C', count: 3 });

    expect(test.id).toMatch(/^quick-/);
    expect(test.title).toBe('Quick practice: Astronomy (Division C)');
    expect(test.topic).toBe('Astronomy');
    expect(test.totalTime).toBe(3 * SECONDS_PER_QUESTION);
    expect(test.totalPoints).toBe(6);
    expect(test.questions).toEqual(questions);
    expect(test.description).toContain('does not use your monthly generations');
  });

  test('leaves the division out when both are welcome, and names the event the way the site does', () => {
    const test = buildQuickPracticeTest([question('a')], { topic: ' Anatomy ', division: 'both', count: 5 });

    expect(test.title).toBe(`Quick practice: ${normalizeTopic(' Anatomy ')}`);
    expect(test.title).not.toContain('Division');
  });

  test('a question without usable points still counts for one', () => {
    const test = buildQuickPracticeTest([question('a', { points: 0 }), question('b', { points: -3 })], {
      topic: 'Astronomy', division: 'both', count: 5,
    });

    expect(test.totalPoints).toBe(2);
  });
});

describe('isQuickPracticeId', () => {
  test('tells a quick practice from every other kind of attempt', () => {
    expect(isQuickPracticeId('quick-abc-123')).toBe(true);
    expect(isQuickPracticeId('mistakes-abc-123')).toBe(false);
    expect(isQuickPracticeId('result-1700000000000-abc')).toBe(false);
  });
});

describe('quickPracticeTopic', () => {
  test('reads the event from the title a quick practice was given', () => {
    expect(quickPracticeTopic('Quick practice: Astronomy')).toBe('Astronomy');
    expect(quickPracticeTopic('Quick practice: Anatomy and Physiology (Division B)'))
      .toBe('Anatomy and Physiology');
  });

  test('answers nothing for the title of any other attempt', () => {
    expect(quickPracticeTopic('Mistake review: Astronomy')).toBeUndefined();
    expect(quickPracticeTopic('My Astronomy Test')).toBeUndefined();
    expect(quickPracticeTopic('Quick practice: ')).toBeUndefined();
    expect(quickPracticeTopic(null)).toBeUndefined();
    expect(quickPracticeTopic(undefined)).toBeUndefined();
  });
});

describe('requestQuickPractice', () => {
  const options = { topic: 'Astronomy', division: 'both' as const, count: 5 };

  function mockFetch(status: number, body: unknown) {
    const fetchMock = jest.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body });
    global.fetch = fetchMock as never;
    return fetchMock;
  }

  test('asks the server for the options and returns the test', async () => {
    const test = buildQuickPracticeTest([question('a')], options);
    const fetchMock = mockFetch(200, { test });

    await expect(requestQuickPractice(options)).resolves.toEqual(test);
    expect(fetchMock).toHaveBeenCalledWith('/api/quick-practice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    });
  });

  test('passes on the server reason, which is written for the student', async () => {
    mockFetch(404, { error: 'No practice questions are available for this event yet.' });

    await expect(requestQuickPractice(options)).rejects.toThrow(
      'No practice questions are available for this event yet.'
    );
  });

  test('falls back to a plain message when there is none, or the network fails', async () => {
    mockFetch(500, {});
    await expect(requestQuickPractice(options)).rejects.toThrow('Could not start quick practice. Please try again.');

    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as never;
    await expect(requestQuickPractice(options)).rejects.toThrow('Could not start quick practice. Please try again.');
  });
});
