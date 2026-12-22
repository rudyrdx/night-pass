/**
 * Vegetation cards, drawn in code. What matters is the outline and some
 * structure inside it, not botany: the upper half of the atlas holds the trees
 * and bushes of the slopes, the lower half what stands in the headlights right
 * beside the road (see verge.ts), which is drawn brighter.
 */
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three/webgpu';
import { rng } from './noise';

/** Size of the atlas, pixels. */
export const CARD_WIDTH = 1024;
export const CARD_HEIGHT = 2048;

export type CardShape =
  | 'pine-a' | 'pine-b' | 'broadleaf' | 'scrub-a' | 'scrub-b' | 'grass' | 'bare'
  | 'verge-a' | 'verge-b' | 'tuft' | 'weeds' | 'fern' | 'litter' | 'branch' | 'bush' | 'bark-a' | 'bark-b' | 'birch' | 'stone';

/** x, y, w, h in the image, pixels, y down. */
const CELLS: Record<CardShape, [number, number, number, number]> = {
  'pine-a': [0, 0, 256, 640],
  'pine-b': [256, 0, 256, 640],
  broadleaf: [512, 0, 512, 640],
  'scrub-a': [0, 640, 384, 224],
  'scrub-b': [384, 640, 384, 224],
  grass: [0, 864, 512, 160],
  bare: [768, 640, 256, 384],
  // In the beam, close to the road.
  'verge-a': [0, 1024, 512, 256],
  'verge-b': [512, 1024, 512, 256],
  weeds: [0, 1280, 256, 256],
  fern: [256, 1280, 384, 256],
  litter: [640, 1280, 384, 128],
  branch: [640, 1408, 384, 256],
  // Solid surfaces, no holes: they wrap round trunks and stones.
  'bark-a': [0, 1536, 128, 512],
  'bark-b': [128, 1536, 128, 512],
  birch: [256, 1536, 128, 512],
  tuft: [384, 1536, 256, 128],
  bush: [384, 1664, 512, 384],
  stone: [896, 1664, 128, 128],
};

export function cardCell(shape: CardShape): [number, number, number, number] {
  const [x, y, w, h] = CELLS[shape];
  const m = 3;
  return [(x + m) / CARD_WIDTH, 1 - (y + h - 1) / CARD_HEIGHT, (w - 2 * m) / CARD_WIDTH, (h - m - 1) / CARD_HEIGHT];
}

/** Width over height of a card. */
export function cardAspect(shape: CardShape): number {
  const [, , w, h] = CELLS[shape];
  return w / h;
}

type Ctx = CanvasRenderingContext2D;

/** Foliage colour: `v` 0 deep inside .. 1 outer tips. */
function leaf(r: () => number, v: number, warm = 0): string {
  const l = 34 + v * 92 + (r() - 0.5) * 34;
  return `rgb(${l * (0.86 + warm * 0.22)},${l * 0.93},${l * (0.7 - warm * 0.16)})`;
}

function pine(c: Ctx, seed: number, w: number, h: number, lean: number): void {
  const r = rng(seed);
  const cx = w / 2;
  c.strokeStyle = '#2a2219';
  c.lineWidth = 7;
  c.beginPath();
  c.moveTo(cx, h);
  c.quadraticCurveTo(cx + lean, h * 0.5, cx + lean * 0.4, 8);
  c.stroke();
  // Branch layers from the bottom up, so upper ones overlap lower ones.
  const layers = 46;
  for (let i = 0; i < layers; i++) {
    const t = i / (layers - 1); // 0 bottom, 1 top
    const y = h * (0.93 - t * 0.915);
    const reach = (w * 0.47 * Math.pow(1 - t, 0.78) + 5) * (0.72 + r() * 0.42);
    const n = 5 + Math.round((1 - t) * 6);
    for (let k = 0; k < n; k++) {
      const side = r() < 0.5 ? -1 : 1;
      const len = reach * (0.35 + 0.65 * r());
      const drop = len * (0.24 + 0.26 * r());
      const x0 = cx + lean * (0.4 + (1 - t) * 0.4) * 0.6;
      const depth = r();
      const steps = Math.max(5, Math.round(len / 5));
      for (let q = 0; q < steps; q++) {
        const f = q / steps;
        const x = x0 + side * len * f;
        const yy = y + drop * f * f + (r() - 0.5) * 5;
        c.strokeStyle = leaf(r, depth * 0.55 + f * 0.4);
        c.lineWidth = 1.1 + r() * 1.3;
        c.beginPath();
        c.moveTo(x, yy);
        c.lineTo(x + side * (3 + r() * 9), yy + 4 + r() * 11 * (1 - t * 0.5));
        c.stroke();
        if (r() < 0.6) {
          c.beginPath();
          c.moveTo(x, yy);
          c.lineTo(x + side * r() * 8, yy - r() * 6);
          c.stroke();
        }
      }
    }
  }
}

