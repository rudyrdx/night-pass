// Look for the red summit beacon: saturated red pixels above the horizon in captures.
//   node tools/visual/find-red.mjs <folder with view PNGs>
// Skips the recording dot in the camera text (top-left). Prints, per picture, the
// clusters of strongly red pixels above y = 400 with their position and size.
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.png') && n !== 'contact.png').sort()) {
  const { data, info } = await sharp(path.join(dir, f)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, channels: C } = info;
  const cells = new Map();
  for (let y = 0; y < 400; y++) for (let x = 0; x < W; x++) {
    if (y < 100 && x < 700) continue;
    const i = (y * W + x) * C; const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r > 110 && g < r * 0.45 && b < r * 0.45) {
      const key = Math.floor(x / 24) + ',' + Math.floor(y / 24);
      const c = cells.get(key) ?? { n: 0, x: 0, y: 0, r: 0 };
      c.n++; c.x += x; c.y += y; c.r = Math.max(c.r, r); cells.set(key, c);
    }
  }
  const list = [...cells.values()].filter((c) => c.n >= 3).sort((a, b) => b.n - a.n).slice(0, 4)
    .map((c) => `(${Math.round(c.x / c.n)},${Math.round(c.y / c.n)}) ${c.n}px r${c.r}`);
  console.log(f.padEnd(24), list.length ? list.join('  ') : '-');
}
