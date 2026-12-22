/**
 * The one sign atlas, 2048 x 2048, drawn at load. It holds masks, not colours,
 * so every instance can bring its own:
 *
 *   R  ink: tube, letter or line, sharp
 *   G  the same blurred: light a tube throws on the board behind it
 *   B  second ink: small print, frame, pictogram (often a second colour)
 *
 *   y    0..639   16 blades   128 x 640
 *   y  640..1151   8 tubes    256 x 512
 *   y 1152..1663  12 boxes    512 x 170
 *   y 1664..1791   4 stacks   512 x 128
 *   y 1792..2047   8 boards   256 x 256   (gantry and road signs, reflector)
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RGBAFormat, UnsignedByteType } from 'three/webgpu';
import { NAMES, PICTOGRAMS, column, glyph, pictogram, word, type Pen } from './lettering';
import { rng } from './noise';

export const ATLAS_SIZE = 2048;
export type Cell = [u0: number, v0: number, du: number, dv: number];

export const COUNTS = { blade: 16, tube: 8, box: 12, stack: 4, board: 8 } as const;
export type Sheet = keyof typeof COUNTS;

const LAYOUT: Record<Sheet, { y: number; w: number; h: number; perRow: number }> = {
  blade: { y: 0, w: 128, h: 640, perRow: 16 },
  tube: { y: 640, w: 256, h: 512, perRow: 8 },
  box: { y: 1152, w: 512, h: 170, perRow: 4 },
  stack: { y: 1664, w: 512, h: 128, perRow: 4 },
  board: { y: 1792, w: 256, h: 256, perRow: 8 },
};

/** Order of the `board` cells. */
export const BOARDS = ['chevron', 'n150', 'n100', 'n50', 'ahead', 'split', 'limit', 'reflector'] as const;
export type Board = (typeof BOARDS)[number];

function rect(sheet: Sheet, index: number): [number, number, number, number] {
  const l = LAYOUT[sheet];
  const i = ((index % COUNTS[sheet]) + COUNTS[sheet]) % COUNTS[sheet];
  return [(i % l.perRow) * l.w, l.y + Math.floor(i / l.perRow) * l.h, l.w, l.h];
}

/** Where a face sits: u0, v0, du, dv with v up, inset by two texels. */
export function cellOf(sheet: Sheet, index: number): Cell {
  const [x, y, w, h] = rect(sheet, index);
  const e = 2;
  return [(x + e) / ATLAS_SIZE, 1 - (y + h - e) / ATLAS_SIZE, (w - 2 * e) / ATLAS_SIZE, (h - 2 * e) / ATLAS_SIZE];
}

export const boardCell = (b: Board): Cell => cellOf('board', BOARDS.indexOf(b));

function layer(): Pen {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = ATLAS_SIZE;
  const c = canvas.getContext('2d', { willReadFrequently: true });
  if (!c) throw new Error('world-city: no 2D canvas for the sign atlas');
  c.fillStyle = '#000';
  c.fillRect(0, 0, ATLAS_SIZE, ATLAS_SIZE);
  c.fillStyle = c.strokeStyle = '#fff';
  return c;
}

