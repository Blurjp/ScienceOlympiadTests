/**
 * Shared shapes and helpers for the Test Archive (/test-archive).
 *
 * This module is imported by client components, so it must stay free of
 * server-only code (no database, auth, or Node APIs). The queries that fill
 * these shapes live in lib/database.ts; the HTTP surface is
 * app/api/test-archive/route.ts and app/api/tests/route.ts (scope=public).
 */

/** Client-side representation of one archived file. Mirrors ScrapedTest in
 * lib/database.ts without importing the server module. */
export interface ArchiveEntry {
  id: number;
  topic: string;
  year?: number;
  tournament?: string;
  division?: string;
  testType: 'test' | 'key' | 'answer_sheet' | 'unknown';
  /** Absolute URL of the file. */
  url: string;
  /** Link text from the source page; often just "Test" or "Key". */
  title?: string;
}

export type ArchiveFileType = ArchiveEntry['testType'];

/** Per-event counts behind the archive's event grid. */
export interface ScrapedEventGroup {
  topic: string;
  total: number;
  tests: number;
  keys: number;
  sheets: number;
  other: number;
}

/** Archive-wide facts for the page header and filters. Season and division
 * are only filterable once enough rows carry them: the source page records
 * them in its structure, which the first scrape did not read, so coverage is
 * reported and the UI hides a filter it would make misleading. */
export interface ScrapedArchiveFacets {
  topics: string[];
  total: number;
  /** Seasons with archived files, newest first. */
  years: { year: number; count: number }[];
  /** Divisions with archived files; 'BC' files count under both. */
  divisions: { division: ArchiveDivision; count: number }[];
  /** Rows that record a season / a division, out of `total`. */
  withYear: number;
  withDivision: number;
}

/** A filter is worth showing once this share of rows can answer it. */
export const ARCHIVE_FILTER_MIN_COVERAGE = 0.4;

export function hasYearFilter(facets: ScrapedArchiveFacets | null): boolean {
  return !!facets && facets.total > 0 && facets.withYear / facets.total >= ARCHIVE_FILTER_MIN_COVERAGE && facets.years.length > 1;
}

export function hasDivisionFilter(facets: ScrapedArchiveFacets | null): boolean {
  return !!facets && facets.total > 0 && facets.withDivision / facets.total >= ARCHIVE_FILTER_MIN_COVERAGE && facets.divisions.length > 0;
}

/** Facets for filtering the "Take online" tab (public tests table). */
export interface OnlineTestFacets {
  years: number[];
  topics: string[];
  divisions: ArchiveDivision[];
  difficulties: string[];
}

/** Division filter values accepted by the online listing. 'BC' events match both. */
export type ArchiveDivision = 'B' | 'C';

export const TEST_TYPE_LABELS: Record<ArchiveFileType, string> = {
  test: 'Test',
  key: 'Answer key',
  answer_sheet: 'Answer sheet',
  unknown: 'Other',
};

export const TEST_TYPE_GROUP_LABELS: Record<ArchiveFileType, string> = {
  test: 'Tests',
  key: 'Answer keys',
  answer_sheet: 'Answer sheets',
  unknown: 'Other files',
};

/** Whether a file is something a student can take as a test. */
export function isImportableEntry(entry: Pick<ArchiveEntry, 'testType'>): boolean {
  return entry.testType === 'test' || entry.testType === 'unknown';
}

/** Normalize free-text division values stored on tests. */
export function normalizeDivision(value: string | null | undefined): ArchiveDivision | 'BC' | null {
  const v = (value || '').trim().toUpperCase();
  if (v === 'B' || v === 'C') return v;
  if (v === 'BC' || v === 'B/C' || v === 'B AND C') return 'BC';
  return null;
}

export function divisionLabel(division: string | null | undefined): string | null {
  const d = normalizeDivision(division);
  if (d === 'B') return 'Division B';
  if (d === 'C') return 'Division C';
  if (d === 'BC') return 'Divisions B & C';
  return null;
}

/** scioly.org wiki. Most archived file links were stored as site-relative
 * paths (/w/images/...), so they are resolved against this origin on read. */
const SCIOLY_ORIGIN = 'https://scioly.org';

/** Turn a stored link into an absolute URL. Idempotent. */
export function resolveArchiveUrl(url: string | null | undefined): string {
  const trimmed = (url || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${SCIOLY_ORIGIN}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

/**
 * Hosts that answer server-side downloads with a bot-challenge page rather
 * than the file, so the URL importer cannot fetch them. Those entries are
 * taken online by opening the PDF in the browser and uploading it to the
 * PDF parser instead.
 */
const SERVER_IMPORT_BLOCKED_HOSTS = ['scioly.org'];

/** How a file can be turned into an online test. */
export function importModeFor(url: string): 'server' | 'upload' {
  let host: string;
  try {
    host = new URL(resolveArchiveUrl(url)).host.toLowerCase();
  } catch {
    return 'server';
  }
  const blocked = SERVER_IMPORT_BLOCKED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  return blocked ? 'upload' : 'server';
}

function cleanFileName(name: string): string {
  let value = name;
  try {
    value = decodeURIComponent(value);
  } catch {
    // Leave a malformed escape as is
  }
  value = value.replace(/\.[a-z0-9]{2,5}$/i, ''); // extension
  value = value.replace(/[_+]+/g, ' '); // wiki uploads use "_" for spaces; "%2B" was "+"
  value = value.replace(/\s*-\s*/g, ' - ').replace(/\s{2,}/g, ' ').trim();
  return value;
}

/**
 * Human-readable name for an archived file. The link text is usually just
 * "Test" or "Key"; the descriptive part lives in the file name, so that is
 * what is shown: "Astro_2004_AZ_B_instrucs_quests.pdf" becomes
 * "Astro 2004 AZ B instrucs quests".
 */
export function archiveFileName(entry: Pick<ArchiveEntry, 'url' | 'title'>): string {
  let path: string;
  try {
    path = new URL(resolveArchiveUrl(entry.url)).pathname;
  } catch {
    path = entry.url || '';
  }
  // A wiki file description page rather than the file itself
  if (/^\/wiki\/File:/i.test(path)) {
    return cleanFileName(path.split('File:')[1] || '') || entry.title?.trim() || 'Archived file';
  }
  const lastSegment = path.split('/').filter(Boolean).pop() || '';
  // Only a real file (an extension on the last segment) is named after the
  // URL; for anything else (a Drive "view" page, say) the link text is better
  const isFile = /\.[a-z0-9]{2,5}$/i.test(lastSegment);
  return (isFile ? cleanFileName(lastSegment) : '') || entry.title?.trim() || 'Archived file';
}

/** Hand-off for hosts the server can download: the URL importer runs on its own. */
export function buildImportHref(entry: Pick<ArchiveEntry, 'id'>): string {
  return `/import?scraped=${encodeURIComponent(String(entry.id))}`;
}

/** Hand-off for hosts that only a browser can download: the PDF parser. */
export function buildUploadHref(entry: Pick<ArchiveEntry, 'id'>): string {
  return `/pdf-parser?scraped=${encodeURIComponent(String(entry.id))}`;
}

/** The right "Take online" route for this file. */
export function takeOnlineHref(entry: Pick<ArchiveEntry, 'id' | 'url'>): string {
  return importModeFor(entry.url) === 'upload' ? buildUploadHref(entry) : buildImportHref(entry);
}

/** Build the home deep link that starts a saved test right away. */
export function buildStartTestHref(testId: string): string {
  return `/?test=${encodeURIComponent(testId)}`;
}
