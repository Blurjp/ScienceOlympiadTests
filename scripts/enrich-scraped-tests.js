#!/usr/bin/env node
/**
 * Fill in season / division / tournament for scraped_tests from a saved copy
 * of the scioly.org "Test Exchange Archive" page.
 *
 *   node scripts/enrich-scraped-tests.js <saved-page.html>            # dry run (default)
 *   node scripts/enrich-scraped-tests.js <saved-page.html> --apply    # write, after a backup
 *
 * Why a saved copy: the wiki sits behind a proof-of-work proxy that only a
 * real browser passes. A copy saved from a browser (File > Save As > "Web
 * Page, HTML Only" or the page source) can be handed to this script, and so
 * can a Wayback Machine snapshot (web.archive.org/web/<id>id_/<url>), which
 * is how the 2025-05-01 copy was used. The parse is the production one
 * (lib/scioly-archive-parser.ts).
 *
 * Matching: a file's wiki path is the same on every copy of the wiki up to
 * its prefix (/w/images/, /wiki/images/, https://scioly.org/wiki/images/),
 * because MediaWiki derives the two hash directories from the file name
 * alone. So rows are matched on that "images/<hash>/<name>" part; anything
 * else is matched on the exact URL.
 *
 * What it changes: only year, tournament, and division, and only where the
 * row has no value yet. Event, type, and title come from whichever copy the
 * row was first scraped from and are left alone, because the copy used here
 * may be older than that scrape. Nothing is inserted. Credentials are read
 * from .env.local (TURSO_DATABASE_URL / TURSO_AUTH_TOKEN) and never printed.
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const repo = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const htmlPath = args.find((a) => !a.startsWith('--'));
if (!htmlPath) {
  console.error('Usage: node scripts/enrich-scraped-tests.js <saved-page.html> [--apply]');
  process.exit(2);
}

function readEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    let value = line.slice(eq + 1).trim();
    if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}
const env = { ...readEnv(path.join(repo, '.env.local')), ...process.env };
if (!env.TURSO_DATABASE_URL) {
  console.error('TURSO_DATABASE_URL is not set (.env.local); refusing to guess a database.');
  process.exit(2);
}
const secrets = [env.TURSO_DATABASE_URL, env.TURSO_AUTH_TOKEN].filter(Boolean);
const scrub = (s) => secrets.reduce((acc, secret) => acc.split(secret).join('[redacted]'), String(s));

// --- the production TypeScript parser, with the project's path alias --------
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

const { parseTestExchangeHTML } = requireFromRepo('./lib/scioly-archive-parser.ts');
const { isValidTopic } = requireFromRepo('./lib/topic-utils.ts');

/** Wayback wraps every URL in its own prefix; recover the original. */
function unwrapWayback(url) {
  return url.replace(/^https?:\/\/web\.archive\.org\/web\/\d+(?:[a-z_]+)?\/(https?:\/\/)/i, '$1');
}

