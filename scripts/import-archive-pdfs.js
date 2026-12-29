#!/usr/bin/env node
/**
 * Turn downloaded Test Archive PDFs into takeable tests in the library.
 *
 *   node scripts/import-archive-pdfs.js <dir-with-pdfs>                                      # dry run (default)
 *   node scripts/import-archive-pdfs.js <dir-with-pdfs> --apply --owner <userId> --limit 20   # import privately, for review
 *   node scripts/import-archive-pdfs.js <dir-with-pdfs> --apply --public --limit 20           # import into the shared library
 *   node scripts/import-archive-pdfs.js --publish-private [--owner <userId>] [--apply]         # publish earlier private imports; nothing is parsed
 *
 * scioly.org serves files only to a browser, so the PDFs are downloaded in a
 * browser first and the folder is handed to this script. Each PDF is matched
 * to its scraped_tests row by file name, which supplies the event, season,
 * division, and tournament; questions come from the production PDF parser
 * (lib/pdf-parser-pipeline.ts, the one behind the admin scraper). What
 * becomes a test is decided in lib/archive-import.ts and saved with
 * saveTest(), so a normal import's difficulty mapping, atomic batch, and
 * visibility rules all hold.
 *
 * Only files the archive records as a test are imported. Answer keys, answer
 * sheets, image packets, and files it could not classify are skipped.
 *
 * What the flags decide, never the defaults:
 *   --apply            Parsing calls the OpenAI API, so a paid run must be
 *                      bounded: --limit N, or --all for the whole folder. The
 *                      dry run estimates the cost from local page counts and
 *                      makes no API calls.
 *   --owner / --public Imported exams are third-party material. Without
 *                      --public they are saved privately to --owner for
 *                      review. --public is the explicit opt-in to re-host them
 *                      in the shared library, and it changes what /import and
 *                      /test-archive promise about privacy, so update that
 *                      copy in the same release. --publish-private publishes
 *                      imports that were made privately; nothing is parsed.
 *   --retry-failed     A file that was not saved is remembered on its row
 *                      (scraped_tests.import_error) and skipped by later runs,
 *                      so it is not paid for twice. This tries those once more.
 *   --allow-unscored   Save a test in which no question has an answer. The
 *                      archive keeps each answer key in a separate file that
 *                      this import does not read, so such a test cannot be
 *                      scored; by default it is reported and not saved.
 *
 * Resumable: an archived file is done once its scraped_tests row is linked to
 * a library test (scraped_tests.imported_test_id), whoever owns that test and
 * whether or not it is public. Credentials are read from .env.local (TURSO_*,
 * OPENAI_API_KEY) and never printed.
 *
 * Exit code: 0 when every selected file was saved, 1 otherwise, 2 for a
 * problem with the arguments.
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const repo = path.resolve(__dirname, '..');

// --- arguments -------------------------------------------------------------
const USAGE = `Usage:
  node scripts/import-archive-pdfs.js <dir-with-pdfs>                                      dry run: the plan and its estimated cost
  node scripts/import-archive-pdfs.js <dir-with-pdfs> --apply (--owner <userId> | --public) (--limit N | --all)
                                                  [--topic <event>] [--retry-failed] [--allow-unscored]
  node scripts/import-archive-pdfs.js --publish-private [--owner <userId>] [--apply]          publish earlier private imports`;

const fail = (message) => {
  console.error(`error: ${message}\n\n${USAGE}`);
  process.exit(2);
};

const args = process.argv.slice(2);
const VALUE_FLAGS = new Set(['--owner', '--limit', '--topic']);
const options = {
  positional: [],
  owner: undefined,
  limit: undefined,
  topic: undefined,
  apply: false,
  public: false,
  all: false,
  publishPrivate: false,
  retryFailed: false,
  allowUnscored: false,
};
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (VALUE_FLAGS.has(arg)) {
    const value = args[++i];
    if (value === undefined || value.startsWith('--')) fail(`${arg} needs a value.`);
    options[arg.slice(2)] = value;
  } else if (arg === '--apply') options.apply = true;
  else if (arg === '--public') options.public = true;
  else if (arg === '--all') options.all = true;
  else if (arg === '--publish-private') options.publishPrivate = true;
  else if (arg === '--retry-failed') options.retryFailed = true;
  else if (arg === '--allow-unscored') options.allowUnscored = true;
  else if (arg.startsWith('--')) fail(`Unknown option ${arg}.`);
  else options.positional.push(arg);
}

let dir;
if (options.publishPrivate) {
  const stray = [
    options.public && '--public',
    options.limit !== undefined && '--limit',
    options.all && '--all',
    options.topic !== undefined && '--topic',
    options.retryFailed && '--retry-failed',
    options.allowUnscored && '--allow-unscored',
    options.positional.length > 0 && 'a folder',
  ].filter(Boolean);
  if (stray.length) fail(`--publish-private takes only --owner and --apply, not ${stray.join(', ')}.`);
} else {
  if (options.positional.length !== 1) fail('expected exactly one folder of PDFs.');
  dir = options.positional[0];
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`"${dir}" is not a folder.`);
  if (options.apply && options.public === Boolean(options.owner)) {
    fail('--apply needs either --owner <userId> (private, for review) or --public (shared library), not both.');
  }
  // A typo or a missing value must never mean "every file in the folder"
  if (options.limit !== undefined && !/^[1-9]\d*$/.test(options.limit)) {
    fail(`--limit must be a positive number of files; got "${options.limit}".`);
  }
  if (options.limit !== undefined && options.all) fail('pass either --limit or --all, not both.');
  if (options.apply && options.limit === undefined && !options.all) {
    fail('a paid run needs a bound: pass --limit N, or --all to import every file listed.');
  }
}
const apply = options.apply;
const publish = options.public;
const ownerId = options.owner;
const limit = options.limit === undefined ? 0 : Number(options.limit);
const onlyTopic = options.topic;

// --- environment -----------------------------------------------------------
function readEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    let v = line.slice(eq + 1).trim();
    if (/^(["'])(.*)\1$/.test(v)) v = v.slice(1, -1);
    out[line.slice(0, eq).trim()] = v;
  }
  return out;
}
const env = { ...readEnv(path.join(repo, '.env.local')), ...process.env };
for (const k of Object.keys(env)) if (env[k] !== undefined) process.env[k] = env[k];
if (!env.TURSO_DATABASE_URL) {
  console.error('TURSO_DATABASE_URL is not set (.env.local); refusing to guess a database.');
  process.exit(2);
}
const secrets = [env.TURSO_DATABASE_URL, env.TURSO_AUTH_TOKEN, env.OPENAI_API_KEY].filter(Boolean);
const scrub = (s) => secrets.reduce((acc, secret) => acc.split(secret).join('[redacted]'), String(s));
const describe = (error) => scrub(error && error.message ? error.message : error);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- production TypeScript modules, with the project's path alias -----------
function requireFromRepo(name) {
  return require(require.resolve(name, { paths: [repo] }));
}
const ts = requireFromRepo('typescript');
require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
  });
  module._compile(outputText, filename);
};
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return originalResolve.call(this, request.startsWith('@/') ? path.join(repo, request.slice(2)) : request, ...rest);
};

const { resolveArchiveUrl, normalizeDivision } = requireFromRepo('./lib/test-archive.ts');
const { PDFDocument } = requireFromRepo('pdf-lib');

// lib/database.ts keeps a client of its own once it is used; load it only
// when there is something to write, and close it at the end.
let databaseModule = null;
const database = () => (databaseModule = databaseModule || requireFromRepo('./lib/database.ts'));

const SCIOLY_ORIGIN = 'https://scioly.org';

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The name a downloaded file has on disk, as the key that matches it to its
 * archive row: the URL's last segment, decoded, without a wiki "File:" and
 * in one Unicode form (browsers and the wiki can differ in normalization). */