function branch(c: Ctx, r: () => number, x: number, y: number, a: number, len: number, wide: number, tips: [number, number][]): void {
  const x1 = x + Math.cos(a) * len;
  const y1 = y + Math.sin(a) * len;
  c.lineWidth = Math.max(0.9, wide);
  c.beginPath();
  c.moveTo(x, y);
  c.quadraticCurveTo(x + Math.cos(a + 0.2) * len * 0.5, y + Math.sin(a + 0.2) * len * 0.5, x1, y1);
  c.stroke();
  tips.push([x1, y1]);
  if (len < 14) return;
  const n = 2 + (r() < 0.45 ? 1 : 0);
  for (let i = 0; i < n; i++) branch(c, r, x1, y1, a + (r() - 0.5) * 1.35, len * (0.62 + r() * 0.2), wide * 0.62, tips);
}

function leafy(c: Ctx, seed: number, w: number, h: number, trunk: number, leaves: number, spread: number, warm: number): void {
  const r = rng(seed);
  const tips: [number, number][] = [];
  if (trunk === 0) {
    // Bushes: twigs end at a ragged dome, not at the straight edges of the cell.
    c.beginPath();
    c.moveTo(0, h);
    for (let i = 0; i <= 90; i++) {
      const turn = Math.PI * (1 + i / 90);
      const reach = 0.86 + 0.07 * Math.sin(turn * 9 + seed) + (r() - 0.5) * 0.13;
      c.lineTo(w / 2 + Math.cos(turn) * w * 0.5 * reach, h + Math.sin(turn) * h * reach);
    }
    c.lineTo(w, h);
    c.clip();
  }
  c.strokeStyle = '#2b231a';
  const stems = trunk > 0 ? 1 : 7;
  for (let i = 0; i < stems; i++) {
    const a = -Math.PI / 2 + (stems === 1 ? 0.05 : (i / (stems - 1) - 0.5) * 2.1);
    branch(c, r, w / 2 + (stems === 1 ? 0 : (i - 3) * w * 0.035), h, a, trunk > 0 ? trunk : h * 0.33, trunk > 0 ? 11 : 3.5, tips);
  }
  for (let i = 0; i < leaves; i++) {
    const t = tips[Math.floor(r() * tips.length)]!;
    const x = t[0] + (r() + r() + r() - 1.5) * spread;
    const y = t[1] + (r() + r() + r() - 1.5) * spread;
    // A ragged rounded crown: never let the cell's straight edge cut the foliage.
    const crown = trunk > 0 ? 0.42 : 0.53;
    const ex = (x - w / 2) / (w * 0.47);
    const ey = (y - h * crown) / (h * (y < h * crown ? crown - 0.03 : 1 - crown));
    const lump = 0.12 * Math.sin(Math.atan2(ey, ex) * 5 + seed) + 0.08 * Math.sin(Math.atan2(ey, ex) * 11 + seed * 2);
    if (Math.hypot(ex, ey) > 0.68 + lump + r() * 0.12 || y > h - 1) continue;
    const light = Math.min(1, Math.max(0, 1 - y / h)) * 0.6 + r() * 0.4;
    c.fillStyle = leaf(r, light, warm);
    c.save();
    c.translate(x, y);
    c.rotate(r() * 6.3);
    c.beginPath();
    c.ellipse(0, 0, 1.3 + r() * 2.3, 0.8 + r() * 1.2, 0, 0, 6.3);
    c.fill();
    c.restore();
  }
}

function grass(c: Ctx, seed: number, w: number, h: number): void {
  const r = rng(seed);
  for (let i = 0; i < 900; i++) {
    const x = 14 + r() * (w - 28);
    const edge = Math.min(1, Math.min(x, w - x) / 90);
    const len = h * (0.25 + 0.72 * r() * r()) * (0.35 + 0.65 * edge);
    const bend = (r() - 0.5) * len * 0.9;
    c.strokeStyle = leaf(r, r() * 0.9, 0.5 + r() * 0.5);
    c.lineWidth = 1 + r() * 1.4;
    c.beginPath();
    c.moveTo(x, h);
    c.quadraticCurveTo(x + bend * 0.2, h - len * 0.7, x + bend, h - len);
    c.stroke();
  }
}

