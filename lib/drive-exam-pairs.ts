/**
 * Which answer key and image sheet belong to a tournament's test, read from
 * file names within one event and division. A test whose key is not clear is
 * not offered online: scoring it against another part's key would be worse
 * than sending the student to the originals.
 */
import type { DriveFileType } from './drive-archive';

export interface ArchiveFile {
  id: string;
  kind: 'pdf' | 'doc' | 'slides' | 'file';
  name: string;
  type: DriveFileType;
}

// Listed as tests by their names, but not something to answer questions on
const NOT_A_TEST =
  /sheet|checklist|instruction|rubric|zipgrade|bubble|scantron|template|report|materials|supplies|formula|reference|tables|practical/i;
const PICTURES = /image|picture|figure|photo/i;
const STATION_PICTURES = /image|picture|figure|photo|specimen|diagram|stations?\b/i;
const FILLER = new Set(
  'key keys answer answers answerkey test tests exam image images sheet picture pictures copy of the and final pdf docx b c bc div division invitational invite'.split(' ')
);

const words = (name: string) =>
  name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !FILLER.has(word));

const ROMAN: Record<string, string> = { i: '1', ii: '2', iii: '3', iv: '4', v: '5' };

/** "Part II" and "Part 2" are the same part. */
function partOf(name: string): string | null {
  const match = /(?:part|section|volume|vol|pt)[\s_.-]*(\d+|iii|ii|iv|i|v|[a-e])(?![a-z0-9])/i.exec(name);
  if (!match) return null;
  const part = match[1].toLowerCase();
  return ROMAN[part] ?? part;
}

function similarity(a: string, b: string): number {
  const left = new Set(words(a));
  const right = new Set(words(b));
  const shared = Array.from(left).filter((word) => right.has(word)).length;
  const all = left.size + right.size - shared;
  return all === 0 ? 1 : shared / all;
}

/** The candidate whose name is closest, or null when two are equally close. */
function closest(test: ArchiveFile, candidates: ArchiveFile[]): ArchiveFile | null {
  const part = partOf(test.name);
  const fitting = candidates.filter((file) => {
    const other = partOf(file.name);
    return other === null || other === part;
  });
  const ranked = fitting
    .map((file) => ({ file, score: similarity(test.name, file.name) }))
    .sort((a, b) => b.score - a.score);
  const [first, second] = ranked;
  if (!first) return null;
  // The same name twice is the same document in two formats
  const tied = second && second.score === first.score;
  if (tied && words(first.file.name).join(' ') !== words(second.file.name).join(' ')) return null;
  return first.file;
}

/** Drive can hand these over as a PDF; Word files it cannot. */
const readable = (file: ArchiveFile) => file.kind !== 'file';

export function pairExam(
  test: ArchiveFile,
  siblings: ArchiveFile[]
): { test: ArchiveFile; key: ArchiveFile; images: ArchiveFile | null } | null {
  if (test.type !== 'test' || !readable(test) || NOT_A_TEST.test(test.name)) return null;
  const others = siblings.filter((file) => file.id !== test.id && readable(file));
  const key = closest(test, others.filter((file) => file.type === 'key'));
  if (!key) return null;
  const images = closest(
    test,
    others.filter(
      (file) =>
        (file.type === 'other' && STATION_PICTURES.test(file.name)) ||
        (file.type === 'test' && PICTURES.test(file.name))
    )
  );
  return { test, key, images };
}
