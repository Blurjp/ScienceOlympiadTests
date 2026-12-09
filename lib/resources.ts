// Curated external archives where competitors can find real past
// Science Olympiad tournament tests and answer keys. Scioly.org's
// policy is that Test Exchange files are shared for training use
// only - event supervisors should not copy them for new tournaments.

export type ResourceCost = 'Free' | 'Free account' | 'Paid';

export interface ResourceLink {
  /** Display name of the resource. */
  name: string;
  /** Absolute https URL of the resource home page. */
  url: string;
  /** One or two sentences describing what the resource offers. */
  description: string;
  /** Whether an account or payment is required. */
  cost: ResourceCost;
}

export interface ResourceCategory {
  /** Stable id used as a React key and anchor slug. */
  id: string;
  title: string;
  blurb: string;
  links: readonly ResourceLink[];
}

export const RESOURCE_CATEGORIES: readonly ResourceCategory[] = [
  {
    id: 'test-archives',
    title: 'Community test archives',
    blurb:
      'The largest collections of real past tournament tests and answer keys, uploaded and shared by the Science Olympiad community.',
    links: [
      {
        name: 'Scioly.org Test Exchange',
        url: 'https://scioly.org/tests/',
        description:
          'The biggest community archive of real past tests and answer keys - regionals, states, nationals, and invitationals. Browse or search by division, event, and year.',
        cost: 'Free account',
      },
      {
        name: 'Scioly.org Test Exchange Archive',
        url: 'https://scioly.org/wiki/Test_Exchange_Archive',
        description:
          'The archive for older tests that were rotated off the main exchange, reaching back to the early seasons of the program.',
        cost: 'Free',
      },
      {
        name: 'OlyPrep Library',
        url: 'https://olyprep.com/library',
        description:
          'An aggregator that links out to several Science Olympiad test archives and preparation portals in one place.',
        cost: 'Free',
      },
    ],
  },
  {
    id: 'official',
    title: 'Official Science Olympiad',
    blurb:
      'Released by Science Olympiad Inc. itself - the authoritative source for rules and officially published tournament tests.',
    links: [
      {
        name: 'Science Olympiad Official Site',
        url: 'https://www.soinc.org/',
        description:
          'Official event pages, season announcements, and the free Division B and C Rules Manuals released as PDFs each season.',
        cost: 'Free account',
      },
      {
        name: 'Science Olympiad Store',
        url: 'https://store.soinc.org/',
        description:
          'Sells officially released digital test packets from past tournaments - typically the highest-quality, best-formatted real tests available.',
        cost: 'Paid',
      },
    ],
  },
  {
    id: 'community',
    title: 'Community guides & forums',
    blurb: 'Study resources built by competitors and alumni to help you prepare smarter between tests.',
    links: [
      {
        name: 'Scioly.org Wiki',
        url: 'https://scioly.org/wiki/',
        description:
          'Community-maintained event pages with topic outlines, strategy tips, and links to further reading for nearly every event.',
        cost: 'Free',
      },
      {
        name: 'Scioly.org Forums',
        url: 'https://scioly.org/forums/',
        description:
          'Active discussion boards run by competitors and alumni - ask questions, trade study strategies, and follow season news.',
        cost: 'Free',
      },
    ],
  },
  {
    id: 'regional',
    title: 'Regional & team archives',
    blurb:
      'Smaller collections published by individual tournaments, teams, and alumni groups. Coverage varies but often includes coaching clinic materials.',
    links: [
      {
        name: 'Austin Science Olympiad Resources',
        url: 'https://www.atxscioly.org/resources',
        description:
          'Past tests, answer keys, and coaching clinic handouts published by the Austin, Texas Science Olympiad organizing team.',
        cost: 'Free',
      },
    ],
  },
];

/**
 * Maps each event name (as used in DEFAULT_TOPICS) to its Scioly.org
 * wiki event page name (spaces become underscores). Each wiki event
 * page links to that event's past tests on the Test Exchange. Page
 * names were verified against the wiki - keep this map explicit so a
 * renamed wiki page shows up in tests instead of shipping a dead link.
 */
export const EVENT_WIKI_PATHS: Record<string, string> = {
  'Anatomy and Physiology': 'Anatomy_and_Physiology',
  'Astronomy': 'Astronomy',
  'Botany': 'Botany',
  'Chemistry Lab': 'Chemistry_Lab',
  'Circuit Lab': 'Circuit_Lab',
  'Codebusters': 'Codebusters',
  'Crime Busters': 'Crime_Busters',
  'Designer Genes': 'Designer_Genes',
  'Disease Detectives': 'Disease_Detectives',
  'Dynamic Planet': 'Dynamic_Planet',
  'Ecology': 'Ecology',
  'Experimental Design': 'Experimental_Design',
  'Fermi Questions': 'Fermi_Questions',
  'Food Science': 'Food_Science',
  'Forensics': 'Forensics',
  'Fossils': 'Fossils',
  'Heredity': 'Heredity',
  'Machines': 'Machines',
  'Meteorology': 'Meteorology',
  'Microbe Mission': 'Microbe_Mission',
  'Optics': 'Optics',
  'Ornithology': 'Ornithology',
  'Protein Modeling': 'Protein_Modeling',
  'Reach for the Stars': 'Reach_for_the_Stars',
  'Remote Sensing': 'Remote_Sensing',
  'Rocks and Minerals': 'Rocks_and_Minerals',
  'Solar System': 'Solar_System',
  'Thermodynamics': 'Thermodynamics',
  'Tower': 'Tower',
  'Water Quality': 'Water_Quality',
  'Wind Power': 'Wind_Power',
  'Write It Do It': 'Write_It_Do_It',
};

/**
 * Scioly.org wiki URL for an event, which links to that event's past
 * tests on the Test Exchange. Returns undefined for unknown topics so
 * callers can degrade gracefully (no dead deep links).
 */
export function eventWikiUrl(topic: string): string | undefined {
  const page = EVENT_WIKI_PATHS[topic];
  return page ? `https://scioly.org/wiki/${page}` : undefined;
}
