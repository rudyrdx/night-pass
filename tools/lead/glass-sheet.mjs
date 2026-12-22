import sharp from 'sharp';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.argv[2];
const names = ['driving', 'tunnel-1-exit', 'tunnel-2-exit', 'restart', 'respawn', 'jump-from-tunnel', 'puddle', 'control-soaked'];
const W = 640, H = 360, cols = 4;
const tiles = [];
for (let i = 0; i < names.length; i++) {
  const f = join(dir, `glass-${names[i]}-wet.png`);
  if (!existsSync(f)) continue;
  const label = Buffer.from(`<svg width="${W}" height="26"><rect width="100%" height="100%" fill="#000"/><text x="6" y="19" font-family="Consolas, monospace" font-size="17" fill="#7f7">${names[i]} (water as it was)</text></svg>`);
  const img = await sharp(f).resize(W, H).composite([{ input: label, top: 0, left: 0 }]).jpeg({ quality: 82 }).toBuffer();
  tiles.push({ input: img, left: (tiles.length % cols) * W, top: Math.floor(tiles.length / cols) * H });
}
const rows = Math.ceil(tiles.length / cols);
await sharp({ create: { width: W * cols, height: H * rows, channels: 3, background: '#000' } }).composite(tiles).jpeg({ quality: 82 }).toFile(join(dir, 'glass-sheet.jpg'));
console.log('tiles', tiles.length);
