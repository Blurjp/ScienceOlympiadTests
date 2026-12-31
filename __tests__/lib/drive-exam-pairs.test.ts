import { pairExam, type ArchiveFile } from '@/lib/drive-exam-pairs';
import { getDriveExam, getDriveFile, getDriveTournamentFiles, getDriveTournaments } from '@/lib/drive-archive-data';

const file = (name: string, type: ArchiveFile['type'], kind: ArchiveFile['kind'] = 'pdf'): ArchiveFile => ({
  id: name,
  kind,
  name,
  type,
});
const pair = (test: ArchiveFile, ...others: ArchiveFile[]) => {
  const exam = pairExam(test, [test, ...others]);
  return exam && [exam.key.name, exam.images?.name ?? null];
};

describe('pairing a test with its answer key', () => {
  test('takes the only key, and the image sheet', () => {
    expect(
      pair(
        file('Meteorology B - Test', 'test'),
        file('Meteorology B - Key', 'key'),
        file('Meteorology B - Image Sheet', 'other'),
        file('Meteorology B - Rules', 'other')
      )
    ).toEqual(['Meteorology B - Key', 'Meteorology B - Image Sheet']);
  });

  test('matches parts, however they are numbered', () => {
    const keys = [file('Metric Mastery Part I KEY', 'key'), file('Metric Mastery Part II KEY', 'key')];
    expect(pair(file('Metric Mastery Part 2 TEST', 'test'), ...keys)).toEqual(['Metric Mastery Part II KEY', null]);
    expect(pair(file('Metric Mastery Part III TEST', 'test'), ...keys)).toBeNull();
    // One key for the whole event covers each part
    expect(pair(file('Astronomy Part 1', 'test'), file('Astronomy Key', 'key'))).toEqual(['Astronomy Key', null]);
  });

  test('offers nothing when the key is missing or not clear', () => {
    const exam = file('Exam', 'test');
    expect(pair(exam)).toBeNull();
    expect(pair(exam, file('Stations Key', 'key'), file('Written Key', 'key'))).toBeNull();
    expect(pair(exam, file('Key', 'key', 'file'))).toBeNull();
  });

  test('the same key in two formats is one key', () => {
    expect(pair(file('Optics Test', 'test'), file('Optics Key', 'key'), file('Optics - KEY', 'key', 'doc'))).toEqual([
      'Optics Key',
      null,
    ]);
  });

  test('files that are not question papers are left out', () => {
    const key = file('Key', 'key');
    for (const name of ['Answer Sheet', 'Team Checklist', 'Live Practical Questions', 'Formula page']) {
      expect(pair(file(name, 'test'), key)).toBeNull();
    }
  });
});

describe('the archive index', () => {
  test('every offered test leads to an exam; nothing else does', () => {
    let offered = 0;
    for (const { id } of getDriveTournaments()) {
      for (const group of getDriveTournamentFiles(id) ?? []) {
        for (const listed of group.files) {
          if (!listed.onlineId) continue;
          offered++;
          expect(listed.type).toBe('test');
        }
      }
    }
    expect(offered).toBeGreaterThan(3000);
    expect(getDriveExam('not-listed')).toBeNull();
    expect(getDriveFile('not-listed')).toBeNull();
  });

  test('an exam carries its tournament, event and season', () => {
    const exam = getDriveExam('1bQgZqxv6nmJzh4lYv9IHM5dSlleDBzA1');
    expect(exam).toMatchObject({ event: 'Meteorology', division: 'B', year: 2024 });
    expect(exam?.key.name).toBe('Meteorology B - Key');
    expect(getDriveExam(exam!.key.id)).toBeNull();
    expect(getDriveFile(exam!.key.id)?.type).toBe('key');
  });
});
