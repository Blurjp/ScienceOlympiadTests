#!/usr/bin/env node
/**
 * Turn downloaded Test Archive PDFs into takeable tests in the library.
 *
 *   node scripts/import-archive-pdfs.js <dir-with-pdfs>                       # dry run (default)
 *   node scripts/import-archive-pdfs.js <dir-with-pdfs> --apply --owner <userId> [--limit 20]
 *   node scripts/import-archive-pdfs.js <dir-with-pdfs> --apply --public      # publish to the shared library
 *
 * This is the step the server cannot do on its own: scioly.org only serves
 * files to a real browser, so the PDFs are downloaded in a browser first and
 * the folder is handed to this script. Each PDF is matched to its
 * scraped_tests row by file name, which supplies the event, season, division,
 * and tournament; questions are extracted with the production parser
 * (lib/pdf-parser-pipeline.ts, the same one behind the PDF upload flow) and
 * saved with saveTest(), so every invariant of a normal import holds.
 *
 * Two decisions are deliberately left to the flags, never to defaults:
 *   --owner / --public  Imported exams are third-party material. Without
 *       --public they are saved privately to --owner (for review); --public is
 *       the explicit opt-in to re-host them in the shared library, and it
 *       changes what /import and /test-archive promise about privacy, so
 *       update that copy in the same release.
 *   --apply             Parsing calls the OpenAI API. The dry run estimates
 *       the cost from local page counts and makes no API calls.
 *
 * Resumable: a scraped_tests row that was already imported (parsed = 1) or
 * whose file already backs a test (by source_url) is skipped. Credentials are
 * read from .env.local (TURSO_*, OPENAI_API_KEY) and never printed.
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const repo = path.resolve(__dirname, '..');

// --- arguments -------------------------------------------------------------
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const apply = flag('--apply');
const publish = flag('--public');
const ownerId = value('--owner');
const limit = Number(value('--limit') || 0) || 0;
const onlyTopic = value('--topic');
const dir = args.find((a, i) => !a.startsWith('--') && !['--owner', '--limit', '--topic'].includes(args[i - 1]));
if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
  console.error('Usage: node scripts/import-archive-pdfs.js <dir-with-pdfs> [--apply] [--owner <userId>] [--public] [--limit N] [--topic <event>]');
  process.exit(2);
}
if (apply && !publish && !ownerId) {
  console.error('--apply needs either --owner <userId> (private, for review) or --public (shared library).');
  process.exit(2);
}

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
    if (/^(".*"|'.*')$/.test(v)) v = v.slice(1, -1);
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

const { normalizeTopic } = requireFromRepo('./lib/topic-utils.ts');
const { archiveFileName, resolveArchiveUrl, isImportableEntry } = requireFromRepo('./lib/test-archive.ts');
const { PDFDocument } = requireFromRepo('pdf-lib');

const SCIOLY_ORIGIN = 'https://scioly.org';

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** A readable title from the file name: "PA_2014_state_exam_questions" -> "PA 2014 state exam questions". */
function titleFromFileName(file) {
  return archiveFileName({ url: `/w/images/${encodeURIComponent(file)}` });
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

const files = listPdfs(dir);
console.log(`found ${files.length} PDFs under ${path.resolve(dir)}`);

const { createClient } = requireFromRepo('@libsql/client');
const db = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN });

