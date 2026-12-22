/**
 * Writes CREDITS.md from the manifests that sit next to the assets, and checks them. Also writes the
 * texts that are published with the game, into public/:
 *   LICENSE.txt               a copy of LICENSE
 *   CREDITS.txt               a copy of CREDITS.md
 *   THIRD-PARTY-NOTICES.txt   the packages that are part of the built game, with their licence texts
 *
 *   node tools/credits/build.mjs
 *
 * Every JSON file under public/assets that lists files with a source is read as a manifest, so a new
 * asset folder needs no change here. The exit code is 1, with one line per problem, when
 *   - a file under public/assets is in no manifest, or a manifest lists a file that is not there;
 *   - an entry has no author, source or licence;
 *   - third-party material is not CC0, public domain or CC BY;
 *   - a CC BY entry has no title or does not say what was changed (the licence asks for both);
 *   - a third-party audio file does not say whether it is a lossy preview or the original
 *     (`"preview": true | false`);
 *   - a file no longer matches the checksum in its manifest;
 *   - something said to be made by this project cannot be made again from the repository: its source
 *     has to be a script in here that names the file and does not read assets-raw (git-ignored,
 *     third-party downloads);
 *   - a package in package.json is not installed or states no licence;
 *   - a package that is part of the game comes without a licence text.
 * CREDITS.md is written even then, with the problems listed at the top, so it never looks cleared when
 * it is not. Lossy previews are listed too, but they are allowed and do not change the exit code.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ASSETS = 'public/assets';
const OUT = 'CREDITS.md';

/** Table headings by folder below public/assets. Anything else gets its folder name. */
const HEADINGS = {
  'audio/engine': 'Engine recordings',
  'audio/sfx': 'Other sounds',
  textures: 'Textures and sky',
};
const PROJECT = 'Night Pass project';
/** What a manifest may say about the project's own files. They fall under the licence in LICENSE. */
const OWN_LICENCE = /^(original work of this project\b.*|project licence)$/i;
/** Content that is made while the game runs, so there is no file to find. Listed once the code exists. */
const MADE_IN_CODE = [
  ['The circuit and its surroundings', 'src/track/index.ts'],
  ['The music', 'src/music/index.ts'],
  ['Dials, labels and other small images in the car', 'src/car/atlas.ts'],
];

const problems = [];
const previews = [];
const notes = [];
const problem = (file, text) => problems.push({ file, text });

const isDict = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLink = (v) => /^https?:\/\/[^\s<>()|]+$/i.test(v);
const isAudio = (f) => /\.(wav|ogg|opus|mp3|m4a|aac|flac|webm)$/i.test(f);
const inRoot = (p) => path.join(ROOT, p);

/** The first of these fields that holds text; lists of names are joined. */
function text(entry, ...names) {
  for (const name of names) {
    const v = [entry[name]].flat().filter((x) => typeof x === 'string' && x.trim());
    if (v.length) return v.map((x) => x.trim()).join(', ');
  }
  return '';
}

/** Licences allowed for third-party material. Null for all others, including CC BY-SA, BY-NC and BY-ND. */
function readLicence(raw) {
  const s = raw.trim().replace(/[\s_-]+/g, ' ').toUpperCase();
  if (/^CC0( 1\.0)?( UNIVERSAL)?$/.test(s) || /CREATIVECOMMONS\.ORG\/PUBLICDOMAIN\/ZERO\/1\.0\/?$/.test(s)) {
    return { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' };
  }
  if (/^PUBLIC DOMAIN( MARK 1\.0)?$/.test(s)) return { name: 'Public domain' };
  const by =
    /^CC BY (1\.0|2\.0|2\.5|3\.0|4\.0)$/.exec(s) ??
    /CREATIVECOMMONS\.ORG\/LICENSES\/BY\/(1\.0|2\.0|2\.5|3\.0|4\.0)\/?$/.exec(s);
  if (by) return { name: `CC BY ${by[1]}`, url: `https://creativecommons.org/licenses/by/${by[1]}/`, by: true };
  return null;
}

/** Why these files cannot be made again from `script` alone; empty if they can. */
function cannotRegenerate(script, files) {
  const file = path.posix.normalize(script);
  if (!/^(tools|src)\/.+\.(mjs|js|ts|py)$/.test(file) || !existsSync(inRoot(file))) {
    return [`source "${script}" is neither a link nor a script in this repository`];
  }
  const code = readFileSync(inRoot(file), 'utf8');
  const why = [];
  if (code.includes('assets-raw')) {
    why.push(`${file} reads assets-raw, which is not in the repository; credit the recordings or images it uses`);
  }
  for (const f of files) {
    const name = path.posix.parse(f.path).name;
    if (!code.includes(name)) why.push(`${file} does not mention "${name}", so it cannot be shown to make it`);
  }
  return why;
}

function walk(dir) {
  if (!existsSync(inRoot(dir))) return [];
  return readdirSync(inRoot(dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]))
    .sort();
}

