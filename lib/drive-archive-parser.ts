/**
 * Reads event, division and file type out of the names tournaments give the
 * files and folders they publish on Google Drive.
 *
 * Used by scripts/index-drive-archive.js to build data/drive-archive.json.
 * A file is only given an event its name or folder states; anything else is
 * left without one, and stays reachable through the tournament's folder.
 */
import type { DriveFileType } from './drive-archive';

const EVENT_RULES: [string, RegExp][] = [
  // Specific names first: several contain a more general event's name
  ['Environmental Chemistry', /\benviro(nmental)? ?chem/],
  ['Physical Science Lab', /\bphys(ical)? sci(ence)? lab\b/],
  ['Reach for the Stars', /\breach (for )?the stars\b|\brfts\b|astronomyrfts/],
  ['Solar System', /\bsolar ?sys(tem)?\b/],
  ['Solar Power', /\bsolar power\b/],
  ['Astronomy', /\bastro(nomy)?\b/],
  ['Anatomy and Physiology', /\banat(omy)?\b|\ba ?(and|n) ?p\b|\banp\b|\banatphys\b|anatomy ?and ?physiology|anatomyphysiology/],
  ["Can't Judge a Powder", /\bjudge a powder\b|\bcjap\b|\bpowder\b/],
  ['Chemistry Lab', /\bchem(istry)? ?lab\b|\bchem\b|\bchemistry\b/],
  ['Circuit Lab', /\bcircuits? ?(lab)?\b|\bcircuitlab\b/],
  ['Codebusters', /\bcode ?busters?\b/],
  ['Crime Busters', /\bcrime ?busters?\b/],
  ['Crave the Wave', /\bcrave the wave\b/],
  ['Designer Genes', /\bdesigner ?(genes?|heredity)\b|\bdesigner\b/],
  ['Heredity', /\bheredity\b/],
  ['Disease Detectives', /\bdisease ?(detectives?l?)?\b|\bepidemiology\b/],
  ['Dynamic Planet', /\bdynamic ?planet\b|\bdyn ?planet\b|\bdyplan\b/],
  ['Green Generation', /\bgreen ?gen(eration)?\b/],
  ['Ecology', /\becology\b/],
  ['Entomology', /\bentomology\b|\bento\b/],
  ['Experimental Design', /\bexperimental ?design\b|\bexp(erimental)? ?des(ign)?\b|\bexperi\b/],
  ['Fermi Questions', /\bfermi\b/],
  ['Food Science', /\bfood ?sci(ence)?\b/],
  ['Forensics', /\bforensics?\b/],
  ['Forestry', /\bforestry\b/],
  ['Fossils', /\bfossils?\b/],
  ['Geologic Mapping', /\bgeo(logic(al)?)? ?map(ping|s)?\b/],
  ['Herpetology', /\bherp(etology)?\b/],
  ['Hovercraft', /\bhovercraft\b/],
  ['Machines', /\b(simple |compound )?machines\b/],
  ['Materials Science', /\bmaterials? ?sci(ence)?\b|\bmat ?sci\b/],
  ['Meteorology', /\bmeteorology\b|\bmeteo\b/],
  ['Metric Mastery', /\bmetric ?master(y)?\b/],
  ['Microbe Mission', /\bmicrobe(s| ?mission)?\b/],
  ['Optics', /\boptics\b/],
  ['Ornithology', /\bornith(ology)?\b/],
  ['Potions and Poisons', /\bpotions?\b/],
  ['Protein Modeling', /\bprotein ?model(l?ing)?\b/],
  ['Remote Sensing', /\bremote ?sens(ing)?\b/],
  ['Road Scholar', /\broad ?scholar\b/],
  ['Rocks and Minerals', /\brocks?\b(?!et)|\bminerals?\b/],
  ['Sounds of Music', /\bsounds? of music\b/],
  ['Thermodynamics', /\bthermo(dynamics)?\b/],
  ['Water Quality', /\bwater ?quality\b/],
  ['Wind Power', /\bwind ?power\b/],
  ['WiFi Lab', /\bwi ?fi ?lab\b/],
  ['Write It CAD It', /\bwrite ?it ?cad ?it\b|\bwici\b/],
  ['Write It Do It', /\bwrite ?it ?do ?it\b|\bwidi\b/],
  ['Detector Building', /\bdetector ?building\b/],
  ['Density Lab', /\bdensity ?lab\b/],
  ['Botany', /\bbotany\b/],
  ['Bio Process Lab', /\bbio ?process( ?lab)?\b/],
  ['Cell Biology', /\bcell ?bio(logy)?\b/],
  ['Engineering CAD', /\bengineering ?cad\b/],
  ['Fast Facts', /\bfast ?facts\b/],
  ["It's About Time", /\bits? s? ?about ?time\b/],
  ['Mission Possible', /\bmission ?possible\b/],
  ['Data Science', /\bdata ?science\b/],
  ['Cybersecurity', /\bcyber ?security\b/],
];

