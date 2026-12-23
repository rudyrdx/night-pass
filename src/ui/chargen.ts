/**
 * The camera's character generator: draws text the way a small camera burns it
 * into its own footage. Letters are single strokes on a coarse grid, drawn at
 * low resolution with a dark surround and then scaled up by CSS, which is what
 * makes them slightly soft. No font file is involved. Like the real thing it
 * has capitals, figures and a few marks, and nothing else.
 */

/**
 * Each glyph is a list of strokes; each stroke is a run of points; each point
 * is two digits, x then y. Characters fill x 0..6, y 0..9.
 */
const GLYPHS: Record<string, string> = {
  '0': '20 40 62 67 49 29 07 02 20',
  '1': '12 30 39|19 59',
  '2': '02 20 40 62 63 09 69',
  '3': '02 20 40 62 63 44 24|44 66 67 49 29 07',
  '4': '59 50 06 66',
  '5': '60 00 04 44 66 67 49 29 07',
  '6': '61 40 20 02 07 29 49 67 66 44 24 06',
  '7': '00 60 61 29',
  '8': '20 40 62 63 44 24 03 02 20|24 06 07 29 49 67 66 44',
  '9': '08 29 49 67 62 40 20 02 03 25 45 63',
  A: '09 02 20 40 62 69|05 65',
  B: '04 00 40 62 63 44 04 09 49 67 66 44',
  C: '62 40 20 02 07 29 49 67',
  D: '00 40 62 67 49 09 00',
  E: '60 00 09 69|04 54',
  F: '60 00 09|04 54',
  G: '62 40 20 02 07 29 49 67 65 45',
  H: '00 09|60 69|04 64',
  I: '10 50|30 39|19 59',
  J: '60 67 49 29 07',
  K: '00 09|60 05|23 69',
  L: '00 09 69',
  M: '09 00 34 60 69',
  N: '09 00 69 60',
  O: '20 40 62 67 49 29 07 02 20',
  P: '09 00 40 62 63 45 05',
  Q: '20 40 62 67 49 29 07 02 20|36 69',
  R: '09 00 40 62 63 45 05|35 69',
  S: '62 40 20 02 03 24 44 66 67 49 29 07',
  T: '00 60|30 39',
  U: '00 07 29 49 67 60',
  V: '00 39 60',
  W: '00 19 34 59 60',
  X: '00 69|60 09',
  Y: '00 34 60|34 39',
  Z: '00 60 09 69',
  '-': '15 55',
  '+': '15 55|33 37',
  '/': '60 09',
  ':': '33 33|37 37',
  '.': '39 39',
  ',': '38 38|39 2b',
  "'": '30 32',
  '(': '40 22 27 49',
  ')': '20 42 47 29',
  '%': '60 09|11 11|58 58',
  '&': '69 13 12 20 30 42 43 06 07 29 39 66',
  '!': '30 36|39 39',
  '?': '02 20 40 62 63 35 36|39 39',
  '>': '12 45 18',
  '*': '22 46|42 26|14 54',
  '\u00b0': '20 40 42 22 20',
};
/** Marks that are filled or hollow boxes rather than strokes. */
export const FULL = '\u25a0';
export const EMPTY = '\u25a1';

/** One ink, bright or dim, like any character generator. Signs carry the meaning, not colours. */
const TINTS = {
  white: '#ebebeb',
  dim: '#a9a9a4',
  /** Only for the key to press. */
  amber: '#f0b660',
} as const;
type Tint = keyof typeof TINTS;
/** A piece of text, white unless it says otherwise. */
export type Run = string | readonly [text: string, tint: Tint];

/** Grid units from one character to the next, and around the characters. */
const ADVANCE = 9;
const PAD_X = 3;
const PAD_TOP = 3;
const CELL_H = 17;
/** Thickness of a stroke in grid units, and of the dark line around it in raster pixels. */
const WEIGHT = 1.35;
const SURROUND = 1.2;

type Stroke = [number, number][];
const parsed = new Map<string, Stroke[]>();
for (const [ch, src] of Object.entries(GLYPHS)) {
  parsed.set(
    ch,
    src.split('|').map((run) =>
      run.split(' ').map((p): [number, number] => [parseInt(p[0]!, 16), parseInt(p[1]!, 16)]),
    ),
  );
}

