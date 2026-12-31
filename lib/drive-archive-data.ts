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

type FileRow = [id: string, kind: 'pdf' | 'doc' | 'slides' | 'file', name: string, type: DriveFileType, event: string | null, division: DriveDivision | null];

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

function toFile([id, kind, name, type, event, division]: FileRow): DriveFile {
  return { name, type, division, event: event ?? OTHER_EVENTS, url: fileUrl(id, kind) };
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
