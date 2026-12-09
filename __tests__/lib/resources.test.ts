/**
 * Structural checks for the curated resource data on the /resources
 * page and the per-event Scioly.org wiki deep links on event pages.
 * Whether a link still resolves is a human review process - these
 * tests keep the data shape honest so the pages always render and
 * every link is well-formed.
 */
import {
  RESOURCE_CATEGORIES,
  EVENT_WIKI_PATHS,
  eventWikiUrl,
} from '@/lib/resources';
import { DEFAULT_TOPICS } from '@/lib/default-topics';

describe('resource categories', () => {
  test('has at least one category', () => {
    expect(RESOURCE_CATEGORIES.length).toBeGreaterThan(0);
  });

  test('category ids are unique and slug-shaped', () => {
    const ids = RESOURCE_CATEGORIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    ids.forEach((id) => {
      expect(id).toMatch(/^[a-z0-9-]+$/);
    });
  });

  test.each(RESOURCE_CATEGORIES.map((c) => [c.id, c]))(
    'category %s has a title, blurb, and links',
    (_id, category) => {
      expect(category.title.length).toBeGreaterThan(3);
      expect(category.blurb.length).toBeGreaterThan(10);
      expect(category.links.length).toBeGreaterThan(0);
    },
  );

  const allLinks = RESOURCE_CATEGORIES.flatMap((c) => c.links);

  test('every link URL is https and unique', () => {
    const urls = allLinks.map((l) => l.url);
    expect(new Set(urls).size).toBe(urls.length);
    urls.forEach((url) => {
      expect(url).toMatch(/^https:\/\/[^/]+\//);
    });
  });

  test('every link has a substantive name and description', () => {
    allLinks.forEach((link) => {
      expect(link.name.length).toBeGreaterThan(3);
      expect(link.description.length).toBeGreaterThan(20);
    });
  });

  test('every link declares an allowed cost', () => {
    const allowed = ['Free', 'Free account', 'Paid'];
    allLinks.forEach((link) => {
      expect(allowed).toContain(link.cost);
    });
  });
});

describe('event wiki deep links', () => {
  test('every DEFAULT_TOPIC has a wiki path mapping', () => {
    DEFAULT_TOPICS.forEach((topic) => {
      expect(EVENT_WIKI_PATHS[topic]).toBeDefined();
    });
  });

  test('every mapped key is a real event', () => {
    Object.keys(EVENT_WIKI_PATHS).forEach((topic) => {
      expect(DEFAULT_TOPICS).toContain(topic);
    });
  });

  test('wiki page names are unique, underscore-shaped, and non-empty', () => {
    const pages = Object.values(EVENT_WIKI_PATHS);
    expect(new Set(pages).size).toBe(pages.length);
    pages.forEach((page) => {
      expect(page.length).toBeGreaterThan(0);
      // Wiki page names must not contain spaces (use underscores).
      expect(page).not.toMatch(/\s/);
      expect(page).toMatch(/^[A-Za-z0-9_().':-]+$/);
    });
  });

  test('eventWikiUrl builds an https wiki URL for a known event', () => {
    expect(eventWikiUrl('Anatomy and Physiology')).toBe(
      'https://scioly.org/wiki/Anatomy_and_Physiology',
    );
    expect(eventWikiUrl('Write It Do It')).toBe(
      'https://scioly.org/wiki/Write_It_Do_It',
    );
  });

  test('eventWikiUrl returns undefined for unknown events', () => {
    expect(eventWikiUrl('Not A Real Event')).toBeUndefined();
    expect(eventWikiUrl('')).toBeUndefined();
  });
});