/** What the generator can print of `text`: capitals, accents dropped, unknown characters left blank. */
export function printable(text: string): string {
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
  return [...plain].map((ch) => (parsed.has(ch) || ch === FULL || ch === EMPTY ? ch : ' ')).join('');
}

/** One stroke. Blunt corners are rounded, so bowls read as bowls and an L stays an L. */
function trace(ctx: CanvasRenderingContext2D, run: Stroke, ox: number, oy: number, k: number): void {
  const last = run.length - 1;
  ctx.beginPath();
  ctx.moveTo(ox + run[0]![0] * k, oy + run[0]![1] * k);
  for (let i = 1; i < last; i++) {
    const [ax, ay] = run[i - 1]!;
    const [bx, by] = run[i]!;
    const [cx, cy] = run[i + 1]!;
    const x = ox + bx * k;
    const y = oy + by * k;
    if ((bx - ax) * (cx - bx) + (by - ay) * (cy - by) <= 0) {
      ctx.lineTo(x, y);
      continue;
    }
    // Never cut more than half of a stroke, or two corners would overlap.
    const inLength = Math.hypot(bx - ax, by - ay);
    const outLength = Math.hypot(cx - bx, cy - by);
    const cut = Math.min(1.2, inLength / 2, outLength / 2) * k;
    ctx.lineTo(x - ((bx - ax) / inLength) * cut, y - ((by - ay) / inLength) * cut);
    ctx.quadraticCurveTo(x, y, x + ((cx - bx) / outLength) * cut, y + ((cy - by) / outLength) * cut);
  }
  const [x, y] = run[last]!;
  // A stroke of no length is a dot; nudge it so the round cap is drawn.
  const dot = last === 1 && run[0]![0] === x && run[0]![1] === y;
  ctx.lineTo(ox + x * k + (dot ? 0.01 : 0), oy + y * k);
  ctx.stroke();
}

/**
 * One line of burned-in text. `set` redraws only when the text changes. The
 * element's CSS height decides its size on screen; its width follows.
 */
export class CharLine {
  readonly element: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private key = '\0';

  /** `unit` is raster pixels per grid unit: the camera's own resolution. */
  constructor(private readonly unit = 1.5) {
    this.element = document.createElement('canvas');
    this.element.className = 'np-chars';
    this.element.setAttribute('role', 'img');
    this.ctx = this.element.getContext('2d')!;
  }

  set(...runs: Run[]): void {
    let key = '';
    for (const r of runs) key += typeof r === 'string' ? r : `\0${r[1]}\0${r[0]}\0`;
    if (key === this.key) return;
    this.key = key;

    const parts = runs.map((r): [string, Tint] =>
      typeof r === 'string' ? [printable(r), 'white'] : [printable(r[0]), r[1]],
    );
    const text = parts.map(([t]) => t).join('');
    this.element.dataset['text'] = text;
    this.element.setAttribute('aria-label', text.trim());

    const { ctx, unit: k } = this;
    const width = Math.ceil((text.length * ADVANCE + PAD_X * 2) * k);
    if (this.element.width !== width || this.element.height !== CELL_H * k) {
      this.element.width = width;
      this.element.height = CELL_H * k;
    } else ctx.clearRect(0, 0, width, this.element.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // The dark surround first, all of it, so no letter darkens its neighbour.
    const surround = SURROUND / k;
    ctx.lineWidth = (WEIGHT + 2 * surround) * k;
    ctx.strokeStyle = ctx.fillStyle = 'rgba(0,0,0,0.9)';
    this.draw(text, 0, surround);
    ctx.lineWidth = WEIGHT * k;
    let at = 0;
    for (const [t, tint] of parts) {
      ctx.strokeStyle = ctx.fillStyle = TINTS[tint];
      this.draw(t, at, 0);
      at += t.length;
    }
  }

  private draw(text: string, start: number, grow: number): void {
    const { ctx, unit: k } = this;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      const ox = (PAD_X + (start + i) * ADVANCE) * k;
      const oy = PAD_TOP * k;
      if (ch === FULL) {
        ctx.fillRect(ox - grow * k, oy + (2 - grow) * k, (6 + 2 * grow) * k, (6 + 2 * grow) * k);
      } else if (ch === EMPTY) {
        ctx.strokeRect(ox + 0.7 * k, oy + 2.7 * k, 4.6 * k, 4.6 * k);
      } else {
        for (const run of parsed.get(ch) ?? []) trace(ctx, run, ox, oy, k);
      }
    }
  }
}
