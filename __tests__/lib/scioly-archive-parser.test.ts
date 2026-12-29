/**
 * Tests for lib/scioly-archive-parser.ts, the parser behind the Test
 * Archive's PDF index (scraped_tests).
 *
 * The fixture mirrors how MediaWiki renders the scioly.org Test Exchange
 * Archive: headings carry the context (event, division, rotation topic with
 * its seasons in parentheses) while the link text is a bare "Test", "Key",
 * or "Answer Sheet". File names are the real shapes found in the data.
 */
import { parseTestExchangeHTML, isArchiveFileUrl } from '@/lib/scioly-archive-parser';

const ARCHIVE_PAGE = `
<div id="mw-navigation"><h3>Navigation</h3><a href="/wiki/index.php/Main_Page">Main page</a></div>
<h1 class="firstHeading mw-first-heading"><span class="mw-headline" id="Test_Exchange_Archive">Test Exchange Archive</span></h1>
<div id="mw-content-text">
<h2><span class="mw-headline" id="Anatomy_and_Physiology">Anatomy and Physiology</span><span class="mw-editsection"><a href="/wiki/index.php?title=Test_Exchange_Archive&amp;action=edit&amp;section=1" title="Edit section">edit</a></span></h2>
<h3><span class="mw-headline" id="Division_B">Division B</span></h3>
<h4><span class="mw-headline" id="Skeletal">Skeletal, Muscular, Integumentary (2016, 2020, 2021)</span></h4>
<ul>
  <li><a href="/w/images/1/1c/Anatomy_Division_B_Answer_Sheet-_Regionals.pdf" title="File:Anatomy Division B Answer Sheet- Regionals.pdf">Answer Sheet</a></li>
  <li><a href="/w/images/0/0c/PA_2014_state_exam_questions.pdf" class="internal" title="File:PA 2014 state exam questions.pdf">Test</a>
      <a href="https://drive.google.com/file/d/1abc/view?usp=sharing" class="external text" rel="nofollow">2016 Purdue Regional Key</a></li>
</ul>
<h3><span class="mw-headline" id="Division_C">Division C</span></h3>
<ul>
  <li><a href="/w/images/2/2a/2011_AP_UWM_Regionals.pdf">Test with Key</a></li>
</ul>
<h2><span class="mw-headline" id="Disease_Detectives">Disease Detectives</span></h2>
<h3><span class="mw-headline" id="DD_C">Division C</span></h3>
<ul>
  <li><a href="/w/images/1/1a/Disease_Detectives_C_National_Test_Answers_2009.pdf">Test</a></li>
</ul>
<h2><span class="mw-headline" id="Thermodynamics">Thermodynamics (Chemistry Lab)</span></h2>
<ul>
  <li><a href="/w/images/3/3a/2023-2024_MIT_Invitational_Thermo_Test.pdf">Test</a>
      <a href="/w/images/3/3b/2023-24_MIT_Invitational_Thermo_Key.pdf">Key</a></li>
  <li><a href="/w/images/1/1b/Experimental-Design-B.pdf">Other</a></li>
  <li><a href="/w/images/1/1c/Reach_B_2016_%28Region_8%29_image_sheet.pdf" class="internal">Images</a></li>
  <li><a href="/wiki/File:Chem_Tests_C_Jacobi.pdf" title="File:Chem Tests C Jacobi.pdf">Test</a></li>
</ul>
<h2><span class="mw-headline" id="See_also">See also</span></h2>
<ul>
  <li><a href="https://scioly.org/forums/index.php">Forums</a></li>
  <li><a href="https://example.com/some.pdf">a file with no event</a></li>
  <li><a href="mailto:someone@example.com">Mail the admins</a></li>
</ul>
</div>`;

const byUrl = (html: string) => {
  const map = new Map<string, ReturnType<typeof parseTestExchangeHTML>[number]>();
  for (const link of parseTestExchangeHTML(html)) map.set(link.url, link);
  return map;
};