/** The prefix-independent identity of an archived file. */
function archiveKey(rawUrl) {
  const url = unwrapWayback(rawUrl).split('#')[0];
  const wikiFile = url.match(/(?:^|\/)(?:w|wiki)\/(images\/[^?#]+)/);
  return wikiFile ? wikiFile[1] : url;
}

// --- parse -----------------------------------------------------------------
const html = fs.readFileSync(path.resolve(htmlPath), 'utf8');
if (/anubis/i.test(html) && /challenge/i.test(html) && !/Test Exchange/i.test(html)) {
  console.error('That file is the anti-bot challenge page, not the archive. Use a copy saved after the page finished loading in a real browser.');
  process.exit(1);
}
const links = parseTestExchangeHTML(html).filter((link) => link.topic !== 'Unknown' && isValidTopic(link.topic));
const linkByKey = new Map();
for (const link of links) if (!linkByKey.has(archiveKey(link.url))) linkByKey.set(archiveKey(link.url), link);
console.log(
  `parsed ${links.length} file links across ${new Set(links.map((l) => l.topic)).size} events from ${path.basename(htmlPath)}`
);

// --- compare with the database ----------------------------------------------
const { createClient } = requireFromRepo('@libsql/client');
const db = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN });
const FIELDS = ['year', 'tournament', 'division'];

(async () => {
  try {
    const { rows } = await db.execute(
      'SELECT id, url, topic, year, tournament, division FROM scraped_tests'
    );

    let matched = 0;
    const updates = []; // { id, year?, tournament?, division? }
    const gains = { year: 0, tournament: 0, division: 0 };
    const kept = { year: 0, tournament: 0, division: 0 };
    const samples = { year: [], tournament: [], division: [] };

    for (const row of rows) {
      const link = linkByKey.get(archiveKey(row.url));
      if (!link) continue;
      matched++;
      const update = { id: row.id };
      let changed = false;
      for (const field of FIELDS) {
        const next = link[field] || null;
        const current = row[field] ?? null;
        if (!next) continue;
        if (current === null || current === undefined || current === '') {
          update[field] = next;
          gains[field]++;
          changed = true;
          if (samples[field].length < 10) {
            const file = decodeURIComponent((row.url.split('/').pop() || row.url).split('?')[0]).slice(0, 50);
            samples[field].push(`${row.topic} | ${file} → ${next}`);
          }
        } else if (String(current) !== String(next)) {
          kept[field]++;
        }
      }
      if (changed) updates.push(update);
    }

    console.log(`\ndatabase rows: ${rows.length}   matched to the page: ${matched}   unmatched: ${rows.length - matched}`);
    console.log('\nWOULD FILL IN (empty today):');
    for (const field of FIELDS) {
      console.log(`  ${field.padEnd(11)} +${gains[field]}` + (kept[field] ? `   (${kept[field]} already set differently; kept)` : ''));
    }
    const before = (f) => rows.filter((r) => r[f] !== null && r[f] !== undefined && r[f] !== '').length;
    const after = (field, gain) => (rows.length ? Math.round(((before(field) + gain) / rows.length) * 100) : 0) + '%';
    console.log(
      `\ncoverage: season ${after('year', gains.year)} · division ${after('division', gains.division)} · tournament ${after('tournament', gains.tournament)} of all rows`
    );
    for (const field of FIELDS) {
      if (!samples[field].length) continue;
      console.log(`\n--- ${field} samples ---`);
      for (const s of samples[field]) console.log(`  ${s}`);
    }

    if (!apply) {
      console.log('\nDry run. Re-run with --apply to write these fills (a backup is saved first).');
      return;
    }

    // --- write: back up, then fill in chunks -------------------------------
    // Each chunk is one atomic batch; a chunk that fails leaves earlier
    // chunks applied, which a re-run (fill-only, idempotent) completes.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(process.cwd(), `scraped-tests-backup-${stamp}.json`);
    fs.writeFileSync(
      backupPath,
      JSON.stringify({ createdAt: new Date().toISOString(), source: path.resolve(htmlPath), rows })
    );
    console.log(`\nbackup of all ${rows.length} rows written to ${backupPath}`);

    const statements = updates.map((u) => ({
      // Fill only, decided at write time: a value recorded since the SELECT
      // (an admin re-scrape, say) wins over the one this run inferred.
      sql: `UPDATE scraped_tests SET
              year = COALESCE(year, ?),
              tournament = COALESCE(tournament, ?),
              division = COALESCE(division, ?)
            WHERE id = ?`,
      args: [u.year ?? null, u.tournament ?? null, u.division ?? null, u.id],
    }));
    const CHUNK = 200;
    let affected = 0;
    for (let i = 0; i < statements.length; i += CHUNK) {
      const results = await db.batch(statements.slice(i, i + CHUNK));
      for (const result of results) affected += Number(result.rowsAffected || 0);
    }
    console.log(`applied: ${updates.length} rows changed (${affected} affected).`);
  } catch (error) {
    console.error('FAILED:', scrub(error && error.message ? error.message : error));
    process.exitCode = 1;
  } finally {
    db.close();
  }
})();
