import { normalizeTopic, isValidTopic } from './topic-utils';

/**
 * Parser for the scioly.org "Test Exchange Archive" wiki page.
 *
 * The page nests its context in headings: an event, sometimes a rotation
 * topic with the seasons it ran in parentheses ("Skeletal, Muscular,
 * Integumentary (2016, 2020, 2021)"), and, where it is split, a division.
 * The link text is usually just "Test", "Key", or "Answer Sheet"; the
 * tournament, season, and division live in the headings above the link and
 * in the file name. So the parser walks the document once, keeping a stack
 * of open headings, and reads each link's context out of that stack first
 * and the file name second.
 *
 * Pure: no I/O, so it runs in the admin route, in tests, and in the
 * scripts/enrich-scraped-tests.js one-off tool.
 */

/** One test file found on the archive page. */
export interface ScrapedTestLink {
  topic: string;
  year?: number;
  tournament?: string;
  division?: string;
  type: 'test' | 'key' | 'answer_sheet' | 'unknown';
  url: string;
  title: string;
}

const MIN_YEAR = 1985;
const MAX_YEAR = new Date().getFullYear() + 1;

const TYPE_WORDS = new Set([
  'test', 'tests', 'exam', 'exams', 'key', 'keys', 'answer', 'answers', 'answr', 'ans',
  'sheet', 'sheets', 'question', 'questions', 'instruction', 'instructions', 'instrucs',
]);

// A token in front of a bare "B"/"C" that makes it a part label rather than
// a division: "Part B", "Section C", "Set B"...
const NOT_A_DIVISION_PREDECESSOR = new Set([
  'part', 'section', 'set', 'form', 'version', 'ver', 'lab', 'station', 'page', 'pg',
  'img', 'image', 'figure', 'fig', 'sheet', 'quiz', 'round', 'level',
]);

const stripHtml = (html: string): string =>
  html
    // MediaWiki puts the "[edit]" control inside the heading element
    .replace(/<span\b[^>]*\bmw-editsection\b[^>]*>[\s\S]*?<\/span>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&#160;|&nbsp;/g, ' ')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\[edit ?\]?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Words of the file name: last path segment, decoded, extension removed,
 * wiki separators ("_" for spaces, "%2B" for "+") turned into spaces. */
function fileNameText(url: string): string {
  let path = url;
  try {
    path = new URL(url, 'https://scioly.org').pathname;
  } catch {
    path = url;
  }
  const lastSegment = path.split('/').filter(Boolean).pop() || '';
  return decode(lastSegment)
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Links that point at an archived exam. Only PDFs: the wiki also serves
 * previews and office documents from /w/images/, which the archive can
 * neither show nor parse. Drive and Dropbox links carry no extension, so
 * their host vouches for them. */
export function isArchiveFileUrl(url: string): boolean {
  return (
    url.includes('drive.google.com') ||
    url.includes('docs.google.com') ||
    url.includes('dropbox') ||
    /\.pdf(\?|$)/i.test(url)
  );
}

/** Resolve a heading to a canonical topic, tolerating MediaWiki-style
 * parenthetical disambiguators: "Thermodynamics (Chemistry Lab)" is
 * Thermodynamics, not Chemistry Lab and not the previous section. */
function resolveHeaderTopic(raw: string): string | null {
  const cleaned = stripHtml(raw);
  const variants = [cleaned];
  const parenMatch = cleaned.match(/^(.*?)\s*\((.*?)\)\s*$/);
  if (parenMatch) {
    variants.push(parenMatch[1]);
  }
  for (const variant of variants) {
    const normalized = normalizeTopic(variant.toLowerCase().trim());
    if (isValidTopic(normalized)) return normalized;
  }
  return null;
}

/** Years a piece of text mentions, as distinct numbers in range. A season
 * written as a range counts as its later year: "2023-2024" and "2023–24"
 * are the 2024 season. An underscore only joins two full years ("2021_2022"),
 * because file names also use it before ordinary numbers ("2021_05").
 * Exported for the archive importer, which reads a season off a file name
 * when the archive row has none. */
export function yearsIn(text: string): number[] {
  const years = new Set<number>();
  const add = (value: number) => {
    if (value >= MIN_YEAR && value <= MAX_YEAR) years.add(value);
  };

  const ranged = text
    .replace(/\b(20\d{2})\s*(?:-|–|—|to)\s*(?:(20\d{2})|(\d{2}))\b/gi, (_match, _a, b, c) => {
      add(b ? Number(b) : 2000 + Number(c));
      return ' ';
    })
    .replace(/\b(20\d{2})_(20\d{2})\b/g, (_match, a, b) => {
      add(Math.max(Number(a), Number(b)));
      return ' ';
    });

  const singleYear = /\b(19[89]\d|20\d{2})\b/g;
  let found: RegExpExecArray | null;
  while ((found = singleYear.exec(ranged)) !== null) add(Number(found[1]));
  return Array.from(years).sort();
}

/** Division named outright: "Division B", "Div. C", "C Division", or a
 * heading that is just "B" or "C". */
function statedDivision(text: string): 'B' | 'C' | undefined {
  const match =
    text.match(/\bdiv(?:ision)?\.?\s*([BC])\b/i) ||
    text.match(/\b([BC])\s+division\b/i) ||
    text.match(/^\s*([BC])\s*$/);
  return match ? (match[1].toUpperCase() as 'B' | 'C') : undefined;
}

/** Division implied by a standalone B/C token in a file name:
 * "Astro_2004_AZ_B_instrucs_quests". Part labels are excluded. */
function impliedDivision(text: string): 'B' | 'C' | undefined {
  const tokens = text.split(/[\s-]+/);
  for (let i = 0; i < tokens.length; i++) {
    if (!/^[BC]$/.test(tokens[i])) continue;
    if (NOT_A_DIVISION_PREDECESSOR.has((tokens[i - 1] || '').toLowerCase())) continue;
    return tokens[i] as 'B' | 'C';
  }
  return undefined;
}

function findDivision(...texts: string[]): 'B' | 'C' | undefined {
  for (const text of texts) {
    const stated = text ? statedDivision(text) : undefined;
    if (stated) return stated;
  }
  for (const text of texts) {
    const implied = text ? impliedDivision(text) : undefined;
    if (implied) return implied;
  }
  return undefined;
}

const LEVEL_WORD =
  'Invitational|Invit|Regional|Regionals|State|States|National|Nationals|Nats|Tournament|Tryout|MiniSO';
const isYearToken = (token: string) => /^(19\d{2}|20\d{2})$/.test(token);

/** The name in front of a level word: "2016 Purdue Regional" -> "Purdue".
 * Seasons, the event's own words, and type words are trimmed from both
 * ends; a name with nothing left is not a tournament. */
function findTournament(text: string, topic: string): string | undefined {
  const match = stripHtml(text).match(
    new RegExp(`((?:[\\w.&'’-]+\\s+){0,2}[\\w.&'’-]+)\\s+(?:${LEVEL_WORD})\\b`, 'i')
  );
  if (!match) return undefined;

  const topicWords = new Set(topic.toLowerCase().split(/\s+/));
  const droppable = (token: string) =>
    isYearToken(token) ||
    /^(19\d{2}|20\d{2})[-–](?:\d{2}|\d{4})$/.test(token) || // "2023-2024"
    /^[BC]$/.test(token) || // a division token, not a name
    TYPE_WORDS.has(token.toLowerCase()) ||
    topicWords.has(token.toLowerCase());
  // Only words can be a name, and a word is compared without the punctuation
  // the file name glued to it: "Answer Sheet-_Regionals" has no name in it.
  const tokens = match[1]
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^[^\w']+|[^\w']+$/g, ''))
    .filter((token) => /[A-Za-z]/.test(token));
  while (tokens.length > 0 && droppable(tokens[0])) tokens.shift();
  while (tokens.length > 0 && droppable(tokens[tokens.length - 1])) tokens.pop();
  return tokens.length > 0 ? tokens.join(' ') : undefined;
}