/** Every file an entry names, whether as `file`, in `files`, or one level down (`maps.diff.file`). */
function filesOf(value, key = '') {
  if (typeof value === 'string') return key === 'file' || key === 'files' ? [{ file: value }] : [];
  if (Array.isArray(value)) return value.flatMap((v) => filesOf(v, key));
  if (!isDict(value)) return [];
  if (typeof value.file === 'string') return [{ file: value.file, md5: value.md5, url: value.url }];
  return Object.entries(value).flatMap(([k, v]) => filesOf(v, key === 'files' && typeof v === 'string' ? key : k));
}

const hasSource = (v) => isDict(v) && ['source', 'sources', 'licence', 'license'].some((k) => k in v);

/** The entries of a manifest: the whole file, a list, or lists and maps by id under any name. */
function entriesOf(data, id = '', depth = 0) {
  if (hasSource(data)) return [{ id: text(data, 'id') || id, entry: data }];
  if (depth > 2 || typeof data !== 'object' || data === null) return [];
  return Object.entries(data).flatMap(([k, v]) => entriesOf(v, k, depth + 1));
}

/** One entry can be made from several recordings, each with its own author and licence. */
function sourcesOf(entry) {
  const list = [entry.sources, entry.source].find((v) => Array.isArray(v) || isDict(v));
  if (!list) return [entry];
  const shared = { changes: text(entry, 'changes', 'changed'), preview: entry.preview };
  return [list].flat().map((s) => (isDict(s) ? { ...shared, ...s } : { ...shared, source: String(s) }));
}

function headingFor(manifest) {
  const dir = path.posix.dirname(manifest).slice(ASSETS.length + 1);
  return HEADINGS[dir] ?? (dir || 'Other assets');
}

// ---- assets -------------------------------------------------------------------------------------

const onDisk = walk(ASSETS);
const covered = new Set();
/** heading -> rows of third-party material */
const tables = new Map();
const own = [];

/** Adds a row, or its file names to an equal row that is already there. */
function addRow(rows, row) {
  const key = ({ usedAs, ...rest }) => JSON.stringify(rest);
  const twin = rows.find((r) => key(r) === key(row));
  if (twin) twin.usedAs = [...new Set([...twin.usedAs, ...row.usedAs])];
  else rows.push(row);
}

/** Records which files an entry covers. True if every one is byte for byte what its publisher offers. */
function cover(files, where) {
  let untouched = true;
  for (const f of files) {
    covered.add(f.path);
    if (!onDisk.includes(f.path)) {
      problem(f.path, `listed in ${where} but not on disk`);
      untouched = false;
    } else if (f.md5) {
      const same = createHash('md5').update(readFileSync(inRoot(f.path))).digest('hex') === f.md5;
      if (!same) problem(f.path, `does not match the checksum in ${where}`);
      untouched &&= same && Boolean(f.url);
    } else untouched = false;
  }
  return untouched;
}

function creditOwn(s, id, files, where) {
  const source = text(s, 'source');
  for (const why of cannotRegenerate(source, files)) problem(where, why);
  addRow(own, { title: text(s, 'title', 'name') || id, source, usedAs: files.map((f) => path.posix.basename(f.path)) });
}

function creditThirdParty(s, id, files, where, untouched, heading) {
  const title = text(s, 'title', 'name');
  const source = text(s, 'source', 'url', 'page');
  const rawLicence = text(s, 'licence', 'license');
  const licence = readLicence(rawLicence);
  const changes = text(s, 'changes', 'changed');
  const usedAs = files.map((f) => path.posix.basename(f.path));

  if (!source) problem(where, 'has no source');
  else if (!isLink(source)) problem(where, `source "${source}" is not a link`);
  if (!rawLicence) problem(where, 'has no licence');
  else if (!licence) problem(where, `licence "${rawLicence}" is not CC0, public domain or CC BY with a version`);
  if (licence?.by && !title) problem(where, 'is CC BY but has no title');
  if (licence?.by && !changes) problem(where, 'is CC BY but does not say what was changed');

  const row = {
    title: title || id || usedAs[0],
    author: text(s, 'author', 'authors'),
    source,
    licence: licence ?? { name: rawLicence },
    changes: changes || (untouched ? 'none' : 'not stated'),
    usedAs,
  };
  if (files.some((f) => isAudio(f.path))) {
    row.quality = s.preview === true ? 'lossy preview' : s.preview === false ? 'original' : '**not stated**';
    if (s.preview === true) previews.push({ title: row.title, source, usedAs });
    else if (s.preview !== false) problem(where, 'does not say whether it is a lossy preview or the original');
  }
  addRow(tables.get(heading) ?? tables.set(heading, []).get(heading), row);
}

