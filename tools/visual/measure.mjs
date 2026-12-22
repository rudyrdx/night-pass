// Pixel levels of named regions in captures of the assembled game (head camera, 1920x1080).
// Owner: the visual director. Read-only on the pictures.
//
//   node tools/visual/measure.mjs <png> [<png> ...]
//   node tools/visual/measure.mjs --regions "name:x,y,w,h;name2:x,y,w,h" <png>
//
// Prints, per region: mean sRGB luma (0-255), standard deviation, min, max, mean R G B,
// and for the whole frame: mean, share of pixels at clip (>= 250), 1st percentile.
import sharp from 'sharp';
import path from 'node:path';

const args = process.argv.slice(2);
let regions = {
  cabinLeft: [60, 300, 200, 200],
  cabinLow: [100, 900, 200, 150],
  roofHeader: [700, 15, 600, 60],
  skyGlass: [600, 180, 500, 110],
  groundDark: [520, 365, 260, 50],
  roadFar: [950, 450, 200, 30],
  roadMid: [950, 500, 250, 60],
  roadNear: [900, 610, 400, 80],
  rail: [520, 520, 120, 40],
  rearMirror: [1500, 200, 350, 100],
  doorMirror: [20, 730, 200, 130],
};
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--regions') {
    regions = {};
    for (const part of args[++i].split(';')) {
      const [name, box] = part.split(':');
      regions[name] = box.split(',').map(Number);
    }
  } else files.push(args[i]);
}

const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

for (const file of files) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels: C } = info;
  const px = (x, y) => (y * W + x) * C;
  // whole frame
  const hist = new Uint32Array(256);
  let sum = 0, clip = 0;
  for (let i = 0; i < W * H; i++) {
    const l = luma(data[i * C], data[i * C + 1], data[i * C + 2]);
    sum += l; hist[Math.min(255, Math.round(l))]++;
    if (Math.max(data[i * C], data[i * C + 1], data[i * C + 2]) >= 250) clip++;
  }
  let acc = 0, p1 = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= W * H * 0.01) { p1 = v; break; } }
  console.log(`\n${path.basename(file)}  ${W}x${H}  frame mean ${(sum / (W * H)).toFixed(1)}  at clip ${(100 * clip / (W * H)).toFixed(2)}%  1st pct ${p1}`);
  console.log('  region        mean    sd   min  max     R     G     B');
  for (const [name, [x0, y0, w, h]] of Object.entries(regions)) {
    let n = 0, s = 0, s2 = 0, mn = 255, mx = 0, r = 0, g = 0, b = 0;
    for (let y = y0; y < Math.min(H, y0 + h); y++) for (let x = x0; x < Math.min(W, x0 + w); x++) {
      const i = px(x, y); const l = luma(data[i], data[i + 1], data[i + 2]);
      n++; s += l; s2 += l * l; mn = Math.min(mn, l); mx = Math.max(mx, l); r += data[i]; g += data[i + 1]; b += data[i + 2];
    }
    const m = s / n, sd = Math.sqrt(Math.max(0, s2 / n - m * m));
    console.log(`  ${name.padEnd(12)} ${m.toFixed(1).padStart(5)} ${sd.toFixed(1).padStart(5)} ${mn.toFixed(0).padStart(5)} ${mx.toFixed(0).padStart(4)} ${(r / n).toFixed(0).padStart(5)} ${(g / n).toFixed(0).padStart(5)} ${(b / n).toFixed(0).padStart(5)}`);
  }
}
