/**
 * Labelled contact sheet of Poly Haven maps, for choosing textures by eye.
 *   node tools/assets/candidates.mjs <cache dir> <out.png> <map key> <id> ...
 * Map key is one of the API's names: Diffuse, nor_gl, arm. Owner: textures.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const [cache, out, map, ...ids] = process.argv.slice(2);
if (!ids.length) throw new Error('usage: candidates.mjs <cache dir> <out.png> <map key> <id> ...');
const HEADERS = { 'User-Agent': 'asset-fetch/1.0' };
const CELL = 380;
const LABEL = 24;
const COLS = 5;
await mkdir(cache, { recursive: true });

async function image(id) {
  const file = path.join(cache, `${id}_${map}.jpg`);
  try {
    return await readFile(file);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const list = await fetch(`https://api.polyhaven.com/files/${id}`, { headers: HEADERS });
  if (!list.ok) throw new Error(`${id}: HTTP ${list.status}`);
  const url = (await list.json())[map]?.['1k']?.jpg?.url;
  if (!url) throw new Error(`${id}: no 1k JPG for ${map}`);
  const r = await fetch(url, { headers: HEADERS });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  await writeFile(file, buf);
  return buf;
}

const cells = [];
for (const [i, id] of ids.entries()) {
  const left = (i % COLS) * CELL;
  const top = Math.floor(i / COLS) * (CELL + LABEL);
  let label = id;
  try {
    const buf = await image(id);
    const { channels } = await sharp(buf).stats();
    label += `  mean ${channels.map((c) => Math.round(c.mean)).join('/')}`;
    cells.push({ input: await sharp(buf).resize(CELL - 6, CELL - 6).toBuffer(), left, top: top + LABEL });
  } catch (e) {
    label += '  FAILED';
    console.error(e.message);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CELL}" height="${LABEL}"><text x="3" y="17" font-family="Consolas" font-size="14" fill="#fff">${label}</text></svg>`;
  cells.push({ input: Buffer.from(svg), left, top });
}
const rows = Math.ceil(ids.length / COLS);
await sharp({ create: { width: COLS * CELL, height: rows * (CELL + LABEL), channels: 3, background: '#111' } })
  .composite(cells)
  .png()
  .toFile(out);
console.log(out);