for (const manifest of onDisk.filter((f) => f.endsWith('.json'))) {
  let entries;
  try {
    entries = entriesOf(JSON.parse(readFileSync(inRoot(manifest), 'utf8')));
  } catch (e) {
    problem(manifest, `cannot be read: ${e.message}`);
    continue;
  }
  if (!entries.length) continue; // Not a manifest: it has to be covered by one, like any other file.
  covered.add(manifest);

  for (const { id, entry } of entries) {
    const where = `${manifest} "${id || path.posix.basename(manifest)}"`;
    const files = filesOf(entry).map((f) => ({
      ...f,
      path: path.posix.join(path.posix.dirname(manifest), f.file),
    }));
    if (!files.length) {
      notes.push(`${where} names no file; left out of the credits`);
      continue;
    }
    const untouched = cover(files, where);
    const sources = sourcesOf(entry);
    if (!sources.length) problem(where, 'has no source');
    for (const s of sources) {
      if (!text(s, 'author', 'authors')) problem(where, 'has no author');
      if (OWN_LICENCE.test(text(s, 'licence', 'license'))) creditOwn(s, id, files, where);
      else creditThirdParty(s, id, files, where, untouched, headingFor(manifest));
    }
  }
}
for (const file of onDisk) if (!covered.has(file)) problem(file, 'is in no manifest');
for (const [title, source] of MADE_IN_CODE) {
  if (existsSync(inRoot(source))) own.push({ title, source, usedAs: [] });
}

// ---- code dependencies --------------------------------------------------------------------------

const pkg = JSON.parse(readFileSync(inRoot('package.json'), 'utf8'));

function dependency(name) {
  const file = `node_modules/${name}/package.json`;
  if (!existsSync(inRoot(file))) {
    problem(file, 'is not installed, so its licence cannot be read; run pnpm install');
    return { name, version: '?', licence: '?' };
  }
  const p = JSON.parse(readFileSync(inRoot(file), 'utf8'));
  const licence = typeof p.license === 'string' ? p.license : (p.license?.type ?? '');
  if (!licence) problem(file, 'states no licence');
  return { name, version: p.version, licence: licence || '?' };
}

const runtime = Object.keys(pkg.dependencies ?? {}).sort().map(dependency);
const tooling = Object.keys(pkg.devDependencies ?? {}).sort().map(dependency);

// ---- licence texts of the packages in the game -----------------------------------------------------

/** For packages that name their licence but come without its text. */
const STANDARD_TEXTS = {
  MIT: `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  ISC: `Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`,
};

/** The folder of an installed package, looked up the way Node does it, starting from `dir`. */
function installed(name, dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    const found = path.join(d, 'node_modules', name);
    if (existsSync(path.join(found, 'package.json'))) return realpathSync(found);
    if (d === path.dirname(d)) return null;
  }
}

/**
 * The packages in `dependencies` and everything they need in turn. Strudel's published file already
 * contains its own dependencies, so the build does not show them; this list may name one of which
 * nothing is left in the game.
 */
function shippedPackages() {
  const found = new Map();
  const visit = (name, from) => {
    if (name.startsWith('@types/')) return; // Types leave nothing behind.
    const dir = installed(name, from);
    if (!dir) return problem(`node_modules/${name}`, 'is not installed, so its licence text cannot be copied; run pnpm install');
    if (found.has(dir)) return;
    const p = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    found.set(dir, { dir, name: p.name, version: p.version, licence: p.license ?? '?', author: (p.author?.name ?? p.author ?? '').replace(/\s*[<(].*|^\S+@\S+$/g, '') });
    for (const d of Object.keys(p.dependencies ?? {})) visit(d, dir);
  };
  for (const name of Object.keys(pkg.dependencies ?? {})) visit(name, ROOT);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en'));
}

function licenceText(p) {
  const files = readdirSync(p.dir).filter((f) => /^(licen[cs]e|copying|notice)([.-]|$)/i.test(f)).sort();
  if (files.length) return files.map((f) => readFileSync(path.join(p.dir, f), 'utf8').replace(/\r\n?/g, '\n').trim()).join('\n\n');
  const standard = STANDARD_TEXTS[p.licence];
  if (!standard) problem(p.name, `comes without a licence text, and there is no standard one here for "${p.licence}"`);
  const by = p.author ? ` by ${p.author}` : '';
  return `(This package${by} comes without a licence text and says it is under the ${p.licence} licence. The usual text of that licence:)\n\n${standard ?? ''}`;
}

/** Packages with the same licence text share one copy of it. */
function notices() {
  const texts = new Map();
  for (const p of shippedPackages()) {
    const t = licenceText(p);
    if (!texts.has(t)) texts.set(t, []);
    texts.get(t).push(p);
  }
  const line = '='.repeat(80);
  const sections = [...texts].map(([t, list]) => {
    const names = list.map((p) => `${p.name} ${p.version} (${p.licence})\n  https://www.npmjs.com/package/${p.name}`);
    return `${line}\n${names.join('\n')}\n${line}\n\n${t}\n`;
  });
  return `Night Pass: notices of the software in the game

The built game contains code of the packages below. Each stays under its own licence, printed after its
name. Recordings and textures are not listed here but in CREDITS.txt. The game itself is under the GNU
Affero General Public License, version 3 or later: see LICENSE.txt.

${sections.join('\n')}`;
}
const noticesText = notices();

