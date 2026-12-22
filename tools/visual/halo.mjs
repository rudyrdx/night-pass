// How wide is the glow round the brightest lamps in a capture?
//   node tools/visual/halo.mjs <png> [--n 2]
// Finds the n brightest blobs in the upper two thirds of the picture and prints, for
// rings round each, the median sRGB luma and red channel (0-255). Compare with the
// spec: for a lamp 40 m away on the open road, about 129 at the lamp's edge and about
// 71 at 100 px; under a lamp pool the same glow is about 2.5 times weaker in light.
import sharp from 'sharp';

const args = process.argv.slice(2);
const file = args[0];
const n = Number(args[args.indexOf('--n') + 1] && args.includes('--n') ? args[args.indexOf('--n') + 1] : 2);
const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const { width: W, height: H, channels: C } = info;
const luma = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];

// coarse search on a 16 px grid for saturated cells, skipping the camera text
const cell = 16, found = [];
for (let cy = 6; cy < Math.floor((H * 0.62) / cell); cy++) for (let cx = 0; cx < Math.floor(W / cell); cx++) {
  let s = 0;
  for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) s += luma(((cy * cell + y) * W + cx * cell + x) * C);
  found.push({ x: cx * cell + cell / 2, y: cy * cell + cell / 2, v: s / (cell * cell) });
}
found.sort((a, b) => b.v - a.v);
const picks = [];
for (const f of found) {
  if (picks.every((p) => Math.hypot(p.x - f.x, p.y - f.y) > 120)) picks.push(f);
  if (picks.length >= n) break;
}
const radii = [12, 25, 50, 100, 150, 220];
console.log(file.split(/[\\/]/).pop());
for (const p of picks) {
  const row = [];
  for (const r of radii) {
    const ls = [], rs = [];
    for (let a = 0; a < 360; a += 4) {
      const x = Math.round(p.x + r * Math.cos((a * Math.PI) / 180)), y = Math.round(p.y + r * Math.sin((a * Math.PI) / 180));
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = (y * W + x) * C; ls.push(luma(i)); rs.push(data[i]);
    }
    ls.sort((a, b) => a - b); rs.sort((a, b) => a - b);
    row.push(`r${r}: ${ls[ls.length >> 1].toFixed(0)}/${rs[rs.length >> 1]}`);
  }
  console.log(`  lamp at (${p.x},${p.y}) cell ${p.v.toFixed(0)}  median luma/red  ${row.join('  ')}`);
}