/** Something that grows in the light at the roadside: yellow-green when fresh, straw when dead. `v` 0 at the root .. 1 at the tip. */
function blade(r: () => number, v: number, dead: number): string {
  const l = 52 + v * 104 + (r() - 0.5) * 38;
  // From moss green to straw. The halogen light adds yellow on top; measured on real frames, wet grass in the
  // beam is about 119/109/35 at the foot of a rail and 74/91/34 on a bank.
  const red = 0.7 + dead * 0.38;
  const blue = 0.54 + dead * 0.08;
  return `rgb(${l * red},${l * (1 - dead * 0.08)},${l * blue})`;
}

/** One bent blade that gets lighter and thinner towards its tip. */
function drawBlade(c: Ctx, r: () => number, x: number, y: number, len: number, bend: number, wide: number, dead: number): void {
  let px = x;
  let py = y;
  const steps = 4;
  for (let i = 1; i <= steps; i++) {
    const f = i / steps;
    const nx = x + bend * f * f;
    const ny = y - len * (f - 0.22 * f * f * Math.min(1, Math.abs(bend) / Math.max(1, len)));
    c.strokeStyle = blade(r, f * 0.9, dead);
    c.lineWidth = Math.max(0.8, wide * (1.15 - f * 0.75));
    c.beginPath();
    c.moveTo(px, py);
    c.lineTo(nx, ny);
    c.stroke();
    px = nx;
    py = ny;
  }
}

/** A strip of rough verge: several clumps of different height with thin places between them. Never an even hedge. */
function verge(c: Ctx, seed: number, w: number, h: number, thin: number): void {
  const r = rng(seed);
  const clumps = Array.from({ length: 7 }, (_, i) => ({ x: w * (0.09 + (0.82 * (i + r() * 0.9)) / 7), wide: w * (0.05 + r() * 0.08), tall: h * (0.3 + 0.62 * r() * (0.45 + 0.55 * r())), dead: r() }));
  // Matted low growth first.
  for (let i = 0; i < 620 * thin; i++) {
    const x = 16 + r() * (w - 32);
    const edge = Math.min(1, Math.min(x, w - x) / 70);
    drawBlade(c, r, x, h, h * (0.1 + 0.2 * r()) * edge, (r() - 0.5) * 46, 2 + r() * 1.6, r() * 0.9);
  }
  for (const k of clumps) {
    const n = Math.round(75 * thin);
    for (let i = 0; i < n; i++) {
      const at = (r() + r() + r() - 1.5) / 1.5;
      const len = k.tall * (0.45 + 0.55 * r()) * (1 - 0.45 * at * at);
      drawBlade(c, r, Math.min(w - 8, Math.max(8, k.x + at * k.wide)), h, len, at * len * 0.7 + (r() - 0.5) * len * 0.5, 1.8 + r() * 1.8, k.dead * 0.6 + r() * 0.4);
    }
  }
  // A few bent dead stalks with seed heads stand out of it.
  for (let i = 0; i < 5; i++) {
    const x = w * (0.12 + 0.76 * r());
    const len = h * (0.62 + 0.32 * r());
    const bend = (r() - 0.5) * 70;
    drawBlade(c, r, x, h, len, bend, 2.2, 1);
    c.strokeStyle = blade(r, 0.9, 0.9);
    c.lineWidth = 4;
    c.beginPath();
    c.moveTo(x + bend * 0.8, h - len * 0.86);
    c.lineTo(x + bend, h - len * (1 - 0.22 * Math.min(1, Math.abs(bend) / len)));
    c.stroke();
  }
}

/** One tussock: blades that fan out from a narrow root, for ledges where nothing hides a straight lower edge. */
function tuft(c: Ctx, seed: number, w: number, h: number): void {
  const r = rng(seed);
  for (let i = 0; i < 230; i++) {
    const a = (r() + r() - 1) * 1.25;
    const len = h * (0.5 + 0.46 * r()) * (1 - 0.12 * Math.abs(a));
    drawBlade(c, r, w / 2 + a * 22 + (r() - 0.5) * 16, h, len, Math.sin(a) * len * 1.05, 2 + r() * 1.6, r());
  }
}

/**
 * Ends of a strip of growth: dark between the roots, ragged along the ground and rounded off
 * at both sides, so a row of cards never shows as a flight of steps.
 */