// ---- output -------------------------------------------------------------------------------------

const cell = (s) => String(s).replace(/[\\`*_[\]<>|]/g, '\\$&').replace(/\s+/g, ' ');
const link = (label, url) => (url && isLink(url) ? `[${cell(label)}](${url})` : cell(label));
const code = (names) => names.map((f) => `\`${f}\``).join(', ');
const table = (head, rows) =>
  [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
const byTitle = (a, b) => a.title.localeCompare(b.title, 'en');

function sourceCell(source) {
  if (!isLink(source)) return source ? `\`${source}\`` : '**missing**';
  return `[${new URL(source).hostname.replace(/^www\./, '')}](${source})`;
}

function assetTable(rows) {
  const audio = rows.some((r) => r.quality);
  const head = ['Title', 'Author', 'Source', 'Licence', 'Changes', 'Used as'];
  if (audio) head.push('Recording shipped');
  return table(
    head,
    rows.sort(byTitle).map((r) => {
      const cells = [
        cell(r.title),
        r.author ? cell(r.author) : '**missing**',
        sourceCell(r.source),
        r.licence.name ? link(r.licence.name, r.licence.url) : '**missing**',
        cell(r.changes),
        code(r.usedAs),
      ];
      if (audio) cells.push(r.quality ?? '');
      return cells;
    }),
  );
}

const packages = (list) =>
  table(
    ['Package', 'Version', 'Licence'],
    list.map((d) => [link(d.name, `https://www.npmjs.com/package/${d.name}`), cell(d.version), cell(d.licence)]),
  );

const parts = [
  '# Credits',
  'Generated by `node tools/credits/build.mjs` from the manifests next to the assets. Do not edit by hand.',
];
if (problems.length) {
  parts.push('## Not cleared for release', problems.map((p) => `- \`${p.file}\`: ${cell(p.text)}`).join('\n'));
}
if (previews.length) {
  parts.push(
    '## Still lossy previews',
    'These recordings are the compressed previews from the source page. They are to be replaced with the original files.',
    previews.map((p) => `- ${link(p.title, p.source)}: ${code(p.usedAs)}`).join('\n'),
  );
}
for (const heading of new Set([...Object.values(HEADINGS), ...[...tables.keys()].sort()])) {
  if (tables.has(heading)) parts.push(`## ${heading}`, assetTable(tables.get(heading)));
}
if (own.length) {
  parts.push(
    '## Made by this project',
    'Generated by code in this repository, with no third-party material. These fall under the licence of the project (see `LICENSE`).',
    table(
      ['What', 'Author', 'Made by', 'File'],
      own.sort(byTitle).map((r) => [cell(r.title), PROJECT, `\`${r.source}\``, code(r.usedAs) || 'none, made while the game runs']),
    ),
  );
}
parts.push(
  '## Code',
  'Packages named in `package.json`. This table is part of the game:',
  packages(runtime),
  'These are only used to build and test it:',
  packages(tooling),
);
const credits = `${parts.join('\n\n')}\n`;
writeFileSync(inRoot(OUT), credits);
writeFileSync(inRoot('public/CREDITS.txt'), credits);
writeFileSync(inRoot('public/LICENSE.txt'), readFileSync(inRoot('LICENSE')));
writeFileSync(inRoot('public/THIRD-PARTY-NOTICES.txt'), noticesText);

const thirdParty = [...tables.values()].flat().length;
console.log(
  `${OUT}: ${onDisk.length} files, ${thirdParty} third-party credits, ${own.length} made by this project, ` +
    `${runtime.length + tooling.length} packages`,
);
for (const p of previews) console.log(`preview  ${p.usedAs.join(', ')}: "${p.title}" ${p.source}`);
for (const n of notes) console.log(`note     ${n}`);
if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`PROBLEM  ${p.file}: ${p.text}`);
  process.exitCode = 1;
}