function fileKey(urlOrName) {
  const last = decode(String(urlOrName).split('/').pop().split('?')[0].split('#')[0]).replace(/^File:/i, '');
  return last.normalize('NFC').toLowerCase();
}

/** The parser's page cap (lib/pdf-parser-pipeline.ts MAX_PAGES). */
const PARSER_MAX_PAGES = 20;
// Cost model for the estimate, stated so it can be corrected: one high-detail
// letter page rendered at scale 1.5 is ~2,100 image tokens; the prompt and
// schema add ~1,000; the answer is ~160 tokens per question, ~30 questions.
const TOKENS_PER_PAGE = 2100;
const PROMPT_OVERHEAD = 1000;
const COMPLETION_TOKENS = 4800;
const FALLBACK_PRICE = { prompt: 0.75, completion: 4.5 }; // gpt-5.4-mini, per 1M tokens

function priceFor(model) {
  try {
    const prices = requireFromRepo('./lib/openai.ts').MODEL_PRICES_PER_1M;
    if (prices && prices[model]) return { price: prices[model], source: `lib/openai.ts price for ${model}` };
  } catch {
    // No API key in this environment: fall back to the published price
  }
  return { price: FALLBACK_PRICE, source: `fallback price for gpt-5.4-mini (set OPENAI_API_KEY to read ${model}'s from lib/openai.ts)` };
}

