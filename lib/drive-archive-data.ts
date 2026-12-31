/**
 * Server-side reads of data/drive-archive.json, the index of tests that
 * tournaments publish on Google Drive. Built by scripts/index-drive-archive.js.
 */
import {
  groupByEvent,
  matchesDivision,
  type DriveDivision,
  type DriveEventFiles,
  type DriveFile,
  type DriveFileType,
  type DriveTournamentSummary,
} from './drive-archive';
import { pairExam, type ArchiveFile } from './drive-exam-pairs';

type FileRow = [id: string, kind: ArchiveFile['kind'], name: string, type: DriveFileType, event: string | null, division: DriveDivision | null];

interface DriveArchiveData {
  updatedAt: string;
  attribution: string;
  attributionUrl: string;
  tournaments: {
    id: string;
    name: string;
    year: number | null;
    division: DriveDivision | null;
    url: string;
    files: FileRow[];
  }[];
}

// Bundled with require: a typed import would make the compiler infer the
// type of every one of its thousands of rows
const archive = require('../data/drive-archive.json') as DriveArchiveData;

/** Files no event could be read for, such as one-off trial events. */
export const OTHER_EVENTS = 'Other events';

function fileUrl(id: string, kind: FileRow[1]): string {
  if (kind === 'doc') return `https://docs.google.com/document/d/${id}/view`;
  if (kind === 'slides') return `https://docs.google.com/presentation/d/${id}/view`;
  return `https://drive.google.com/file/d/${id}/view`;
}

const toArchiveFile = ([id, kind, name, type]: FileRow): ArchiveFile => ({ id, kind, name, type });

/** The files that belong to the same event and division as this one. */
function siblings(files: FileRow[], file: FileRow): ArchiveFile[] {
  return files.filter((f) => f[4] === file[4] && f[5] === file[5]).map(toArchiveFile);
}

// Judged on something built, written or carried out, not on answers
const NOT_ON_PAPER = new Set([
  'Engineering CAD',
  'Experimental Design',
  'Hovercraft',
  'Write It CAD It',
  'Write It Do It',
]);

/** The test with its key and image sheet, when it can be taken online. */
function examOf(files: FileRow[], file: FileRow) {
  // Without an event, files of unrelated events are lumped together
  if (file[3] !== 'test' || !file[4] || NOT_ON_PAPER.has(file[4])) return null;
  return pairExam(toArchiveFile(file), siblings(files, file));
}

function toFile(row: FileRow, _index: number, all: FileRow[]): DriveFile {
  const [id, kind, name, type, event, division] = row;
  return {
    name,
    type,
    division,
    event: event ?? OTHER_EVENTS,
    url: fileUrl(id, kind),
    ...(examOf(all, row) ? { onlineId: id } : {}),
  };
}

export interface DriveExam {
  test: ArchiveFile;
  key: ArchiveFile;
  images: ArchiveFile | null;
  url: string;
  event: string;
  division: DriveDivision | null;
  tournament: string;
  year: number | null;
}

/** A listed test that can be taken online, by its Drive file id. */
export function getDriveExam(id: string): DriveExam | null {
  for (const t of archive.tournaments) {
    const row = t.files.find((f) => f[0] === id);
    const exam = row && examOf(t.files, row);
    if (!row || !exam) continue;
    return {
      ...exam,
      url: fileUrl(row[0], row[1]),
      event: row[4] as string,
      division: row[5] ?? t.division,
      tournament: t.name,
      year: t.year,
    };
  }
  return null;
}

/** Any listed file; ids that are not in the index are never downloaded. */
export function getDriveFile(id: string): ArchiveFile | null {
  for (const t of archive.tournaments) {
    const row = t.files.find((f) => f[0] === id);
    if (row) return toArchiveFile(row);
  }
  return null;
}

let summaries: DriveTournamentSummary[] | null = null;

/** Every tournament, newest season first. */
export function getDriveTournaments(): DriveTournamentSummary[] {
  summaries ??= archive.tournaments.map((t) => ({
    id: t.id,
    name: t.name,
    year: t.year,
    division: t.division,
    url: t.url,
    files: t.files.length,
    tests: t.files.filter((f) => f[3] === 'test').length,
    events: Array.from(new Set(t.files.map((f) => f[4]).filter((e): e is string => e !== null))).sort(),
  }));
  return summaries;
}

export function getDriveArchiveTotals(): { tournaments: number; files: number; events: number } {
  return {
    tournaments: archive.tournaments.length,
    files: archive.tournaments.reduce((sum, t) => sum + t.files.length, 0),
    events: new Set(getDriveTournaments().flatMap((t) => t.events)).size,
  };
}

/** One tournament's files by event, or null when there is no such one. */
export function getDriveTournamentFiles(id: string, division?: 'B' | 'C'): DriveEventFiles[] | null {
  const tournament = archive.tournaments.find((t) => t.id === id);
  if (!tournament) return null;
  const files = tournament.files.map(toFile);
  return groupByEvent(division ? files.filter((f) => matchesDivision(f.division, division)) : files);
}

/** One event's files in every tournament that has it, keyed by tournament. */
export function getDriveEventFiles(event: string, division?: 'B' | 'C'): Record<string, DriveEventFiles[]> {
  const result: Record<string, DriveEventFiles[]> = {};
  for (const t of archive.tournaments) {
    const files = t.files
      .filter((f) => f[4] === event && (!division || matchesDivision(f[5], division)))
      .map(toFile);
    if (files.length > 0) result[t.id] = groupByEvent(files);
  }
  return result;
}