function ground(c: Ctx, seed: number, w: number, h: number): void {
  const r = rng(seed);
  c.globalCompositeOperation = 'source-atop';
  const shade = c.createLinearGradient(0, h, 0, h * 0.55);
  shade.addColorStop(0, 'rgba(14,16,8,0.72)');
  shade.addColorStop(1, 'rgba(14,16,8,0)');
  c.fillStyle = shade;
  c.fillRect(0, 0, w, h);
  c.globalCompositeOperation = 'destination-out';
  c.fillStyle = '#000';
  let tooth = 0;
  for (let x = 0; x < w; x += 5) {
    const side = Math.max(0, 1 - Math.min(x, w - x) / (w * 0.2));
    tooth += (h * (0.02 + 0.11 * r() * r()) - tooth) * 0.6;
    const up = tooth + h * 0.3 * side * side;
    c.fillRect(x, h - up, 5.5, up + 1);
  }
  c.globalCompositeOperation = 'source-over';
}

/** Broad-leaved weeds: stems with leaves that get smaller upwards. */
function weeds(c: Ctx, seed: number, w: number, h: number): void {
  const r = rng(seed);
  for (let i = 0; i < 150; i++) drawBlade(c, r, w * (0.12 + 0.76 * r()), h, h * (0.12 + 0.3 * r()), (r() - 0.5) * 60, 2.4, r());
  for (let s = 0; s < 9; s++) {
    const x = w * (0.2 + 0.6 * r());
    const len = h * (0.4 + 0.55 * r());
    const bend = (x / w - 0.5) * 90 + (r() - 0.5) * 40;
    const dead = r() < 0.4 ? 0.9 : 0.1;
    drawBlade(c, r, x, h, len, bend, 3, dead);
    for (let k = 0; k < 11; k++) {
      const f = 0.12 + (0.88 * k) / 11;
      const big = (15 * (1.15 - f) + 4) * (0.7 + r() * 0.6);
      const side = k % 2 ? 1 : -1;
      c.fillStyle = blade(r, 0.35 + f * 0.6, dead);
      c.save();
      c.translate(x + bend * f * f + side * big * 0.8, h - len * f);
      c.rotate(side * (-0.5 + r() * 0.9));
      c.beginPath();
      c.ellipse(0, 0, big, big * 0.4, 0, 0, 6.3);
      c.fill();
      c.restore();
    }
  }
}

/** Bracken: arching fronds from one root, half of them brown. */
function fern(c: Ctx, seed: number, w: number, h: number): void {
  const r = rng(seed);
  for (let i = 0; i < 13; i++) {
    const a = -Math.PI / 2 + ((i + r() * 0.8) / 13 - 0.5) * 2.7;
    const len = h * (0.72 + 0.35 * r());
    const dead = r() < 0.5 ? 0.75 + r() * 0.25 : r() * 0.3;
    for (let k = 0; k < 26; k++) {
      const f = k / 26;
      const x = w / 2 + Math.cos(a) * len * f * 1.05;
      const y = h - 2 + Math.sin(a) * len * f * 0.98 + h * 0.34 * f * f * (0.4 + Math.abs(Math.cos(a)));
      const leafLen = 34 * Math.sin(Math.PI * Math.min(1, 0.16 + f * 0.86)) * (0.75 + r() * 0.4);
      for (const side of [-1, 1]) {
        c.strokeStyle = blade(r, 0.25 + f * 0.7, dead);
        c.lineWidth = 3.4 * (1.1 - f * 0.6);
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(x + Math.cos(a + side * 1.15) * leafLen, y + Math.sin(a + side * 1.15) * leafLen + leafLen * 0.25);
        c.stroke();
      }
    }
  }
}

/** Wet leaves, twigs and small stones, a low uneven heap. */
function litter(c: Ctx, seed: number, w: number, h: number): void {
  const r = rng(seed);
  for (let i = 0; i < 620; i++) {
    const x = 12 + r() * (w - 24);
    const top = h * (0.18 + 0.5 * Math.pow(Math.sin((x / w) * Math.PI), 0.7) * (0.55 + 0.45 * Math.sin(x * 0.045 + seed) * Math.sin(x * 0.017 + 1)));
    const y = h - r() * top;
    const l = 58 + 92 * r() * r() + (1 - (h - y) / h) * 18;
    const tan = r();
    c.fillStyle = tan < 0.7 ? `rgb(${l * 1.12},${l * 0.88},${l * 0.52})` : `rgb(${l},${l * 0.98},${l * 0.86})`;
    c.save();
    c.translate(x, y);
    c.rotate((r() - 0.5) * 1.8);
    c.beginPath();
    c.ellipse(0, 0, 5 + r() * 8, 2.4 + r() * 3.6, 0, 0, 6.3);
    c.fill();
    c.restore();
  }
}

