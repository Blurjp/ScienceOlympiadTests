#!/usr/bin/env node
/**
 * Build data/drive-archive.json: links to the tests tournaments publish on
 * their own Google Drive, by tournament and event.
 *
 *   node scripts/index-drive-archive.js                 read Drive, write the index
 *   node scripts/index-drive-archive.js --save raw.json  also keep the raw listing
 *   node scripts/index-drive-archive.js --from raw.json  rebuild without calling Drive
 *
 * Reads data/drive-archive-sources.json and lists each public folder with the
 * Drive API (GOOGLE_DRIVE_API_KEY in .env.local). Only names and links are
 * read; no file is downloaded or copied. Run it again to pick up new files
 * and drop folders that are no longer public.
 */
const fs = require('fs');
const path = require('path');

const repo = path.join(__dirname, '..');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: filename,
  });
  module._compile(outputText, filename);
};
const parser = require('../lib/drive-archive-parser.ts');

const SOURCES = path.join(repo, 'data/drive-archive-sources.json');
const OUTPUT = path.join(repo, 'data/drive-archive.json');
const FOLDER = 'application/vnd.google-apps.folder';
const CONCURRENCY = 6;
const MAX_DEPTH = 5;
/** Fewer readable folders than this means an outage, not a clean-up. */
const MIN_READABLE_SHARE = 0.7;

const option = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function apiKey() {
  if (process.env.GOOGLE_DRIVE_API_KEY) return process.env.GOOGLE_DRIVE_API_KEY;
  const file = path.join(repo, '.env.local');
  const line = fs.existsSync(file) && fs.readFileSync(file, 'utf8').match(/^GOOGLE_DRIVE_API_KEY=(.+)$/m);
  if (!line) {
    console.error('GOOGLE_DRIVE_API_KEY is not set (.env.local).');
    process.exit(2);
  }
  return line[1].trim().replace(/^["']|["']$/g, '');
}

async function drive(key, resource, params) {
  const url = new URL(`https://www.googleapis.com/drive/v3/files${resource}`);
  url.search = new URLSearchParams({ supportsAllDrives: 'true', ...params });
  for (let attempt = 0; ; attempt++) {
    let failure;
    try {
      const response = await fetch(url, { headers: { 'X-Goog-Api-Key': key } });
      const body = await response.json();
      if (response.ok) return body;
      const reason = body.error?.errors?.[0]?.reason || '';
      failure = new Error(`${response.status} ${reason}`);
      failure.retry = response.status >= 500 || response.status === 429 || /rateLimit/i.test(reason);
      failure.gone = response.status === 404;
    } catch {
      failure = new Error('network error');
      failure.retry = true;
    }
    if (!failure.retry || attempt >= 5) throw failure;
    await sleep(1000 * 2 ** attempt);
  }
}

async function listFolder(key, id) {
  const files = [];
  let pageToken;
  do {
    const page = await drive(key, '', {
      q: `'${id}' in parents and trashed=false`,
      fields: 'nextPageToken,files(id,name,mimeType,shortcutDetails)',
      pageSize: '1000',
      includeItemsFromAllDrives: 'true',
      ...(pageToken ? { pageToken } : {}),
    });
    files.push(...page.files);
    pageToken = page.nextPageToken;
  } while (pageToken);
  return files;
}

async function readTournament(key, source) {
  const root = await drive(key, `/${source.driveId}`, { fields: 'id,name,mimeType' });
  if (root.mimeType !== FOLDER) return [];
  const files = [];
  const seen = new Set();
  async function walk(id, folders) {
    if (seen.has(id) || folders.length > MAX_DEPTH) return;
    seen.add(id);
    for (const item of await listFolder(key, id)) {
      const target = item.shortcutDetails?.targetId || item.id;
      const mime = item.shortcutDetails?.targetMimeType || item.mimeType;
      if (mime === FOLDER) await walk(target, [...folders, item.name]);
      else files.push({ id: target, name: item.name, mime, path: folders });
    }
  }
  await walk(root.id, []);
  return files;
}

async function readAll(sources) {
  const key = apiKey();
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < sources.length) {
        const i = next++;
        try {
          results[i] = { ...sources[i], files: await readTournament(key, sources[i]) };
        } catch (error) {
          // A folder that is gone is dropped; any other failure must not
          // silently remove a tournament from the site
          if (!error.gone) throw new Error(`${sources[i].name}: ${error.message}`);
          results[i] = { ...sources[i], files: [], error: error.message };
        }
      }
    })
  );
  return results;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function buildFiles(source, division) {
  const seen = new Set();
  const files = [];
  for (const file of source.files) {
    const kind = parser.studyFileKind(file.path, file.name, file.mime);
    if (!kind || seen.has(file.id)) continue;
    const event = parser.eventOf(file.path, file.name);
    const type = parser.fileTypeOf(file.path, file.name);
    // Without an event or a type there is nothing to file it under; the
    // tournament's folder link still reaches it
    if (!event && type === 'other') continue;
    seen.add(file.id);
    const name = file.name.replace(/\.(pdf|docx?|pptx?)$/i, '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
    files.push([file.id, kind, name || file.name, type, event, parser.divisionOf(file.path, file.name, division)]);
  }
  return files;
}

async function main() {
  const { tournaments, attribution, attributionUrl } = JSON.parse(fs.readFileSync(SOURCES, 'utf8'));
  const from = option('--from');
  const onDrive = tournaments.filter((t) => t.driveId);
  const raw = from ? JSON.parse(fs.readFileSync(from, 'utf8')) : await readAll(onDrive);
  const save = option('--save');
  if (save) fs.writeFileSync(save, JSON.stringify(raw));

  const readable = raw.filter((t) => !t.error);
  if (readable.length < onDrive.length * MIN_READABLE_SHARE) {
    throw new Error(`Only ${readable.length} of ${onDrive.length} folders could be read; the index was not changed.`);
  }

  const byId = new Map(readable.map((t) => [t.driveId, t]));
  const ids = new Set();
  const out = [];
  for (const source of tournaments) {
    if (source.driveId && !byId.has(source.driveId)) continue;
    const division = source.division === 'B/C' ? 'BC' : source.division;
    let id = slug(source.name);
    for (let n = 2; ids.has(id); n++) id = `${slug(source.name)}-${n}`;
    ids.add(id);
    const read = byId.get(source.driveId);
    out.push({ id, name: source.name, year: source.year, division, url: source.url, files: read ? buildFiles(read, division) : [] });
  }

  const index = { updatedAt: new Date().toISOString().slice(0, 10), attribution, attributionUrl, tournaments: out };
  // One tournament per line, so a refresh shows which ones changed
  const { tournaments: rows, ...head } = index;
  fs.writeFileSync(
    OUTPUT,
    `${JSON.stringify(head).slice(0, -1)},"tournaments":[\n${rows.map((t) => JSON.stringify(t)).join(',\n')}\n]}\n`
  );

  const files = out.flatMap((t) => t.files);
  const count = (i) => files.reduce((acc, f) => ({ ...acc, [f[i]]: (acc[f[i]] || 0) + 1 }), {});
  console.log(`${out.length} tournaments, ${files.length} files, ${files.filter((f) => f[4]).length} with an event`);
  console.log('types', count(3), 'divisions', count(5));
  console.log('link only:', out.filter((t) => !t.files.length).map((t) => t.name).join('; ') || 'none');
  console.log('no longer public:', raw.filter((t) => t.error).map((t) => t.name).join('; ') || 'none');
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
