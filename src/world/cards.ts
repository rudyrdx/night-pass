/**
 * Vegetation cards, drawn in code. They are only ever seen as dark shapes at
 * the edge of the light, so what matters is the outline and some structure
 * inside it, not botany.
 */
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three/webgpu';
import { rng } from './noise';

const SIZE = 1024;

export type CardShape = 'pine-a' | 'pine-b' | 'broadleaf' | 'scrub-a' | 'scrub-b' | 'grass' | 'bare';

/** x, y, w, h in the image, pixels, y down. */
const CELLS: Record<CardShape, [number, number, number, number]> = {
  'pine-a': [0, 0, 256, 640],
  'pine-b': [256, 0, 256, 640],
  broadleaf: [512, 0, 512, 640],
  'scrub-a': [0, 640, 384, 224],
  'scrub-b': [384, 640, 384, 224],
  grass: [0, 864, 512, 160],
  bare: [768, 640, 256, 384],
};

export function cardCell(shape: CardShape): [number, number, number, number] {
  const [x, y, w, h] = CELLS[shape];
  const m = 3;
  return [(x + m) / SIZE, 1 - (y + h - 1) / SIZE, (w - 2 * m) / SIZE, (h - m - 1) / SIZE];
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

export function createCardAtlas(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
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

  // Give fully transparent texels a foliage colour, so filtered edges do not go black or white.
  const img = c.getImageData(0, 0, SIZE, SIZE);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3]! < 8) {
      d[i] = 44;
      d[i + 1] = 52;
      d[i + 2] = 28;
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
