// node tools/lobby/build-check.mjs
// Builds the published game twice, as it is and with the lobby taken out, and compares. Whoever plays alone must fetch
// the same files either way, but for a few bytes, and none of them may hold any of the lobby.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';

/** What the scripts of the game for one may grow by, all together, before they are compressed. */
const ROOM = 4096;
/** The files only the lobby fetches. */
const LOBBY = /^(play|relays)\.(js|css)$/;
const TRACES = /_lobby|td-screen|trystero|nostr|wss:/i;

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'np-lobby-build-'));
const withoutLobby = {
  name: 'without-the-lobby',
  enforce: 'pre',
  resolveId: id => (id === './lobby/play' ? '\0no-lobby' : null),
  load: id => (id === '\0no-lobby' ? 'export const createLobby = () => { throw new Error("No lobby"); };' : null),
};

async function files(name, plugins = []) {
  process.env.NP_BASE = 'night-pass';
  const outDir = path.join(folder, name);
  await build({ build: { outDir, emptyOutDir: true }, logLevel: 'error', plugins });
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
  const without = await files('without', [withoutLobby]);
  const built = await files('with');
  const alone = map => [...map].filter(([name]) => !LOBBY.test(name) && !/no-lobby/.test(name));
  const names = map => alone(map).map(([name, { count }]) => name + (count > 1 ? ' x' + count : ''));
  assert.deepEqual(names(built), names(without), 'The game for one is cut into other files because of the lobby');
  let more = 0;
  for (const [name, { bytes, text }] of alone(built)) {
    assert(!TRACES.test(text), name + ' holds some of the lobby');
    const by = bytes - without.get(name).bytes;
    more += by;
    if (by) console.log(name.padEnd(18), (by > 0 ? '+' : '') + by);
  }
  assert(Math.abs(more) < ROOM, `The scripts of the game for one changed by ${more} bytes`);
  const own = [...built].filter(([name]) => LOBBY.test(name)).map(([name, { bytes }]) => `${name} ${bytes}`);
  assert(own.length > 0, 'There is no lobby in this build');
  console.log(`PASS  ${names(built).length} scripts and styles for the game for one, with and without the lobby, ${more} bytes more with it.`,
    'Only for the lobby:', own.join(', '));
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
