/** Reads and writes public/assets/textures/manifest.json. Owner: textures. */
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const RAW = path.join(ROOT, 'assets-raw/textures');
export const PUBLIC = path.join(ROOT, 'public/assets/textures');
const FILE = path.join(PUBLIC, 'manifest.json');

export async function readManifest() {
  try {
    return JSON.parse(await readFile(FILE, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { version: 1, textures: {}, skies: {}, generated: {}, failures: [] };
  }
}

/** Written to a temporary name first, so another agent never reads half a file. */
export async function writeManifest(m) {
  await mkdir(PUBLIC, { recursive: true });
  const out = { version: 1, textures: m.textures, skies: m.skies, generated: m.generated, failures: m.failures };
  await writeFile(`${FILE}.tmp`, `${JSON.stringify(out, null, 2)}\n`);
  await rename(`${FILE}.tmp`, FILE);
}
