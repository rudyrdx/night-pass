/**
 * Downloads everything in catalogue.mjs from Poly Haven (CC0) and updates the manifest.
 *   node tools/assets/fetch.mjs            fetch what is missing
 *   node tools/assets/fetch.mjs <id> ...   only these ids
 * Originals go to assets-raw/textures/<id>/, untouched copies to public/assets/textures/<id>/.
 * Any failure is printed, recorded in manifest.failures, and makes the exit code 1.
 * Owner: textures.
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { measureAlbedo } from './albedo.mjs';
import { MAPS, SKIES, TEXTURES } from './catalogue.mjs';
import { PUBLIC, RAW, readManifest, writeManifest } from './manifest.mjs';

const API = 'https://api.polyhaven.com';
const HEADERS = { 'User-Agent': 'asset-fetch/1.0' };
const LICENCE = 'CC0-1.0';
const LICENCE_URL = 'https://polyhaven.com/license';

async function get(url) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(120_000) });
      if (r.ok) return r;
      last = new Error(`HTTP ${r.status} for ${url}`);
      if (r.status === 404) break;
    } catch (e) {
      last = new Error(`${e.message} for ${url}`);
    }
    await new Promise((res) => setTimeout(res, 1500 * (attempt + 1)));
  }
  throw last;
}

const json = async (url) => (await get(url)).json();
const md5 = (buf) => createHash('md5').update(buf).digest('hex');

/** Returns the file's bytes, from assets-raw when the checksum already matches. */
async function original(id, entry) {
  const name = path.basename(new URL(entry.url).pathname);
  const raw = path.join(RAW, id, name);
  try {
    const have = await readFile(raw);
    if (md5(have) === entry.md5) return { name, raw, buf: have };
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const buf = Buffer.from(await (await get(entry.url)).arrayBuffer());
  if (entry.md5 && md5(buf) !== entry.md5) throw new Error(`checksum mismatch for ${entry.url}`);
  await mkdir(path.dirname(raw), { recursive: true });
  await writeFile(raw, buf);
  return { name, raw, buf };
}

async function publish(id, entry) {
  const { name, raw, buf } = await original(id, entry);
  const dir = path.join(PUBLIC, id);
  await mkdir(dir, { recursive: true });
  await copyFile(raw, path.join(dir, name));
  return { file: `${id}/${name}`, bytes: buf.length, md5: entry.md5, url: entry.url, buf };
}

function credit(id, info) {
  return {
    source: `https://polyhaven.com/a/${id}`,
    authors: Object.keys(info.authors),
    licence: LICENCE,
    licenceUrl: LICENCE_URL,
  };
}

async function fetchTexture(t) {
  const [files, info] = await Promise.all([json(`${API}/files/${t.id}`), json(`${API}/info/${t.id}`)]);
  const maps = {};
  let albedo;
  await Promise.all(
    Object.entries(MAPS).map(async ([key, suffix]) => {
      const entry = files[key]?.[t.res]?.jpg;
      if (!entry) throw new Error(`${t.id}: the API lists no ${t.res} JPG for "${key}"`);
      const { buf, ...rec } = await publish(t.id, entry);
      const want = `${t.id}/${t.id}_${suffix}_${t.res}.jpg`;
      if (rec.file !== want) throw new Error(`${t.id}: file is named ${rec.file}, expected ${want}`);
      const { width, height } = await sharp(buf).metadata();
      maps[suffix] = { ...rec, width, height };
      if (suffix === 'diff') albedo = await measureAlbedo(buf, t.role);
    }),
  );
  return {
    role: t.role,
    res: t.res,
    /** Real-world size of one tile, metres. */
    sizeM: info.dimensions ? [info.dimensions[0] / 1000, info.dimensions[1] / 1000].map((v) => +v.toFixed(3)) : null,
    maps: { diff: maps.diff, nor_gl: maps.nor_gl, arm: maps.arm },
    albedo,
    note: t.note,
    ...credit(t.id, info),
  };
}

async function fetchSky(s) {
  const [files, info] = await Promise.all([json(`${API}/files/${s.id}`), json(`${API}/info/${s.id}`)]);
  const entry = files.hdri?.[s.res]?.hdr;
  if (!entry) throw new Error(`${s.id}: the API lists no ${s.res} HDR`);
  const { buf, ...rec } = await publish(s.id, entry);
  const dims = /-Y (\d+) \+X (\d+)/.exec(buf.subarray(0, 2048).toString('latin1'));
  if (!dims) throw new Error(`${s.id}: not a Radiance HDR file`);
  return {
    role: s.role,
    res: s.res,
    ...rec,
    width: Number(dims[2]),
    height: Number(dims[1]),
    note: s.note,
    ...credit(s.id, info),
  };
}

const only = process.argv.slice(2);
const wanted = (x) => only.length === 0 || only.includes(x.id);
const unknown = only.filter((id) => ![...TEXTURES, ...SKIES].some((x) => x.id === id));
if (unknown.length) throw new Error(`not in catalogue.mjs: ${unknown.join(', ')}`);

const manifest = await readManifest();
const failures = [];
/** Failures of earlier runs stay listed until that id is tried again or leaves the catalogue. */
const earlier = manifest.failures.filter((f) => [...TEXTURES, ...SKIES].some((x) => x.id === f.id && !wanted(x)));

async function run(list, fetchOne, section) {
  for (const item of list.filter(wanted)) {
    try {
      manifest[section][item.id] = await fetchOne(item);
      console.log(`ok    ${item.id}`);
    } catch (e) {
      failures.push({ id: item.id, error: e.message });
      console.error(`FAIL  ${item.id}: ${e.message}`);
    }
    manifest.failures = [...earlier, ...failures];
    await writeManifest(manifest);
  }
}

await run(TEXTURES, fetchTexture, 'textures');
await run(SKIES, fetchSky, 'skies');
if (failures.length) process.exitCode = 1;
