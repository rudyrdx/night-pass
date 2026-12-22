/**
 * Everything written or drawn on a sign: a single-stroke alphabet (the way a
 * glass tube is bent), invented glyphs, coined names and line pictograms.
 *
 * Nothing here is a real word, brand, logo or script. To change what the signs
 * say, change NAMES.
 */

/** Strokes on a grid 4 wide and 6 high, y down. `|` lifts the pen. */
const STROKES: Record<string, string> = {
  A: '0,6 0,2 2,0 4,2 4,6|0,4 4,4',
  B: '0,3 3,3 4,2 4,1 3,0 0,0 0,6 3,6 4,5 4,4 3,3',
  C: '4,1 3,0 1,0 0,1 0,5 1,6 3,6 4,5',
  D: '0,0 0,6 2.5,6 4,4.5 4,1.5 2.5,0 0,0',
  E: '4,0 0,0 0,6 4,6|0,3 3,3',
  F: '4,0 0,0 0,6|0,3 3,3',
  G: '4,1 3,0 1,0 0,1 0,5 1,6 3,6 4,5 4,3 2.4,3',
  H: '0,0 0,6|4,0 4,6|0,3 4,3',
  I: '2,0 2,6',
  J: '4,0 4,5 3,6 1,6 0,5',
  K: '0,0 0,6|4,0 0,3.4|1.3,2.5 4,6',
  L: '0,0 0,6 4,6',
  M: '0,6 0,0 2,3 4,0 4,6',
  N: '0,6 0,0 4,6 4,0',
  O: '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0',
  P: '0,6 0,0 3,0 4,1 4,2.4 3,3.4 0,3.4',
  Q: '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0|2.4,4.4 4.2,6.4',
  R: '0,6 0,0 3,0 4,1 4,2.4 3,3.4 0,3.4|2,3.4 4,6',
  S: '4,1 3,0 1,0 0,1 0,2 1,3 3,3 4,4 4,5 3,6 1,6 0,5',
  T: '0,0 4,0|2,0 2,6',
  U: '0,0 0,5 1,6 3,6 4,5 4,0',
  V: '0,0 2,6 4,0',
  W: '0,0 1,6 2,2.5 3,6 4,0',
  X: '0,0 4,6|4,0 0,6',
  Y: '0,0 2,3 4,0|2,3 2,6',
  Z: '0,0 4,0 0,6 4,6',
  '0': '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0',
  '1': '0.8,1.2 2,0 2,6',
  '2': '0,1 1,0 3,0 4,1 4,2 0,6 4,6',
  '3': '0,0 4,0 2,2.4 4,3.8 4,5 3,6 1,6 0,5',
  '4': '3,6 3,0 0,4 4,4',
  '5': '4,0 0,0 0,2.6 3,2.6 4,3.6 4,5 3,6 0,6',
  '6': '3.4,0 1,1.6 0,3.4 0,5 1,6 3,6 4,5 4,4 3,3 0.4,3',
  '7': '0,0 4,0 1.4,6',
  '8': '1,3 0,2 0,1 1,0 3,0 4,1 4,2 3,3 1,3 0,4 0,5 1,6 3,6 4,5 4,4 3,3',
  '9': '4,2.6 1,3 0,2 0,1 1,0 3,0 4,1 4,2.6 3,4.4 0.8,6',
  '-': '0.6,3 3.4,3',
};

/** Coined for this game. Not checked against any register. */
export const NAMES = [
  'QUORVA', 'VOSKREL', 'MIRUTH', 'DRELLUN', 'HAVOQ', 'SKOVANE', 'UMBRIK', 'TREVOSH', 'NAXIRE', 'OULDEM',
  'GRISOL', 'WENTHAK', 'YORVEL', 'BELQUA', 'CINDROV', 'RIMOSK', 'JUVANTH', 'KELDRU', 'PHOSMA', 'ZEVITH',
] as const;

export type Pen = CanvasRenderingContext2D;

function trace(c: Pen, strokes: string, x: number, y: number, sx: number, sy: number): void {
  c.beginPath();
  for (const line of strokes.split('|')) {
    line.split(' ').forEach((pt, i) => {
      const [px, py] = pt.split(',').map(Number) as [number, number];
      if (i === 0) c.moveTo(x + px * sx, y + py * sy);
      else c.lineTo(x + px * sx, y + py * sy);
    });
  }
  c.stroke();
}

/** One line of text centred in a box. `weight` is the stroke width in pixels. */
export function word(c: Pen, text: string, cx: number, cy: number, width: number, height: number, weight: number): void {
  c.lineWidth = weight;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const pitch = Math.min(width / (text.length * 5.3 - 1.3), height / 6);
  const total = (text.length * 5.3 - 1.3) * pitch;
  const sy = Math.min(height / 6, pitch * 1.5);
  [...text].forEach((ch, i) => {
    const s = STROKES[ch];
    if (s) trace(c, s, cx - total / 2 + i * 5.3 * pitch, cy - 3 * sy, pitch, sy);
  });
}

/** Text set one letter under the other. */
export function column(c: Pen, text: string, cx: number, top: number, width: number, height: number, weight: number): void {
  c.lineWidth = weight;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const step = height / text.length;
  const sy = Math.min((step * 0.74) / 6, width / 4);
  const sx = Math.min(width / 4, sy * 1.15);
  [...text].forEach((ch, i) => {
    const s = STROKES[ch];
    if (s) trace(c, s, cx - 2 * sx, top + i * step + (step - 6 * sy) / 2, sx, sy);
  });
}

/**
 * A dense square mark built from bars on a small grid. Belongs to no writing
 * system; it only gives a sign the weight of close-set print.
 */