function classifyType(text: string): ScrapedTestLink['type'] | undefined {
  const lower = text.toLowerCase();
  if (!lower) return undefined;
  // "Image Sheets" belong to a test; they are not answer sheets
  const imageSheet = /\bimage/.test(lower);
  if (!imageSheet && (/\b(?:response|answer)[\s_-]*sheets?\b/.test(lower) || /\bsheets?\b/.test(lower))) {
    return 'answer_sheet';
  }
  if (/\b(?:key|keys|answers?|answr|ans|solutions?)\b/.test(lower)) return 'key';
  if (/\b(?:tests?|exams?|questions?|instrucs|instructions)\b/.test(lower)) return 'test';
  return undefined;
}

function detectType(linkText: string, fileName: string): ScrapedTestLink['type'] {
  // A link labeled "Test" next to one labeled "Key" is the test even when
  // the two share a file name that mentions a key: the link text wins.
  return classifyType(linkText) ?? classifyType(fileName) ?? 'unknown';
}

/**
 * Parse the archive page. Links without a resolvable event get topic
 * "Unknown" (navigation, help pages); callers filter those out.
 */
export function parseTestExchangeHTML(html: string): ScrapedTestLink[] {
  const links: ScrapedTestLink[] = [];
  const headings: { level: number; text: string }[] = [];

  // One pass: headings open and close sections, anchors are read in place
  const tokenRegex = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>|<a\b[^>]*?\bhref=(["'])([^"']*)\3[^>]*>([\s\S]*?)<\/a>/gi;
  let token: RegExpExecArray | null;

  while ((token = tokenRegex.exec(html)) !== null) {
    if (token[1] !== undefined) {
      const level = Number(token[1]);
      while (headings.length > 0 && headings[headings.length - 1].level >= level) headings.pop();
      headings.push({ level, text: stripHtml(token[2]) });
      continue;
    }

    const url = token[4].replace(/&amp;/g, '&').trim();
    const title = stripHtml(token[5]);
    if (!url.startsWith('/') && !/^https?:\/\//i.test(url)) continue; // "#...", "javascript:", "mailto:"
    if (url.startsWith('#') || url.includes('action=') || url.includes('Special:') || title.length < 3) continue;
    if (!isArchiveFileUrl(url)) continue;

    // Context: deepest open heading first, then the link text, then the file name
    const headingTexts = headings.map((h) => h.text).reverse();
    const fileName = fileNameText(url);

    let topic = 'Unknown';
    for (const text of [...headingTexts, title]) {
      const resolved = resolveHeaderTopic(text);
      if (resolved) {
        topic = resolved;
        break;
      }
    }

    // Season: a single year in the file name or link text wins. Otherwise a
    // rotation topic listing several seasons does not pin one down unless the
    // file name agrees with one of them; a heading with one season does.
    const ownYears = yearsIn(`${fileName} ${title}`);
    const headingYears = yearsIn(headingTexts.join(' '));
    let year: number | undefined;
    if (ownYears.length === 1) {
      year = ownYears[0];
    } else if (ownYears.length > 1) {
      year = ownYears.find((y) => headingYears.includes(y));
    } else if (headingYears.length === 1) {
      year = headingYears[0];
    }

    links.push({
      topic,
      year,
      tournament: findTournament(title, topic) ?? findTournament(fileName, topic),
      division: findDivision(...headingTexts, title, fileName),
      type: detectType(title, fileName),
      url,
      title,
    });
  }

  return links;
}
