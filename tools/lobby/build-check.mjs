// node tools/lobby/build-check.mjs
// Builds the published game twice, without and with an address for the lobby's service, and compares. Whoever plays alone
// must fetch the same files either way, but for a few bytes, and no build without an address may hold any of the lobby.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';

/** What the scripts of the game for one may grow by, all together, compressed or not. The entry in the menu is in there. */
const ROOM = 4096;
const SERVICE = 'https://lobby.example.org';
const LOBBY_ONLY = ['play.js', 'play.css'];

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'np-lobby-build-'));

async function files(name, address) {
  process.env.NP_BASE = 'night-pass';
  process.env.VITE_LOBBY_URL = address;
  const outDir = path.join(folder, name);
  await build({ build: { outDir, emptyOutDir: true }, logLevel: 'error' });
  const assets = path.join(outDir, 'assets');
  const found = new Map();
  for (const file of fs.readdirSync(assets).filter(f => /\.(js|css)$/.test(f)).sort()) {
    const plain = file.replace(/-[\w-]{8}(?=\.\w+$)/, '');
    const text = fs.readFileSync(path.join(assets, file), 'utf8');
    // Two files may differ in their hash alone.
    const same = found.get(plain) ?? { count: 0, bytes: 0, text: '' };
    found.set(plain, { count: same.count + 1, bytes: same.bytes + text.length, text: same.text + text });
  }
  return found;
}

try {
  const without = await files('without', '');
  const with_ = await files('with', SERVICE);
  const names = map => [...map].map(([name, { count }]) => name + (count > 1 ? ' x' + count : ''));
  for (const [name, { text }] of without) assert(!/_lobby|td-screen/.test(text), name + ' holds some of the lobby in a build without one');
  assert.deepEqual(names(with_).filter(name => !LOBBY_ONLY.includes(name)), names(without), 'The game for one is cut into other files');
  let more = 0;
  for (const [name, { bytes, text }] of with_) {
    if (LOBBY_ONLY.includes(name)) continue;
    assert(!/_lobby|td-screen/.test(text), name + ' holds some of the lobby');
    const by = bytes - without.get(name).bytes;
    more += by;
    if (by) console.log(name.padEnd(18), (by > 0 ? '+' : '') + by);
  }
  assert(Math.abs(more) < ROOM, `The scripts of the game for one changed by ${more} bytes`);
  console.log(`PASS  ${without.size} scripts and styles without the lobby, the same with it, ${more} bytes more.`,
    'Only for the lobby:', LOBBY_ONLY.map(name => `${name} ${with_.get(name).bytes}`).join(', '));
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