export function glyph(c: Pen, x: number, y: number, size: number, weight: number, r: () => number): void {
  c.lineWidth = weight;
  c.lineCap = 'butt';
  c.lineJoin = 'miter';
  const n = 4;
  const u = size / n;
  const line = (x0: number, y0: number, x1: number, y1: number): void => {
    c.beginPath();
    c.moveTo(x + x0 * u, y + y0 * u);
    c.lineTo(x + x1 * u, y + y1 * u);
    c.stroke();
  };
  const spine = Math.floor(r() * 3);
  if (spine === 0) line(0.3, 0, 0.3, n);
  if (spine === 1) line(n - 0.3, 0, n - 0.3, n);
  const from = spine === 0 ? 0.3 : 0;
  const to = spine === 1 ? n - 0.3 : n;
  for (let row = 0; row <= n; row++) {
    if (r() < 0.62) line(r() < 0.75 ? from : n / 2, row === 0 ? 0.2 : row === n ? n - 0.2 : row, r() < 0.75 ? to : n / 2, row === 0 ? 0.2 : row === n ? n - 0.2 : row);
  }
  for (let k = 0; k < 2; k++) {
    const at = 1 + Math.floor(r() * 3);
    const a = Math.floor(r() * 3);
    line(at, a, at, Math.min(n, a + 1 + Math.floor(r() * 3)));
  }
  if (r() < 0.35) line(1, 1, 3, 3);
  if (r() < 0.3) c.strokeRect(x + u, y + u * 2, u * 2, u * 1.6);
}

/** Pictograms drawn from lines in a unit square. */
export const PICTOGRAMS = ['bowl', 'key', 'cross', 'bed', 'bolt', 'eye', 'cup', 'wave', 'fish', 'gear'] as const;
export type Pictogram = (typeof PICTOGRAMS)[number];

export function pictogram(c: Pen, what: Pictogram, x: number, y: number, size: number, weight: number): void {
  c.lineWidth = weight;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const X = (v: number): number => x + v * size;
  const Y = (v: number): number => y + v * size;
  const path = (...pts: number[]): void => {
    c.beginPath();
    c.moveTo(X(pts[0]!), Y(pts[1]!));
    for (let i = 2; i < pts.length; i += 2) c.lineTo(X(pts[i]!), Y(pts[i + 1]!));
    c.stroke();
  };
  const arc = (ax: number, ay: number, r: number, a0 = 0, a1 = Math.PI * 2): void => {
    c.beginPath();
    c.arc(X(ax), Y(ay), r * size, a0, a1);
    c.stroke();
  };
  switch (what) {
    case 'bowl':
      arc(0.5, 0.5, 0.4, 0, Math.PI);
      path(0.06, 0.5, 0.94, 0.5);
      path(0.36, 0.95, 0.64, 0.95);
      for (const dx of [0.32, 0.5, 0.68]) path(dx, 0.38, dx + 0.05, 0.28, dx - 0.04, 0.18, dx + 0.02, 0.06);
      break;
    case 'key':
      arc(0.26, 0.5, 0.18);
      path(0.44, 0.5, 0.94, 0.5, 0.94, 0.68);
      path(0.76, 0.5, 0.76, 0.64);
      break;
    case 'cross':
      path(0.36, 0.08, 0.64, 0.08, 0.64, 0.36, 0.92, 0.36, 0.92, 0.64, 0.64, 0.64, 0.64, 0.92, 0.36, 0.92, 0.36, 0.64, 0.08, 0.64, 0.08, 0.36, 0.36, 0.36, 0.36, 0.08);
      break;
    case 'bed':
      path(0.06, 0.25, 0.06, 0.82);
      path(0.06, 0.68, 0.94, 0.68, 0.94, 0.82);
      path(0.94, 0.68, 0.94, 0.52, 0.4, 0.44, 0.4, 0.68);
      arc(0.23, 0.52, 0.09);
      break;
    case 'bolt':
      path(0.6, 0.04, 0.24, 0.56, 0.5, 0.56, 0.38, 0.96, 0.78, 0.4, 0.5, 0.4, 0.6, 0.04);
      break;
    case 'eye':
      path(0.04, 0.5, 0.26, 0.28, 0.5, 0.2, 0.74, 0.28, 0.96, 0.5, 0.74, 0.72, 0.5, 0.8, 0.26, 0.72, 0.04, 0.5);
      arc(0.5, 0.5, 0.15);
      break;
    case 'cup':
      path(0.16, 0.36, 0.24, 0.9, 0.62, 0.9, 0.7, 0.36, 0.16, 0.36);
      arc(0.74, 0.56, 0.14, -Math.PI / 2, Math.PI / 2);
      path(0.36, 0.24, 0.42, 0.06);
      path(0.54, 0.24, 0.6, 0.06);
      break;
    case 'wave':
      for (const dy of [0.3, 0.5, 0.7]) path(0.05, dy, 0.2, dy - 0.1, 0.35, dy, 0.5, dy + 0.1, 0.65, dy, 0.8, dy - 0.1, 0.95, dy);
      break;
    case 'fish':
      path(0.06, 0.5, 0.3, 0.28, 0.56, 0.3, 0.74, 0.5, 0.56, 0.7, 0.3, 0.72, 0.06, 0.5);
      path(0.74, 0.5, 0.95, 0.3, 0.95, 0.7, 0.74, 0.5);
      break;
    case 'gear':
      arc(0.5, 0.5, 0.16);
      arc(0.5, 0.5, 0.32);
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4;
        path(0.5 + Math.cos(a) * 0.34, 0.5 + Math.sin(a) * 0.34, 0.5 + Math.cos(a) * 0.45, 0.5 + Math.sin(a) * 0.45);
      }
      break;
  }
}
