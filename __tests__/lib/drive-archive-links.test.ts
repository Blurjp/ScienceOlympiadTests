/**
 * Every tournament in the Drive archive links to its source folder. The
 * links are copied by hand from the Scioly.org Test Exchange, so a typo
 * there (such as "drive//folders") ships a dead link to the archive page.
 */
const index = require('../../data/drive-archive.json') as {
  tournaments: { name: string; url: string }[];
};
const sources = require('../../data/drive-archive-sources.json') as {
  tournaments: { name: string; url?: string }[];
};

function problem(url: string | undefined): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'is not a valid address';
  }
  if (parsed.pathname.includes('//')) return 'has an empty part in its path ("//")';
  return null;
}

describe('Drive archive tournament links', () => {
  test.each([
    ['data/drive-archive.json', index.tournaments],
    ['data/drive-archive-sources.json', sources.tournaments],
  ])('%s has no malformed folder links', (_file, tournaments) => {
    const bad = tournaments
      .map((t) => ({ name: t.name, url: t.url, problem: problem(t.url) }))
      .filter((t) => t.problem);
    expect(bad).toEqual([]);
  });

  test('the 2024 Columbia (CUSO) folder link is well formed', () => {
    const cuso = index.tournaments.find((t) => t.name === '2024 Columbia University (CUSO) Invitational C');
    expect(cuso?.url).toBe('https://drive.google.com/drive/folders/15oJshOCQmT-kuPleEQh862FIt3_7ljze');
  });
});
