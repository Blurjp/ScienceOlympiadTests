/**
 * The tournament archive: tests that tournaments publish on their own Google
 * Drive, listed by season, tournament and event. Only links are held here;
 * the files stay with the tournament that owns them.
 *
 * Imported by client components, so it stays free of data and server code.
 * The data is data/drive-archive.json, read by lib/drive-archive-data.ts.
 */

export type DriveFileType = 'test' | 'key' | 'answer_sheet' | 'other';
export type DriveDivision = 'B' | 'C' | 'BC';

export interface DriveFile {
  name: string;
  url: string;
  type: DriveFileType;
  event: string | null;
  division: DriveDivision | null;
  /** Set on a test that has an answer key: its id for "Take online". */
  onlineId?: string;
}

export interface DriveTournamentSummary {
  id: string;
  name: string;
  year: number | null;
  division: DriveDivision | null;
  /** The tournament's own folder or page. */
  url: string;
  /** Files listed here; 0 when only the folder link is known. */
  files: number;
  tests: number;
  events: string[];
}

export interface DriveEventFiles {
  event: string;
  division: DriveDivision | null;
  files: DriveFile[];
}

export const DRIVE_TYPE_LABELS: Record<DriveFileType, string> = {
  test: 'Test',
  key: 'Answer key',
  answer_sheet: 'Answer sheet',
  other: 'Other',
};

const TYPE_ORDER: DriveFileType[] = ['test', 'key', 'answer_sheet', 'other'];

/** The page that turns a listed test into an online one. */
export function takeOnlineHref(fileId: string): string {
  return `/test-archive/take?file=${encodeURIComponent(fileId)}`;
}

/** "2026" is the 2025-26 season. */
export function seasonLabel(year: number | null): string {
  return year ? `${year - 1}-${String(year).slice(2)} season` : 'Season not recorded';
}

/** The name without the year and division, which are shown separately. */
export function tournamentTitle(name: string): string {
  return name.replace(/^20\d\d\s+/, '').replace(/\s+(B\/C|B|C)$/, '').trim();
}

export function matchesDivision(value: DriveDivision | null, wanted: 'B' | 'C'): boolean {
  // An unrecorded division is not evidence that the file is the wrong one
  return value === null || value === 'BC' || value === wanted;
}

/** One tournament's files grouped by event, tests first within each. */
export function groupByEvent(files: DriveFile[]): DriveEventFiles[] {
  const groups = new Map<string, DriveEventFiles>();
  for (const file of files) {
    if (!file.event) continue;
    const key = `${file.event}|${file.division ?? ''}`;
    const group = groups.get(key) ?? { event: file.event, division: file.division, files: [] };
    group.files.push(file);
    groups.set(key, group);
  }
  const list = Array.from(groups.values());
  for (const group of list) {
    group.files.sort(
      (a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || a.name.localeCompare(b.name)
    );
  }
  return list.sort(
    (a, b) => a.event.localeCompare(b.event) || (a.division ?? '').localeCompare(b.division ?? '')
  );
}