/** A dead branch that grows out of the left edge, half way up, with twigs. */
function deadBranch(c: Ctx, seed: number, w: number, h: number): void {
  const r = rng(seed);
  const twig = (x: number, y: number, a: number, len: number, wide: number): void => {
    const l = 92 + r() * 58;
    c.strokeStyle = `rgb(${l * 0.92},${l},${l * 0.86})`;
    c.lineWidth = Math.max(1.6, wide);
    const x1 = Math.min(w - 5, x + Math.cos(a) * len);
    const y1 = Math.min(h - 5, Math.max(5, y + Math.sin(a) * len));
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x1, y1);
    c.stroke();
    if (len < 13 || wide < 1.2) return;
    twig(x1, y1, a + (r() - 0.45) * 0.55, len * (0.8 + r() * 0.12), wide * 0.84);
    if (r() < 0.72) twig(x1, y1, a + (r() < 0.5 ? -1 : 1) * (0.5 + r() * 0.6), len * 0.72, wide * 0.55);
  };
  twig(0, h * 0.5, -0.1, 58, 9);
}

/** Bark as wide as half a turn of the trunk: furrows, scales, moss that thickens towards the foot, pale lichen. */
function bark(c: Ctx, seed: number, w: number, h: number, kind: 'pine' | 'oak' | 'birch'): void {
  const r = rng(seed);
  const base = kind === 'birch' ? 186 : kind === 'pine' ? 132 : 142;
  c.fillStyle = kind === 'birch' ? `rgb(${base},${base},${base * 0.92})` : `rgb(${base * 0.9},${base * 0.97},${base * 0.86})`;
  c.fillRect(0, 0, w, h);
  if (kind === 'birch') {
    for (let i = 0; i < 95; i++) {
      const l = 24 + r() * 50;
      c.fillStyle = `rgba(${l},${l},${l * 0.9},${0.5 + r() * 0.5})`;
      c.fillRect(r() * w - 14, r() * h, 6 + r() * r() * 58, 1.5 + r() * 4);
    }
  } else {
    for (let i = 0; i < 520; i++) {
      const dark = r() < 0.6;
      const l = dark ? 42 + r() * 46 : 150 + r() * 55;
      c.strokeStyle = `rgba(${l * 0.92},${l * 0.95},${l * 0.84},${0.35 + r() * 0.5})`;
      c.lineWidth = 1.5 + r() * 3.5;
      const x = r() * w;
      const y = r() * h;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + (r() - 0.5) * 12, y + (kind === 'pine' ? 10 + r() * 24 : 24 + r() * 60));
      c.stroke();
    }
  }
  // Lichen above, moss below.
  for (let i = 0; i < 150; i++) {
    const v = r();
    const y = h * v;
    const moss = r() < v * v;
    const l = moss ? 112 + r() * 46 : 164 + r() * 50;
    c.fillStyle = moss ? `rgba(${l * 0.82},${l},${l * 0.42},${0.3 + r() * 0.45})` : `rgba(${l * 0.9},${l},${l * 0.84},${0.18 + r() * 0.4})`;
    c.beginPath();
    c.ellipse(r() * w, y, 3 + r() * 13, 4 + r() * 20, 0, 0, 6.3);
    c.fill();
  }
}

/** Broken grey stone with wet dark and pale faces. */
function stone(c: Ctx, seed: number, w: number, h: number): void {
  const r = rng(seed);
  c.fillStyle = 'rgb(122,120,108)';
  c.fillRect(0, 0, w, h);
  for (let i = 0; i < 260; i++) {
    const l = 60 + r() * 120;
    c.fillStyle = `rgba(${l},${l * 0.98},${l * 0.88},0.4)`;
    c.fillRect(r() * w - 10, r() * h - 10, 4 + r() * 26, 3 + r() * 16);
  }
}

