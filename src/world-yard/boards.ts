/** What is printed on the boards and the cones, on one sheet. Colour in RGB, share of reflecting sheet in alpha. */
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace, type Texture } from 'three/webgpu';
import type { YardProp } from '../track-yard';

const SIZE = 1024;
/** x, y, width, height in pixels, from the top left. */
type Cell = readonly [number, number, number, number];
const BOARDS: readonly Cell[] = [[0, 0, 512, 256], [512, 0, 512, 256], [0, 256, 512, 256], [512, 256, 512, 256], [0, 512, 512, 256]];
const MARKS: Readonly<Record<string, Cell>> = { '100': [512, 512, 256, 256], '50': [768, 512, 256, 256], Turn: [0, 768, 256, 256] };
const CONE: Cell = [256, 768, 64, 256];
/** Bare metal: backs and posts. */
const PLAIN: Cell = [352, 800, 32, 32];

const FONT = '700 {} "Arial Narrow", Arial, Helvetica, sans-serif';
const WHITE = '#dfe0dc';
const BLACK = '#15161a';
const YELLOW = '#d8a21c';

/** Offset and size in uv, as the shader wants them: v runs up. */
export type UvCell = [number, number, number, number];
const uvOf = ([x, y, w, h]: Cell): UvCell => [x / SIZE, 1 - (y + h) / SIZE, w / SIZE, h / SIZE];

export const CONE_CELL = uvOf(CONE);
export const PLAIN_CELL = uvOf(PLAIN);
export function cellOf({ print }: YardProp): UvCell {
  return uvOf(print?.number ? BOARDS[print.number - 1]! : (MARKS[print?.title ?? ''] ?? PLAIN));
}

/** Text drawn as large as fits in `width`. */
function fit(g: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, width: number): void {
  let px = size;
  do g.font = FONT.replace('{}', `${px}px`);
  while (g.measureText(text).width > width && (px -= 2) > 10);
  g.fillText(text, x, y);
}

/** A few seasons outside: scratches, runs of dirt from the screws, a dull patch. */
function weather(g: CanvasRenderingContext2D, [x, y, w, h]: Cell, seed: number): void {
  const rnd = (i: number): number => {
    const s = Math.sin(seed * 91.7 + i * 12.9898) * 43758.5453;
    return s - Math.floor(s);
  };
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  for (let i = 0; i < 26; i++) {
    const px = x + rnd(i) * w;
    const py = y + rnd(i + 50) * h * 0.6;
    const long = 20 + rnd(i + 100) * h * 0.7;
    const run = g.createLinearGradient(0, py, 0, py + long);
    run.addColorStop(0, `rgba(38,32,22,${0.1 + rnd(i + 150) * 0.2})`);
    run.addColorStop(1, 'rgba(38,32,22,0)');
    g.fillStyle = run;
    g.fillRect(px, py, 2 + rnd(i + 200) * 7, long);
  }
  g.strokeStyle = 'rgba(60,60,58,0.45)';
  for (let i = 0; i < 9; i++) {
    g.lineWidth = 0.6 + rnd(i + 300);
    g.beginPath();
    g.moveTo(x + rnd(i + 310) * w, y + rnd(i + 320) * h);
    g.lineTo(x + rnd(i + 330) * w, y + rnd(i + 340) * h);
    g.stroke();
  }
  g.restore();
}

export function createPrints(props: readonly YardProp[]): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#6b6d6e';
  g.fillRect(0, 0, SIZE, SIZE);
  g.textBaseline = 'middle';
  g.textAlign = 'center';

  // Stations: black on white like the rest, for a camera that drowns every other colour; the number reversed out.
  for (const { print } of props) {
    if (!print?.number) continue;
    const cell = BOARDS[print.number - 1]!;
    const [x, y, w, h] = cell;
    g.fillStyle = WHITE;
    g.fillRect(x, y, w, h);
    g.strokeStyle = BLACK;
    g.lineWidth = 8;
    g.strokeRect(x + 9, y + 9, w - 18, h - 18);
    g.fillStyle = BLACK;
    g.fillRect(x + 9, y + 9, 140, h - 18);
    fit(g, print.title.toUpperCase(), x + 326, y + 98, 128, 326);
    fit(g, (print.note ?? '').toUpperCase(), x + 326, y + 194, 70, 322);
    g.fillStyle = WHITE;
    fit(g, String(print.number), x + 80, y + h / 2 + 10, 215, 124);
    weather(g, cell, print.number);
  }
  // Distance boards as on a circuit, and the place to turn in.
  for (const [text, cell] of Object.entries(MARKS)) {
    const [x, y, w, h] = cell;
    const turn = text === 'Turn';
    g.fillStyle = turn ? YELLOW : WHITE;
    g.fillRect(x, y, w, h);
    g.strokeStyle = BLACK;
    g.lineWidth = 9;
    g.strokeRect(x + 10, y + 10, w - 20, h - 20);
    g.fillStyle = BLACK;
    fit(g, text.toUpperCase(), x + w / 2, y + h / 2 + 8, turn ? 120 : 168, w - 52);
    weather(g, cell, text.length + x);
  }
  // A cone, foot at the bottom of the cell: two white collars.
  {
    const [x, y, w, h] = CONE;
    g.fillStyle = '#e0440c';
    g.fillRect(x, y, w, h);
    g.fillStyle = '#e4e4e0';
    g.fillRect(x, y + h * 0.14, w, h * 0.2);
    g.fillRect(x, y + h * 0.44, w, h * 0.2);
    const foot = g.createLinearGradient(0, y + h * 0.6, 0, y + h);
    foot.addColorStop(0, 'rgba(20,16,12,0)');
    foot.addColorStop(1, 'rgba(20,16,12,0.75)');
    g.fillStyle = foot;
    g.fillRect(x, y + h * 0.6, w, h * 0.4);
  }

  const t = new CanvasTexture(canvas);
  t.name = 'yard prints';
  t.colorSpace = SRGBColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  return t;
}