describe('parseTestExchangeHTML', () => {
  const links = parseTestExchangeHTML(ARCHIVE_PAGE);
  const map = byUrl(ARCHIVE_PAGE);

  test('keeps only archived files: no navigation, edit, mail, or forum links', () => {
    const urls = links.map((l) => l.url);
    expect(urls).toHaveLength(11);
    expect(urls.some((u) => u.includes('action=edit'))).toBe(false);
    expect(urls.some((u) => u.startsWith('mailto:'))).toBe(false);
    expect(urls.some((u) => u.includes('forums'))).toBe(false);
  });

  test('reads the event from the nearest heading that names one', () => {
    expect(map.get('/w/images/1/1c/Anatomy_Division_B_Answer_Sheet-_Regionals.pdf')?.topic).toBe('Anatomy and Physiology');
    expect(map.get('/w/images/1/1a/Disease_Detectives_C_National_Test_Answers_2009.pdf')?.topic).toBe('Disease Detectives');
    // A parenthetical disambiguator is not the event
    expect(map.get('/w/images/3/3a/2023-2024_MIT_Invitational_Thermo_Test.pdf')?.topic).toBe('Thermodynamics');
  });

  test('a link outside every event is marked Unknown rather than borrowing the previous event', () => {
    expect(map.get('https://example.com/some.pdf')?.topic).toBe('Unknown');
  });

  test('division comes from the open division heading', () => {
    expect(map.get('/w/images/0/0c/PA_2014_state_exam_questions.pdf')?.division).toBe('B');
    expect(map.get('/w/images/2/2a/2011_AP_UWM_Regionals.pdf')?.division).toBe('C');
    expect(map.get('https://drive.google.com/file/d/1abc/view?usp=sharing')?.division).toBe('B');
  });

  test('division is read from the file name when no heading says it', () => {
    expect(map.get('/w/images/1/1b/Experimental-Design-B.pdf')?.division).toBe('B');
    expect(map.get('/wiki/File:Chem_Tests_C_Jacobi.pdf')?.division).toBe('C');
    expect(map.get('/w/images/1/1c/Reach_B_2016_%28Region_8%29_image_sheet.pdf')?.division).toBe('B');
  });

  test('a bare "B"/"C" that is a part label is not a division', () => {
    const [link] = parseTestExchangeHTML(
      '<h2>Astronomy</h2><a href="/w/images/a/ab/Invitational_2019_Part_B.pdf">Test</a>' +
        '<a href="/w/images/a/ac/Invitational_2019_Set_C.pdf">Test</a>'
    );
    expect(link.division).toBeUndefined();
  });

  test('season: one year in the file name wins', () => {
    expect(map.get('/w/images/0/0c/PA_2014_state_exam_questions.pdf')?.year).toBe(2014);
    expect(map.get('/w/images/1/1a/Disease_Detectives_C_National_Test_Answers_2009.pdf')?.year).toBe(2009);
    expect(map.get('https://drive.google.com/file/d/1abc/view?usp=sharing')?.year).toBe(2016);
  });

  test('season: a range counts as its later year, with four- or two-digit ends', () => {
    expect(map.get('/w/images/3/3a/2023-2024_MIT_Invitational_Thermo_Test.pdf')?.year).toBe(2024);
    expect(map.get('/w/images/3/3b/2023-24_MIT_Invitational_Thermo_Key.pdf')?.year).toBe(2024);
  });

  test('season: a rotation topic listing several seasons does not pin one down', () => {
    expect(map.get('/w/images/1/1c/Anatomy_Division_B_Answer_Sheet-_Regionals.pdf')?.year).toBeUndefined();
    expect(map.get('/w/images/1/1b/Experimental-Design-B.pdf')?.year).toBeUndefined();
  });

  test('season: a heading with a single season applies when the file name has none', () => {
    const [link] = parseTestExchangeHTML(
      '<h2>Astronomy</h2><h3>Active Galaxies (2011)</h3><a href="/w/images/a/aa/Hubble_Key.pdf">Key</a>'
    );
    expect(link.year).toBe(2011);
  });

  test('season: a file name that agrees with one of several heading seasons picks it', () => {
    const [, test] = parseTestExchangeHTML(
      '<h2>Astronomy</h2><h3>Stellar Evolution and Type II Supernovae (2013, 2018)</h3>' +
        '<a href="/w/images/a/aa/Hubble_Key.pdf">Key</a>' +
        '<a href="/w/images/a/ab/Stellar_Evolution_2013.pdf">Test</a>'
    );
    expect(test.year).toBe(2013);
  });

  test('an underscore before an ordinary number is not a season range', () => {
    const [link] = parseTestExchangeHTML('<h2>Astronomy</h2><a href="/w/images/a/aa/NYS_2021_05_Astro.pdf">Test</a>');
    expect(link.year).toBe(2021);
  });

  test('tournament: the name in front of the level word, trimmed of season and type words', () => {
    expect(map.get('https://drive.google.com/file/d/1abc/view?usp=sharing')?.tournament).toBe('Purdue');
    expect(map.get('/w/images/3/3a/2023-2024_MIT_Invitational_Thermo_Test.pdf')?.tournament).toBe('MIT');
    expect(map.get('/w/images/0/0c/PA_2014_state_exam_questions.pdf')?.tournament).toBe('PA');
    expect(map.get('/w/images/2/2a/2011_AP_UWM_Regionals.pdf')?.tournament).toBe('AP UWM');
  });

  test('tournament: nothing when only type, event, or division words precede the level word', () => {
    expect(map.get('/w/images/1/1c/Anatomy_Division_B_Answer_Sheet-_Regionals.pdf')?.tournament).toBeUndefined();
    expect(map.get('/w/images/1/1a/Disease_Detectives_C_National_Test_Answers_2009.pdf')?.tournament).toBeUndefined();
    // Punctuation glued to the type word must not survive as a "name"
    const [key] = parseTestExchangeHTML(
      '<h2>Anatomy and Physiology</h2><a href="/w/images/b/bb/Anatomy_Division_B_Answer_Key-_Regionals.pdf">Key</a>'
    );
    expect(key.tournament).toBeUndefined();
  });

  test('type: link text first, then the file name', () => {
    expect(map.get('/w/images/1/1c/Anatomy_Division_B_Answer_Sheet-_Regionals.pdf')?.type).toBe('answer_sheet');
    expect(map.get('/w/images/0/0c/PA_2014_state_exam_questions.pdf')?.type).toBe('test');
    expect(map.get('https://drive.google.com/file/d/1abc/view?usp=sharing')?.type).toBe('key');
    expect(map.get('/w/images/1/1b/Experimental-Design-B.pdf')?.type).toBe('unknown');
    expect(map.get('/wiki/File:Chem_Tests_C_Jacobi.pdf')?.type).toBe('test');
  });

  test('type: image sheets are not answer sheets', () => {
    expect(map.get('/w/images/1/1c/Reach_B_2016_%28Region_8%29_image_sheet.pdf')?.type).toBe('unknown');
    const [link] = parseTestExchangeHTML('<h2>Astronomy</h2><a href="/w/images/a/aa/SOnerd_Answer_Sheet.pdf">Images</a>');
    expect(link.type).toBe('answer_sheet');
  });

  test('title is the stripped link text', () => {
    expect(map.get('/w/images/2/2a/2011_AP_UWM_Regionals.pdf')?.title).toBe('Test with Key');
  });

  test('a later sibling heading closes the previous section', () => {
    // After "See also" nothing is under an event any more
    expect(map.get('https://example.com/some.pdf')?.topic).toBe('Unknown');
  });
});

