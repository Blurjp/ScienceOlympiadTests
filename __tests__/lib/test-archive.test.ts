/**
 * Tests for the pure helpers in lib/test-archive.ts.
 *
 * The archived rows were scraped from the scioly.org wiki: file links are
 * site-relative paths (/w/images/...), the link text is usually a bare
 * "Test" or "Key", and scioly.org only serves files to a browser. These
 * helpers turn that into something the UI can show and act on.
 */
import {
  archiveFileName,
  buildImportHref,
  buildUploadHref,
  hasDivisionFilter,
  hasYearFilter,
  importModeFor,
  normalizeDivision,
  resolveArchiveUrl,
  takeOnlineHref,
  type ScrapedArchiveFacets,
} from '@/lib/test-archive';

describe('archive filter availability', () => {
  const sparse: ScrapedArchiveFacets = {
    topics: ['Astronomy'],
    total: 100,
    years: [],
    divisions: [],
    withYear: 0,
    withDivision: 0,
  };

  test('a filter stays hidden while too few files record the value', () => {
    expect(hasYearFilter({ ...sparse, withYear: 39, years: [{ year: 2019, count: 39 }, { year: 2018, count: 0 }] })).toBe(false);
    expect(hasDivisionFilter({ ...sparse, withDivision: 39, divisions: [{ division: 'B', count: 39 }] })).toBe(false);
  });

  test('a filter appears at 40% coverage', () => {
    expect(hasYearFilter({ ...sparse, withYear: 40, years: [{ year: 2019, count: 30 }, { year: 2018, count: 10 }] })).toBe(true);
    expect(hasDivisionFilter({ ...sparse, withDivision: 40, divisions: [{ division: 'B', count: 40 }] })).toBe(true);
  });

  test('one recorded season is not a choice, so the season filter stays hidden', () => {
    expect(hasYearFilter({ ...sparse, withYear: 100, years: [{ year: 2019, count: 100 }] })).toBe(false);
  });

  test('never on an empty archive or missing facets', () => {
    expect(hasYearFilter(null)).toBe(false);
    expect(hasDivisionFilter({ ...sparse, total: 0, withYear: 0 })).toBe(false);
  });
});

describe('resolveArchiveUrl', () => {
  test('prefixes site-relative wiki paths with the scioly.org origin', () => {
    expect(resolveArchiveUrl('/w/images/0/0c/Anatomy%2BB%2Btest.pdf')).toBe(
      'https://scioly.org/w/images/0/0c/Anatomy%2BB%2Btest.pdf'
    );
    expect(resolveArchiveUrl('/wiki/File:Chem_Tests_C_Jacobi.pdf')).toBe(
      'https://scioly.org/wiki/File:Chem_Tests_C_Jacobi.pdf'
    );
    expect(resolveArchiveUrl('w/images/a.pdf')).toBe('https://scioly.org/w/images/a.pdf');
  });

  test('leaves absolute URLs alone, so applying it twice is harmless', () => {
    const absolute = 'https://scioly.org/w/images/0/0c/a.pdf';
    expect(resolveArchiveUrl(absolute)).toBe(absolute);
    expect(resolveArchiveUrl(resolveArchiveUrl('/w/images/0/0c/a.pdf'))).toBe(absolute);
    expect(resolveArchiveUrl('https://drive.google.com/file/d/1/view')).toBe(
      'https://drive.google.com/file/d/1/view'
    );
  });

  test('returns an empty string for missing links', () => {
    expect(resolveArchiveUrl('')).toBe('');
    expect(resolveArchiveUrl(null)).toBe('');
    expect(resolveArchiveUrl(undefined)).toBe('');
  });
});

describe('archiveFileName', () => {
  test('decodes the last path segment and tidies separators', () => {
    expect(
      archiveFileName({ url: '/w/images/1/1c/Anatomy_Division_B_Answer_Sheet-_Regionals.pdf', title: 'Answer Sheet' })
    ).toBe('Anatomy Division B Answer Sheet - Regionals');
    expect(archiveFileName({ url: '/w/images/0/0c/Anatomy%2BB%2Btest.pdf' })).toBe('Anatomy B test');
    expect(archiveFileName({ url: '/w/images/0/0e/2007_wsu_lab1_Answer_key.pdf' })).toBe('2007 wsu lab1 Answer key');
  });

  test('falls back to the link text when the link is not a direct file', () => {
    expect(
      archiveFileName({ url: 'https://drive.google.com/file/d/1abc/view?usp=sharing', title: 'MIT Invitational Test' })
    ).toBe('MIT Invitational Test');
  });

  test('uses the file page name for /wiki/File: links', () => {
    expect(archiveFileName({ url: '/wiki/File:Chem_Tests_C_Jacobi.pdf', title: 'Tests' })).toBe(
      'Chem Tests C Jacobi'
    );
  });

  test('never returns an empty label', () => {
    expect(archiveFileName({ url: 'https://drive.google.com/drive/folders/1' })).toBe('Archived file');
  });
});

describe('importModeFor', () => {
  test('scioly.org answers server downloads with a challenge page, so those go through the upload flow', () => {
    expect(importModeFor('/w/images/0/0c/x.pdf')).toBe('upload');
    expect(importModeFor('https://scioly.org/w/images/x.pdf')).toBe('upload');
    expect(importModeFor('https://www.scioly.org/w/images/x.pdf')).toBe('upload');
  });

  test('other hosts go through the URL importer', () => {
    expect(importModeFor('https://drive.google.com/file/d/1/view')).toBe('server');
    expect(importModeFor('https://www.princeton.edu/~edu/x.pdf')).toBe('server');
  });

  test('lookalike hosts are not treated as scioly.org', () => {
    expect(importModeFor('https://notscioly.org/w/x.pdf')).toBe('server');
  });
});

describe('take-online hand-off links', () => {
  test('route by what the server can download', () => {
    expect(takeOnlineHref({ id: 42, url: '/w/images/x.pdf' })).toBe('/pdf-parser?scraped=42');
    expect(takeOnlineHref({ id: 7, url: 'https://drive.google.com/file/d/1/view' })).toBe('/import?scraped=7');
    expect(buildUploadHref({ id: 42 })).toBe('/pdf-parser?scraped=42');
    expect(buildImportHref({ id: 42 })).toBe('/import?scraped=42');
  });
});

describe('normalizeDivision', () => {
  test('accepts the values found in the data and rejects everything else', () => {
    expect(normalizeDivision('B')).toBe('B');
    expect(normalizeDivision(' c ')).toBe('C');
    expect(normalizeDivision('BC')).toBe('BC');
    expect(normalizeDivision('B/C')).toBe('BC');
    expect(normalizeDivision('Division B')).toBeNull();
    expect(normalizeDivision(null)).toBeNull();
  });
});