export function createSignAtlas(seed = 41): DataTexture {
  const ink = layer();
  const second = layer();
  const r = rng(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  let nextName = 0;
  const name = (): string => NAMES[nextName++ % NAMES.length]!;
  const number = (digits: number): string => Array.from({ length: digits }, () => String(Math.floor(r() * 10))).join('');

  const inside = (sheet: Sheet, i: number, draw: (w: number, h: number) => void): void => {
    const [x, y, w, h] = rect(sheet, i);
    for (const c of [ink, second]) {
      c.save();
      c.beginPath();
      c.rect(x + 2, y + 2, w - 4, h - 4);
      c.clip();
      c.translate(x, y);
    }
    draw(w, h);
    for (const c of [ink, second]) c.restore();
  };

  for (let i = 0; i < COUNTS.blade; i++) {
    inside('blade', i, (w, h) => {
      const style = i % 4;
      if (style === 0) {
        column(ink, name(), w / 2, 100, w * 0.5, h - 130, 13);
        pictogram(second, pick(PICTOGRAMS), 34, 24, 60, 6);
      } else if (style === 1) {
        for (let k = 0; k < 6; k++) glyph(ink, 22, 18 + k * 90, 84, 9, r);
        word(second, number(2), w / 2, h - 46, 74, 44, 7);
      } else if (style === 2) {
        column(ink, name(), w / 2, 26, w * 0.44, h * 0.66, 11);
        for (let k = 0; k < 3; k++) glyph(second, 40, h * 0.72 + k * 56, 48, 5, r);
      } else {
        pictogram(ink, pick(PICTOGRAMS), 22, 26, 84, 9);
        for (let k = 0; k < 4; k++) glyph(ink, 26, 136 + k * 92, 76, 8, r);
        word(second, name(), w / 2, h - 44, 104, 26, 4);
      }
      if (i % 3 === 0) {
        second.lineWidth = 4;
        second.strokeRect(9, 9, w - 18, h - 18);
      }
    });
  }

  for (let i = 0; i < COUNTS.tube; i++) {
    inside('tube', i, (w, h) => {
      const style = i % 4;
      if (style === 0) {
        pictogram(ink, PICTOGRAMS[i % PICTOGRAMS.length]!, 38, 48, 180, 7);
        word(second, name(), w / 2, 300, 200, 70, 6);
        word(ink, number(3), w / 2, 410, 150, 80, 6);
      } else if (style === 1) {
        for (let k = 0; k < 3; k++) glyph(ink, 62, 40 + k * 148, 130, 7, r);
      } else if (style === 2) {
        ink.lineWidth = 6;
        for (const k of [0, 1, 2]) {
          ink.beginPath();
          ink.roundRect(30 + k * 20, 40 + k * 20, 196 - k * 40, 290 - k * 40, 90 - k * 20);
          ink.stroke();
        }
        word(second, name(), w / 2, 405, 210, 80, 6);
      } else {
        column(ink, name(), w * 0.32, 34, 72, h - 68, 7);
        column(second, name(), w * 0.74, 90, 44, h - 180, 5);
      }
    });
  }

  for (let i = 0; i < COUNTS.box; i++) {
    inside('box', i, (w, h) => {
      const style = i % 3;
      if (style === 0) {
        word(ink, name(), w / 2, h / 2 - 8, w * 0.78, 84, 15);
        second.fillRect(w * 0.1, h - 30, w * 0.8, 8);
      } else if (style === 1) {
        for (let k = 0; k < 4; k++) glyph(ink, 24 + k * 88, 36, 80, 10, r);
        word(second, number(3), w - 78, h / 2, 100, 60, 9);
      } else {
        pictogram(ink, pick(PICTOGRAMS), 22, 28, 112, 10);
        word(ink, name(), w * 0.62, h * 0.4, w * 0.58, 58, 11);
        for (let k = 0; k < 8; k++) glyph(second, 168 + k * 38, h - 54, 30, 3, r);
      }
    });
  }

  for (let i = 0; i < COUNTS.stack; i++) {
    inside('stack', i, (w, h) => {
      word(ink, name(), w * 0.34, h / 2, w * 0.5, 66, 11);
      for (let k = 0; k < 3; k++) glyph(second, w * 0.63 + k * 58, 38, 52, 6, r);
    });
  }

  BOARDS.forEach((b, i) =>
    inside('board', i, () => {
      const arrow = (c: Pen, x0: number, y0: number, x1: number, y1: number, weight: number): void => {
        const a = Math.atan2(y1 - y0, x1 - x0);
        const head = weight * 2.1;
        c.lineWidth = weight;
        c.lineCap = 'butt';
        c.lineJoin = 'miter';
        c.beginPath();
        c.moveTo(x0, y0);
        c.lineTo(x1 - Math.cos(a) * head * 0.6, y1 - Math.sin(a) * head * 0.6);
        c.stroke();
        c.beginPath();
        c.moveTo(x1, y1);
        c.lineTo(x1 - Math.cos(a - 0.62) * head * 1.3, y1 - Math.sin(a - 0.62) * head * 1.3);
        c.lineTo(x1 - Math.cos(a + 0.62) * head * 1.3, y1 - Math.sin(a + 0.62) * head * 1.3);
        c.closePath();
        c.fill();
      };
      switch (b) {
        case 'chevron':
          ink.beginPath();
          for (const [x, y] of [[34, 14], [128, 14], [222, 128], [128, 242], [34, 242], [128, 128]] as const) ink.lineTo(x, y);
          ink.closePath();
          ink.fill();
          break;
        case 'n150':
        case 'n100':
        case 'n50':
          ink.fillRect(3, 3, 250, 250);
          ink.fillStyle = ink.strokeStyle = '#000';
          word(ink, b.slice(1), 128, 128, 190, 150, 24);
          ink.fillStyle = ink.strokeStyle = '#fff';
          break;
        case 'ahead':
          arrow(ink, 128, 236, 128, 22, 30);
          break;
        case 'split':
          arrow(ink, 104, 240, 104, 24, 24);
          arrow(ink, 104, 180, 216, 66, 24);
          break;
        case 'limit':
          second.lineWidth = 20;
          second.beginPath();
          second.arc(128, 128, 104, 0, Math.PI * 2);
          second.stroke();
          word(ink, '60', 128, 128, 120, 90, 16);
          break;
        case 'reflector':
          for (let row = 0; row < 13; row++) {
            for (let k = 0; k < 11; k++) {
              ink.beginPath();
              ink.arc(16 + k * 23 + (row % 2 ? 11 : 0), 14 + row * 19, 10.5, 0, Math.PI * 2);
              ink.fill();
            }
          }
          break;
      }
    }),
  );

  // Pack the three masks. The blur is wide: it is the light on the board, not a soft edge.
  const soft = layer();
  soft.filter = 'blur(13px)';
  soft.globalCompositeOperation = 'lighter';
  soft.drawImage(ink.canvas, 0, 0);
  soft.drawImage(second.canvas, 0, 0);
  const read = (c: Pen): Uint8ClampedArray => c.getImageData(0, 0, ATLAS_SIZE, ATLAS_SIZE).data;
  const [a, g, b] = [read(ink), read(soft), read(second)];
  const data = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  for (let y = 0; y < ATLAS_SIZE; y++) {
    // Data textures start at the bottom row.
    let to = (ATLAS_SIZE - 1 - y) * ATLAS_SIZE * 4;
    for (let from = y * ATLAS_SIZE * 4, end = from + ATLAS_SIZE * 4; from < end; from += 4, to += 4) {
      data[to] = a[from]!;
      data[to + 1] = Math.min(255, g[from]! * 1.6);
      data[to + 2] = b[from]!;
      data[to + 3] = 255;
    }
  }
  const t = new DataTexture(data, ATLAS_SIZE, ATLAS_SIZE, RGBAFormat, UnsignedByteType);
  t.name = 'city sign atlas';
  t.colorSpace = NoColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