/** Parse one PDF, retrying a failure that may pass on a second try (a
 * dropped connection, a rate limit). An answer over the model's output limit
 * cannot, so that one is returned at once. */
async function parseWithRetry(parseQuestionsFromPDF, file, topic, level) {
  const pdfBase64 = fs.readFileSync(file).toString('base64');
  for (let attempt = 1; ; attempt++) {
    const parsed = await parseQuestionsFromPDF(pdfBase64, topic, level, process.env.OPENAI_API_KEY);
    if (parsed.success) return parsed;
    if (attempt >= 3 || /token limit/i.test(parsed.error || '')) {
      throw new Error(parsed.error || 'the parser returned no questions');
    }
    console.log(`  parse failed (${parsed.error}); retrying in ${attempt * 10}s`);
    await sleep(attempt * 10000);
  }
}

// --- gather inputs -----------------------------------------------------------
function listPdfs(root) {
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...listPdfs(full));
    else if (/\.pdf$/i.test(entry.name)) out.push(full);
  }
  return out.sort();
}

const db = requireFromRepo('@libsql/client').createClient({
  url: env.TURSO_DATABASE_URL,
  authToken: env.TURSO_AUTH_TOKEN,
});

(async () => {
  try {
    // --- publish earlier private imports: no folder, no parsing ---------------
    if (options.publishPrivate) {
      // Without --apply this must change nothing, so the schema is read, not
      // upgraded: until a first import has run there is nothing to publish.
      const { rows: columnRows } = await db.execute('PRAGMA table_info(scraped_tests)');
      const recorded = columnRows.some((c) => String(c.name).toLowerCase() === 'imported_test_id');
      const pending = recorded ? await database().getPrivateArchiveImports(ownerId) : [];
      if (!recorded) console.log('no archive import has been recorded yet.');
      console.log(`archive imports saved privately${ownerId ? ` and owned by ${ownerId}` : ''}: ${pending.length}`);
      for (const item of pending.slice(0, 25)) console.log(`  ${item.title}   (owner ${item.userId || 'none'})`);
      if (pending.length > 25) console.log(`  … and ${pending.length - 25} more`);
      if (!apply) {
        console.log('\nDry run: nothing changed. Add --apply to publish them.');
        return;
      }
      const published = await database().publishTests(pending.map((item) => item.testId));
      console.log(`\npublished ${published} test(s) to the shared library.`);
      return;
    }

    const files = listPdfs(dir);
    console.log(`found ${files.length} PDFs under ${path.resolve(dir)}\n`);

    // The dry run must also work on a database that does not have the import
    // columns yet (they are added by the first --apply, or by the site), so
    // they are only selected when they exist.
    const { rows: columnRows } = await db.execute('PRAGMA table_info(scraped_tests)');
    const columns = new Set(columnRows.map((c) => String(c.name).toLowerCase()));
    const linked = columns.has('imported_test_id');
    const { rows: scraped } = await db.execute(`
      SELECT s.id, s.url, s.topic, s.year, s.tournament, s.division, s.test_type, s.title,
             ${linked ? 's.imported_test_id' : 'NULL AS imported_test_id'},
             ${columns.has('import_error') ? 's.import_error' : 'NULL AS import_error'},
             t.is_public AS imported_is_public
      FROM scraped_tests s
      LEFT JOIN tests t ON t.id = ${linked ? 's.imported_test_id' : 'NULL'}
    `);

    const byFile = new Map();
    for (const row of scraped) {
      const key = fileKey(row.url);
      if (!byFile.has(key)) byFile.set(key, []);
      byFile.get(key).push(row);
    }
    const { archiveImportSeason, levelInText } = requireFromRepo('./lib/archive-import.ts');

    const plan = [];
    const skipped = {
      unmatched: [],
      ambiguous: [],
      notATest: [],
      unclassified: [],
      noSeason: [],
      tooLong: [],
      wrongEvent: [],
      failedEarlier: [],
    };
    let alreadyImported = 0;
    let alreadyPublic = 0;
    let totalPages = 0;

    for (const file of files) {
      const name = path.basename(file);
      const rows = byFile.get(fileKey(name));
      if (!rows) {
        skipped.unmatched.push(name);
        continue;
      }
      const tests = rows.filter((r) => r.test_type === 'test');
      if (tests.length !== 1) {
        if (tests.length > 1) skipped.ambiguous.push(name);
        else if (rows.some((r) => r.test_type === 'unknown')) skipped.unclassified.push(name);
        else skipped.notATest.push(name);
        continue;
      }
      const row = tests[0];
      // Linked to a test that still exists: done, whoever owns it and however
      // visible it is. A private import is published later, never redone.
      if (row.imported_test_id && row.imported_is_public !== null) {
        alreadyImported++;
        if (row.imported_is_public) alreadyPublic++;
        continue;
      }
      if (row.import_error && !options.retryFailed) {
        skipped.failedEarlier.push(`${name} (${String(row.import_error).slice(0, 80)})`);
        continue;
      }
      if (onlyTopic && row.topic !== onlyTopic) {
        skipped.wrongEvent.push(name);
        continue;
      }
      // Known before a parse is paid for: a file with no season cannot be saved
      if (archiveImportSeason(row, name) === undefined) {
        skipped.noSeason.push(name);
        continue;
      }
      let pages = 0;
      try {
        pages = (await PDFDocument.load(fs.readFileSync(file), { ignoreEncryption: true })).getPageCount();
      } catch (error) {
        skipped.unmatched.push(`${name} (unreadable: ${error.message})`);
        continue;
      }
      if (pages > PARSER_MAX_PAGES) {
        skipped.tooLong.push(`${name} (${pages} pages)`);
        continue;
      }
      totalPages += pages;
      plan.push({ file, row, sourceUrl: resolveArchiveUrl(row.url) || `${SCIOLY_ORIGIN}${row.url}`, pages });
    }

    const selected = limit > 0 ? plan.slice(0, limit) : plan;
    const selectedPages = selected.reduce((sum, item) => sum + item.pages, 0);
    const model = env.OPENAI_MODEL_PARSING || 'gpt-5.4-mini';
    const { price, source } = priceFor(model);
    const cost = (pages, filesParsed) =>
      ((pages * TOKENS_PER_PAGE + filesParsed * PROMPT_OVERHEAD) * price.prompt +
        filesParsed * COMPLETION_TOKENS * price.completion) /
      1e6;

    console.log(`scraped_tests rows: ${scraped.length}`);
    console.log(
      `importable PDFs:     ${plan.length} (${totalPages} pages)` +
        (limit > 0 ? `   selected by --limit ${limit}: ${selected.length} (${selectedPages} pages)` : '')
    );
    if (alreadyImported) {
      console.log(
        `  already imported    ${alreadyImported}   (${alreadyPublic} public, ${alreadyImported - alreadyPublic} private` +
          `${alreadyImported > alreadyPublic ? '; publish those with --publish-private' : ''})`
      );
    }
    for (const [reason, items] of Object.entries(skipped)) {
      if (!items.length) continue;
      console.log(`  skipped ${reason.padEnd(14)} ${items.length}` + (items.length <= 5 ? `   ${items.join(', ')}` : ''));
    }
    if (skipped.failedEarlier.length) console.log('    (files skipped as failedEarlier are tried again with --retry-failed)');
    if (plan.length) {
      console.log('\n--- to import (event | file | pages | season · division · tournament · level) ---');
      for (const item of selected.slice(0, 25)) {
        const { row } = item;
        console.log(
          `  ${row.topic} | ${path.basename(item.file)} | ${item.pages}p | ${row.year ?? '-'} · ${row.division ?? '-'} · ` +
            `${row.tournament ?? '-'} · ${levelInText(path.basename(item.file)) ?? levelInText(row.title || '') ?? 'not recorded'}`
        );
      }
      if (selected.length > 25) console.log(`  … and ${selected.length - 25} more`);
    }
    console.log(`\nestimated parsing cost for the selection: $${cost(selectedPages, selected.length).toFixed(2)}  (${model}; ${source})`);
    console.log(
      `  assuming ${TOKENS_PER_PAGE} image tokens/page, ${PROMPT_OVERHEAD} prompt tokens and ${COMPLETION_TOKENS} completion tokens per file`
    );
    console.log(
      '\nanswer keys: the archive keeps each key in a separate file, which this import does not read. ' +
        'A test in which no question has an answer is not saved (reported as no-answers)' +
        (options.allowUnscored ? '.' : '; pass --allow-unscored to save those anyway.')
    );
    console.log(
      apply
        ? `\nmode: ${publish ? 'PUBLISH to the shared library' : `save privately to owner ${ownerId}`}`
        : '\nDry run: no API calls, nothing written. Add --apply to import.'
    );

    if (!apply || selected.length === 0) return;

    // --- apply: parse and save, one file at a time ------------------------------
    if (!process.env.OPENAI_API_KEY) fail('OPENAI_API_KEY is not set; cannot parse.');
    if (ownerId) {
      const { rows: users } = await db.execute({ sql: 'SELECT id FROM users WHERE id = ?', args: [ownerId] });
      // A mistyped id would make every import invisible to everyone
      if (users.length === 0) fail(`--owner ${ownerId}: there is no user with that id.`);
    }
    const { parseQuestionsFromPDF } = requireFromRepo('./lib/pdf-parser-pipeline.ts');
    const { buildArchiveTest } = requireFromRepo('./lib/archive-import.ts');
    const { saveTest, applyTestArchiveMetadata, markScrapedTestImported, recordScrapedTestImportError } = database();

    const results = { saved: 0, failed: 0, refused: {} };
    const notes = [];
    for (const [index, item] of selected.entries()) {
      const name = path.basename(item.file);
      const { row } = item;
      const label = `[${index + 1}/${selected.length}] ${name}`;
      let savedTestId;
      try {
        const parsed = await parseWithRetry(parseQuestionsFromPDF, item.file, row.topic, levelInText(name) ?? 'competition');
        const draft = buildArchiveTest({
          source: row,
          fileName: name,
          items: parsed.questions,
          allowUnscored: options.allowUnscored,
        });
        const { test } = draft;
        // An admin save may publish; the flag is the explicit opt-in
        await saveTest(test, item.sourceUrl, undefined, ownerId || undefined, publish, { isAdmin: true });
        savedTestId = test.id;
        // The tag is not the test: losing it is logged, not failed
        try {
          await applyTestArchiveMetadata(test.id, {
            tournament: row.tournament?.trim() || undefined,
            division: normalizeDivision(row.division) || undefined,
            year: test.year,
          });
        } catch (tagError) {
          console.error(`  ${label}: saved, but its archive tag was not applied: ${describe(tagError)}`);
        }
        await markScrapedTestImported(row.id, test.id, test.questions.length);
        savedTestId = undefined;
        results.saved++;
        console.log(
          `  ${label}: saved "${test.title}" — ${test.questions.length} questions, ${draft.scored} scored` +
            `${draft.level ? '' : ', level not recorded'}${draft.dropped ? `, ${draft.dropped} left out` : ''}`
        );
      } catch (error) {
        if (savedTestId) {
          results.failed++;
          notes.push(
            `${label}: SAVED as ${savedTestId} but not recorded as imported (${describe(error)}). ` +
              `Set scraped_tests.imported_test_id to that id for row ${row.id}, or the next run will import this file again.`
          );
          continue;
        }
        const refusal = error && typeof error.refusal === 'string' ? error.refusal : undefined;
        const message = describe(error);
        try {
          await recordScrapedTestImportError(row.id, message);
        } catch (recordError) {
          console.error(`  ${label}: could not record the failure: ${describe(recordError)}`);
        }
        if (refusal) results.refused[refusal] = (results.refused[refusal] || 0) + 1;
        else results.failed++;
        notes.push(`${label}: ${refusal ? `not saved (${refusal})` : 'FAILED'} — ${message}`);
      }
      // Be a polite API client
      await sleep(500);
    }

    const unsaved = selected.length - results.saved;
    const breakdown = [...Object.entries(results.refused).map(([reason, count]) => `${count} ${reason}`), ...(results.failed ? [`${results.failed} failed`] : [])];
    console.log(`\nsaved ${results.saved} of ${selected.length}` + (unsaved ? `   not saved: ${breakdown.join(', ')}` : ''));
    for (const note of notes.slice(0, 40)) console.log(`  ${note}`);
    if (notes.length > 40) console.log(`  … and ${notes.length - 40} more`);
    if (unsaved) {
      console.log(
        '\nExit code 1: not every selected file was saved. Each one is recorded on its scraped_tests row and skipped until you pass --retry-failed.'
      );
      process.exitCode = 1;
    }
  } catch (error) {
    console.error('FAILED:', describe(error));
    process.exitCode = 1;
  } finally {
    await db.close();
    if (databaseModule) await databaseModule.closeDatabase().catch(() => {});
  }
})();