describe('isArchiveFileUrl', () => {
  test('accepts PDFs (wiki files and file pages included), Drive, and Dropbox', () => {
    expect(isArchiveFileUrl('/w/images/0/0c/a.pdf')).toBe(true);
    expect(isArchiveFileUrl('/w/images/0/0c/A.PDF?version=2')).toBe(true);
    expect(isArchiveFileUrl('/wiki/File:a.pdf')).toBe(true);
    expect(isArchiveFileUrl('https://drive.google.com/file/d/1/view')).toBe(true);
    expect(isArchiveFileUrl('https://www.dropbox.com/s/abc/Test.pdf?dl=0')).toBe(true);
    expect(isArchiveFileUrl('https://example.com/path/test.pdf')).toBe(true);
  });

  test('rejects everything else, including non-PDF files the wiki serves', () => {
    expect(isArchiveFileUrl('/wiki/index.php/Main_Page')).toBe(false);
    expect(isArchiveFileUrl('https://scioly.org/forums/')).toBe(false);
    expect(isArchiveFileUrl('#See_also')).toBe(false);
    // The wiki serves previews and office documents from the same directory
    // as the exams; the archive can neither show nor parse them.
    expect(isArchiveFileUrl('/w/images/0/0c/thumb/a.pdf/200px-a.pdf.jpg')).toBe(false);
    expect(isArchiveFileUrl('/w/images/0/0c/a.docx')).toBe(false);
    expect(isArchiveFileUrl('/wiki/File:a.docx')).toBe(false);
  });
});