(async () => {
  try {
    const { rows: scraped } = await db.execute(
      'SELECT id, url, topic, year, tournament, division, test_type, parsed, title FROM scraped_tests'
    );
    const byFile = new Map();
    for (const row of scraped) {
      const file = decode((row.url.split('/').pop() || '').split('?')[0]);
      if (!byFile.has(file.toLowerCase())) byFile.set(file.toLowerCase(), []);
      byFile.get(file.toLowerCase()).push(row);
    }
    const { rows: existing } = await db.execute('SELECT source_url FROM tests WHERE source_url IS NOT NULL');
    const importedUrls = new Set(existing.map((r) => r.source_url));

    const plan = [];
    const skipped = { unmatched: [], ambiguous: [], notATest: [], alreadyImported: [], tooLong: [], wrongEvent: [] };
    let totalPages = 0;

    for (const file of files) {
      const rows = byFile.get(path.basename(file).toLowerCase());
      if (!rows) {
        skipped.unmatched.push(path.basename(file));
        continue;
      }
      const candidates = rows.filter((r) => isImportableEntry({ testType: r.test_type }));
      if (candidates.length !== 1) {
        (candidates.length === 0 ? skipped.notATest : skipped.ambiguous).push(path.basename(file));
        continue;
      }
      const row = candidates[0];
      const sourceUrl = resolveArchiveUrl(row.url) || `${SCIOLY_ORIGIN}${row.url}`;
      if (row.parsed === 1 || importedUrls.has(sourceUrl)) {
        skipped.alreadyImported.push(path.basename(file));
        continue;
      }
      if (onlyTopic && row.topic !== onlyTopic) {
        skipped.wrongEvent.push(path.basename(file));
        continue;
      }
      let pages = 0;
      try {
        pages = (await PDFDocument.load(fs.readFileSync(file), { ignoreEncryption: true })).getPageCount();
      } catch (error) {
        skipped.unmatched.push(`${path.basename(file)} (unreadable: ${error.message})`);
        continue;
      }
      if (pages > PARSER_MAX_PAGES) {
        skipped.tooLong.push(`${path.basename(file)} (${pages} pages)`);
        continue;
      }
      totalPages += pages;
      plan.push({ file, row, sourceUrl, pages });
    }

    const selected = limit > 0 ? plan.slice(0, limit) : plan;
    const selectedPages = selected.reduce((sum, item) => sum + item.pages, 0);
    const model = env.OPENAI_MODEL_PARSING || 'gpt-5.4-mini';
    const { price, source } = priceFor(model);
    const cost = (pages, files) =>
      ((pages * TOKENS_PER_PAGE + files * PROMPT_OVERHEAD) * price.prompt + files * COMPLETION_TOKENS * price.completion) / 1e6;

    console.log(`\nscraped_tests rows: ${scraped.length}`);
    console.log(`importable PDFs:     ${plan.length} (${totalPages} pages)${limit > 0 ? `   selected by --limit ${limit}: ${selected.length} (${selectedPages} pages)` : ''}`);
    for (const [reason, items] of Object.entries(skipped)) {
      if (!items.length) continue;
      console.log(`  skipped ${reason.padEnd(15)} ${items.length}` + (items.length <= 5 ? `   ${items.join(', ')}` : ''));
    }
    if (plan.length) {
      console.log('\n--- to import (topic | file | pages | season · division · tournament) ---');
      for (const item of selected.slice(0, 25)) {
        console.log(`  ${item.row.topic} | ${path.basename(item.file)} | ${item.pages}p | ${item.row.year ?? '-'} · ${item.row.division ?? '-'} · ${item.row.tournament ?? '-'}`);
      }
      if (selected.length > 25) console.log(`  … and ${selected.length - 25} more`);
    }
    console.log(`\nestimated parsing cost for the selection: $${cost(selectedPages, selected.length).toFixed(2)}  (${model}; ${source})`);
    console.log(`  assuming ${TOKENS_PER_PAGE} image tokens/page, ${PROMPT_OVERHEAD} prompt tokens and ${COMPLETION_TOKENS} completion tokens per file`);
    console.log(apply ? `\nmode: ${publish ? 'PUBLISH to the shared library' : `save privately to owner ${ownerId}`}` : '\nDry run: no API calls, nothing written. Add --apply to import.');

    if (!apply || selected.length === 0) return;

    // --- apply: parse and save, one file at a time ------------------------------
    if (!process.env.OPENAI_API_KEY) {
      console.error('OPENAI_API_KEY is not set; cannot parse.');
      process.exitCode = 2;
      return;
    }
    const { parseQuestionsFromPDF } = requireFromRepo('./lib/pdf-parser-pipeline.ts');
    const { normalizeParsedQuestions } = requireFromRepo('./lib/question-parser.ts');
    const { generateId } = requireFromRepo('./lib/utils.ts');
    const { saveTest, applyTestArchiveMetadata, markScrapedTestAsParsed } = requireFromRepo('./lib/database.ts');

    const results = { saved: 0, noQuestions: 0, failed: 0 };
    const failures = [];
    for (const item of selected) {
      const { row, file } = item;
      try {
        const pdfBase64 = fs.readFileSync(file).toString('base64');
        const text = `${row.title || ''} ${row.tournament || ''}`.toLowerCase();
        const difficulty = text.includes('national') ? 'National' : text.includes('state') ? 'State' : text.includes('regional') ? 'Regional' : 'Invitational';
        const parsed = await parseQuestionsFromPDF(pdfBase64, row.topic, difficulty, process.env.OPENAI_API_KEY);
        if (!parsed.success) throw new Error(parsed.error || 'parse failed');
        const questions = normalizeParsedQuestions(parsed.questions, row.topic).map((q) => ({ ...q, id: generateId() }));
        // A handful of fragments is not a test; leave the row for a later pass
        if (questions.length < 5) {
          results.noQuestions++;
          failures.push(`${path.basename(file)}: only ${questions.length} questions extracted`);
          continue;
        }
        const totalPoints = questions.reduce((sum, q) => sum + q.points, 0);
        const title = titleFromFileName(path.basename(file));
        const test = {
          id: generateId(),
          year: row.year || new Date().getFullYear(),
          title,
          description: `From the test archive${row.tournament ? `: ${row.tournament}` : ''}${row.year ? ` ${row.year}` : ''}. ${row.topic}${row.division ? ` · Division ${row.division}` : ''}.`,
          difficulty,
          totalTime: 3600,
          totalPoints,
          topic: normalizeTopic(row.topic),
          questions,
        };
        // An admin save may publish; the import itself is the explicit opt-in
        await saveTest(test, item.sourceUrl, undefined, ownerId || undefined, publish, { isAdmin: true });
        await applyTestArchiveMetadata(test.id, {
          tournament: row.tournament || undefined,
          division: row.division || undefined,
          year: row.year ?? undefined,
        });
        await markScrapedTestAsParsed(row.id, questions.length);
        results.saved++;
        console.log(`  saved ${title} (${questions.length} questions)`);
      } catch (error) {
        results.failed++;
        failures.push(`${path.basename(file)}: ${scrub(error && error.message ? error.message : error)}`);
      }
      // Be a polite API client
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    console.log(`\nsaved ${results.saved} · too few questions ${results.noQuestions} · failed ${results.failed}`);
    for (const failure of failures.slice(0, 30)) console.log(`  ${failure}`);
    if (failures.length > 30) console.log(`  … and ${failures.length - 30} more`);
  } catch (error) {
    console.error('FAILED:', scrub(error && error.message ? error.message : error));
    process.exitCode = 1;
  } finally {
    db.close();
  }
})();