/** Lower-cased words: case changes, punctuation and digits all separate. */
export function normalizeName(value: string): string {
  return value
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim();
}

function eventIn(name: string): string | null {
  // "Can't" may have lost its apostrophe or been split by one
  const text = normalizeName(name);
  if (!text) return null;
  return EVENT_RULES.find(([, rule]) => rule.test(text))?.[0] ?? null;
}

/** The nearest folder that names an event decides; then the file name. A
 * folder is deliberate, while file names mention other events in passing. */
export function eventOf(path: string[], name: string): string | null {
  for (let i = path.length - 1; i >= 0; i--) {
    const event = eventIn(path[i]);
    if (event) return event;
  }
  return eventIn(name);
}

export function divisionIn(value: string): 'B' | 'C' | 'BC' | null {
  const text = value.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ');
  if (/(^|[^A-Za-z])(B ?[/&+-] ?C|BC|B and C)(?![A-Za-z])/.test(text)) return 'BC';
  const b = /(^|[^A-Za-z'’])B(?![A-Za-z'’])/.test(text) || /\bdiv(ision)?\.? ?b\b/i.test(text);
  const c = /(^|[^A-Za-z'’])C(?![A-Za-z'’])/.test(text) || /\bdiv(ision)?\.? ?c\b/i.test(text);
  if (b && c) return 'BC';
  return b ? 'B' : c ? 'C' : null;
}

/** File name first, then nearest folder, then the tournament as a whole. */
export function divisionOf(path: string[], name: string, tournament: 'B' | 'C' | 'BC' | null): 'B' | 'C' | 'BC' | null {
  if (tournament === 'B' || tournament === 'C') return tournament;
  for (const part of [name, ...[...path].reverse()]) {
    const division = divisionIn(part);
    if (division) return division;
  }
  return tournament;
}

/** Results, competitors' own work and paperwork: not study material, and
 * some of it is about students. Matched on the file and every folder. */
const NOT_STUDY_MATERIAL =
  /\b(histograms?|distributions?|stat(s|istics)|scores?|scoresheets?|scoring (sheet|spreadsheet)|results?|rankings?|rosters?|feedback|competitors?|submissions?|student (work|responses?)|(question|team) responses|photos?|photographs|screenshots?|high school|middle school|contact info|check ?in|sign ?in|schedule|waivers?|troll|brainrot)\b/;

const DOCUMENT_TYPES: Record<string, 'pdf' | 'doc' | 'slides' | 'file'> = {
  'application/pdf': 'pdf',
  'application/vnd.google-apps.document': 'doc',
  'application/vnd.google-apps.presentation': 'slides',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'file',
  'application/msword': 'file',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'file',
};

export type DriveFileKind = 'pdf' | 'doc' | 'slides' | 'file';

/** How a file opens on Drive, or null when it is not study material. */
export function studyFileKind(path: string[], name: string, mime: string): DriveFileKind | null {
  const kind = DOCUMENT_TYPES[mime];
  if (!kind) return null;
  if ([name, ...path].some((part) => NOT_STUDY_MATERIAL.test(normalizeName(part)))) return null;
  return kind;
}

function typeIn(value: string): DriveFileType | null {
  const text = normalizeName(value);
  // "Answer Sheet KEY" is a key; "Exam and Key" gives the answers away too
  if (/\b(keys?|solutions?|answers|ans ?key|answerkey|ak|rubric)\b/.test(text) && !/\banswers? (sheets?|booklet|packet|document)\b(?!.*\bkeys?\b)/.test(text)) {
    return 'key';
  }
  if (/\b(answers?|response|answ?) ?(sheets?|booklets?|packets?|documents?|forms?|pages?)\b|\banswersheet\b/.test(text)) return 'answer_sheet';
  if (/\b(images?|image ?sheets?|figures?|pictures?|diagrams?|maps?|resources?|references?|reference sheet|formula|notes?|instructions?|supplement(al|ary)?|slides?|checklist|rules|prompt|scenario|character|profiles?|materials? list|read ?me|stations?|directions|explanations?|cover ?(sheet|page)?|periodic table|data ?sheet)\b/.test(text)) {
    return 'other';
  }
  if (/\b(tests?|exams?|booklets?|questions?|packets?|written|mcq|frq)\b|(test|exam)$/.test(text)) return 'test';
  return null;
}

/** File name first; a folder such as "Answer Keys" only fills a silence. A
 * file named only for its event ("Meteorology B.pdf") is the test itself. */
export function fileTypeOf(path: string[], name: string): DriveFileType {
  const own = typeIn(name);
  if (own) return own;
  for (let i = path.length - 1; i >= 0; i--) {
    const text = normalizeName(path[i]);
    const isKey = /\bkeys?\b|\banswers\b/.test(text);
    const isTest = /\b(tests?|exams?)\b/.test(text);
    // "Tests and Keys" says nothing about which one this is
    if (isKey && isTest) continue;
    const type = typeIn(path[i]);
    if (type) return type;
  }
  return eventIn(name) ? 'test' : 'other';
}