/** A ragged bush in the light: bare arching canes and what is left of the leaves. */
function bush(c: Ctx, seed: number, w: number, h: number): void {
  const r = rng(seed);
  const tips: [number, number, number][] = [];
  for (let i = 0; i < 34; i++) {
    const a = -Math.PI / 2 + ((i + r()) / 34 - 0.5) * 2.5;
    const len = h * (0.55 + 0.42 * r());
    const droop = h * (0.1 + 0.3 * r());
    const dead = r();
    let px = w / 2 + (i / 34 - 0.5) * w * 0.4;
    let py = h;
    const x0 = px;
    for (let k = 1; k <= 14; k++) {
      const f = k / 14;
      const x = x0 + Math.cos(a) * len * f * 1.2;
      const y = h + Math.sin(a) * len * f + droop * f * f * Math.abs(Math.cos(a));
      const l = 70 + 60 * r();
      c.strokeStyle = `rgb(${l * 1.02},${l * 0.92},${l * 0.68})`;
      c.lineWidth = 3.4 * (1.1 - f * 0.8);
      c.beginPath();
      c.moveTo(px, py);
      c.lineTo(x, y);
      c.stroke();
      px = x;
      py = y;
      if (f > 0.22) tips.push([x, y, dead]);
    }
  }
  for (let i = 0; i < 2900; i++) {
    const t = tips[Math.floor(r() * tips.length)]!;
    const x = t[0] + (r() + r() - 1) * 26;
    const y = t[1] + (r() + r() - 1) * 24;
    if (x < 6 || x > w - 6 || y < 5 || y > h - 1) continue;
    c.fillStyle = blade(r, 0.15 + 0.85 * r() * (1 - (y / h) * 0.55), t[2] * 0.7);
    c.save();
    c.translate(x, y);
    c.rotate(r() * 6.3);
    c.beginPath();
    c.ellipse(0, 0, 3 + r() * 4.6, 1.8 + r() * 2.4, 0, 0, 6.3);
    c.fill();
    c.restore();
  }
}

export function createCardAtlas(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const c = canvas.getContext('2d')!;
  c.lineCap = 'round';
  const at = (shape: CardShape, draw: (w: number, h: number) => void): void => {
    const [x, y, w, h] = CELLS[shape];
    c.save();
    c.beginPath();
    c.rect(x + 2, y + 2, w - 4, h - 2);
    c.clip();
    c.translate(x, y);
    draw(w, h);
    c.restore();
  };
  at('pine-a', (w, h) => pine(c, 5, w, h, 5));
  at('pine-b', (w, h) => pine(c, 19, w, h, -12));
  at('broadleaf', (w, h) => leafy(c, 31, w, h, h * 0.27, 21000, 66, 0.15));
  at('scrub-a', (w, h) => leafy(c, 43, w, h, 0, 9500, 38, 0.25));
  at('scrub-b', (w, h) => leafy(c, 57, w, h, 0, 4200, 30, 0.55));
  at('grass', (w, h) => grass(c, 61, w, h));
  at('bare', (w, h) => leafy(c, 73, w, h, h * 0.29, 420, 14, 0.6));
  at('verge-a', (w, h) => {
    verge(c, 101, w, h, 1);
    ground(c, 103, w, h);
  });
  at('verge-b', (w, h) => {
    verge(c, 117, w, h, 0.62);
    ground(c, 119, w, h);
  });
  at('tuft', (w, h) => tuft(c, 127, w, h));
  at('weeds', (w, h) => weeds(c, 131, w, h));
  at('fern', (w, h) => fern(c, 139, w, h));
  at('litter', (w, h) => litter(c, 149, w, h));
  at('branch', (w, h) => deadBranch(c, 157, w, h));
  at('bush', (w, h) => bush(c, 163, w, h));
  at('bark-a', (w, h) => bark(c, 173, w, h, 'pine'));
  at('bark-b', (w, h) => bark(c, 181, w, h, 'oak'));
  at('birch', (w, h) => bark(c, 191, w, h, 'birch'));
  at('stone', (w, h) => stone(c, 199, w, h));

  // Give fully transparent texels a foliage colour, so filtered edges do not go black or white.
  const img = c.getImageData(0, 0, CARD_WIDTH, CARD_HEIGHT);
  const d = img.data;
  const lower = CARD_WIDTH * 1024 * 4;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3]! < 8) {
      const lit = i >= lower;
      d[i] = lit ? 92 : 44;
      d[i + 1] = lit ? 104 : 52;
      d[i + 2] = lit ? 62 : 28;
      d[i + 3] = Math.max(1, d[i + 3]!);
    }
  }
  c.putImageData(img, 0, 0);

  const t = new CanvasTexture(canvas);
  t.name = 'card atlas';
  t.colorSpace = SRGBColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  return t;
}
