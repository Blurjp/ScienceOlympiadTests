/**
 * Reading event, division and type from real names tournaments use on Drive.
 */
import { divisionOf, eventOf, fileTypeOf, studyFileKind } from '@/lib/drive-archive-parser';

const PDF = 'application/pdf';

describe('eventOf', () => {
  test.each([
    [[], 'Archimedean Anatomy and Physiology Exam.pdf', 'Anatomy and Physiology'],
    [['Machines'], 'MIT26_MachinesCAnswerSheet.pdf', 'Machines'],
    [['Division B', 'Heredity B'], 'KEY.pdf', 'Heredity'],
    [['Designer Genes C'], 'Heredity questions.pdf', 'Designer Genes'],
    [["Can't Judge A Powder B"], 'test.pdf', "Can't Judge a Powder"],
    [[], 'RFTS Image Sheet.docx', 'Reach for the Stars'],
    [[], 'Rocket Science exam.pdf', null],
    [['Trial'], 'MIT Scavenger Hunt.pdf', null],
  ])('%j %s', (path, name, expected) => {
    expect(eventOf(path, name)).toBe(expected);
  });
});

describe('fileTypeOf', () => {
  test.each([
    [[], 'Circuit Lab B - TEST.pdf', 'test'],
    [[], 'Circuit Lab B - ANSWER_KEY.docx', 'key'],
    [[], 'Astronomy Answer Sheet.pdf', 'answer_sheet'],
    [[], 'Astronomy Answer Sheet KEY.pdf', 'key'],
    [[], 'MIT26_MachinesCAnswerSheet.pdf', 'answer_sheet'],
    [[], 'Codebusters - Reference Sheet.pdf', 'other'],
    [['Answer Keys'], 'Fossils C.pdf', 'key'],
    [['Tests and Keys'], 'Meteorology B.pdf', 'test'],
    [['Forensics'], 'README', 'other'],
  ])('%j %s', (path, name, expected) => {
    expect(fileTypeOf(path, name)).toBe(expected);
  });
});

describe('divisionOf', () => {
  test('a single-division tournament settles it', () => {
    expect(divisionOf(['Division B'], 'x.pdf', 'C')).toBe('C');
  });
  test('otherwise the file name, then its folder, then the tournament', () => {
    expect(divisionOf(['Division B'], 'Optics C.pdf', 'BC')).toBe('C');
    expect(divisionOf(['Division B', 'Optics'], 'Test.pdf', 'BC')).toBe('B');
    expect(divisionOf(['Ecology B/C'], 'Test.pdf', null)).toBe('BC');
    expect(divisionOf(['Optics'], 'Test.pdf', null)).toBeNull();
  });
});

describe('studyFileKind', () => {
  test('keeps documents students can study from', () => {
    expect(studyFileKind(['Optics'], 'Test.pdf', PDF)).toBe('pdf');
    expect(studyFileKind([], 'Test', 'application/vnd.google-apps.document')).toBe('doc');
    expect(studyFileKind(['TESTS/KEYS/SPREAD SHEETS'], 'Optics Test.pdf', PDF)).toBe('pdf');
  });
  test("drops results, competitors' work, and other formats", () => {
    expect(studyFileKind(['Score Distributions'], 'Optics C.pdf', PDF)).toBeNull();
    expect(studyFileKind(['Winchester High School'], 'Tower.pdf', PDF)).toBeNull();
    expect(studyFileKind(['Competitor Solutions'], 'Build.pdf', PDF)).toBeNull();
    expect(studyFileKind([], 'photo.png', 'image/png')).toBeNull();
  });
});
