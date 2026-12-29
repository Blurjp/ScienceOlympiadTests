/**
 * Tests for topicsForDivision in lib/divisions.ts.
 *
 * The Test Archive turns a Division B/C filter into a topic list for tests
 * that predate the per-test division column, so the list must mirror the
 * roster exactly: own events plus events run in both divisions.
 */
import { SEASON_2027_DIVISIONS, topicsForDivision } from '@/lib/divisions';

describe('topicsForDivision', () => {
  test('Division B includes B-only and shared events, never C-only events', () => {
    const b = topicsForDivision('B');
    expect(b).toContain('Crime Busters'); // B only
    expect(b).toContain('Anatomy and Physiology'); // run in both divisions
    expect(b).not.toContain('Astronomy'); // C only
  });

  test('Division C includes C-only and shared events, never B-only events', () => {
    const c = topicsForDivision('C');
    expect(c).toContain('Astronomy');
    expect(c).toContain('Anatomy and Physiology');
    expect(c).not.toContain('Crime Busters');
  });

  test('matches the roster exactly, with no past-season events', () => {
    const expected = Object.entries(SEASON_2027_DIVISIONS)
      .filter(([, division]) => division === 'C' || division === 'BC')
      .map(([topic]) => topic);

    expect(topicsForDivision('C')).toEqual(expected);
    expect(expected.length).toBeGreaterThan(0);
  });

  test('every returned topic maps back to the division or to both divisions', () => {
    for (const topic of topicsForDivision('B')) {
      expect(['B', 'BC']).toContain(SEASON_2027_DIVISIONS[topic]);
    }
  });
});
