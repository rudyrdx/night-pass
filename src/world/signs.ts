/**
 * All sign faces and reflectors in one texture, drawn in code. Original, plain
 * designs that follow the general European pattern language; no real places.
 */
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three/webgpu';

const WIDTH = 1024;
const HEIGHT = 1280;
const CELL = 256;

export type SignFace =
  | 'chevron-right'
  | 'chevron-left'
  | 'brake-150'
  | 'brake-100'
  | 'brake-50'
  | 'curve-right'
  | 'curve-left'
  | 'hairpin-right'
  | 'hairpin-left'
  | 'tunnel'
  | 'slippery'
  | 'rockfall'
  | 'reflector-white'
  | 'reflector-red'
  | 'reflector-amber'
  | 'hazard'
  | 'exit-right'
  | 'exit-left'
  | 'phone';

const ORDER: SignFace[] = [
  'chevron-right',
  'chevron-left',
  'brake-150',
  'brake-100',
  'brake-50',
  'curve-right',
  'curve-left',
  'hairpin-right',
  'hairpin-left',
  'tunnel',
  'slippery',
  'rockfall',
  'reflector-white',
  'reflector-red',
  'reflector-amber',
  'hazard',
  'exit-right',
  'exit-left',
  'phone',
];

/** u0, v0, du, dv of a face, v up, inset by a few texels against bleeding. */
export function signCell(face: SignFace): [number, number, number, number] {
  const i = ORDER.indexOf(face);
  const x = (i % 4) * CELL + 3;
  const y = Math.floor(i / 4) * CELL + 3;
  const w = CELL - 6;
  return [x / WIDTH, 1 - (y + w) / HEIGHT, w / WIDTH, w / HEIGHT];
}

const WHITE = '#f2f2ec';
const RED = '#c4161c';
const BLACK = '#0b0b0c';

function plate(c: CanvasRenderingContext2D, fill: string, border?: string): void {
  c.fillStyle = border ?? fill;
  c.beginPath();
  c.roundRect(3, 3, 250, 250, 16);
  c.fill();
  if (border) {
    c.fillStyle = fill;
    c.beginPath();
    c.roundRect(12, 12, 232, 232, 10);
    c.fill();
  }
}

function chevron(c: CanvasRenderingContext2D): void {
  plate(c, BLACK);
  c.fillStyle = WHITE;
  c.beginPath();
  c.moveTo(34, 14);
  c.lineTo(128, 14);
  c.lineTo(222, 128);
  c.lineTo(128, 242);
  c.lineTo(34, 242);
  c.lineTo(128, 128);
  c.closePath();
  c.fill();
}

function board(c: CanvasRenderingContext2D, text: string): void {
  plate(c, WHITE, BLACK);
  c.fillStyle = BLACK;
  c.font = `700 ${text.length > 2 ? 128 : 160}px "Arial Narrow", Arial, sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, 128, 138, 212);
}

function triangle(c: CanvasRenderingContext2D, draw: () => void): void {
  const path = (inset: number): void => {
    const top = 14 + inset * 1.9;
    const bottom = 234 - inset;
    const half = 122 - inset * 1.72;
    c.beginPath();
    c.moveTo(128, top);
    c.lineTo(128 + half, bottom);
    c.lineTo(128 - half, bottom);
    c.closePath();
  };
  c.lineJoin = 'round';
  c.fillStyle = RED;
  c.strokeStyle = RED;
  c.lineWidth = 14;
  path(6);
  c.fill();
  c.stroke();
  c.fillStyle = WHITE;
  path(27);
  c.fill();
  c.fillStyle = BLACK;
  c.strokeStyle = BLACK;
  c.lineWidth = 15;
  c.lineCap = 'butt';
  draw();
}

function arrowHead(c: CanvasRenderingContext2D, x: number, y: number, angle: number): void {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.beginPath();
  c.moveTo(0, -26);
  c.lineTo(19, 6);
  c.lineTo(-19, 6);
  c.closePath();
  c.fill();
  c.restore();
}

/** Corner-cube plastic: a fine honeycomb with a moulded rim. */
function reflector(c: CanvasRenderingContext2D, fill: string, dark: string): void {
  c.fillStyle = dark;
  c.beginPath();
  c.roundRect(3, 3, 250, 250, 26);
  c.fill();
  c.fillStyle = fill;
  const r = 13;
  for (let j = -1; j < 14; j++) {
    for (let i = -1; i < 12; i++) {
      const x = i * r * 1.8 + (j % 2 ? r * 0.9 : 0) + 10;
      const y = j * r * 1.56 + 10;
      if (x < 14 || x > 242 || y < 14 || y > 242) continue;
      c.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3 + Math.PI / 6;
        c.lineTo(x + Math.cos(a) * r * 0.96, y + Math.sin(a) * r * 0.96);
      }
      c.fill();
    }
  }
}

const DRAW: Record<SignFace, (c: CanvasRenderingContext2D) => void> = {
  'chevron-right': chevron,
  'chevron-left': (c) => {
    c.translate(256, 0);
    c.scale(-1, 1);
    chevron(c);
  },
  'brake-150': (c) => board(c, '150'),
  'brake-100': (c) => board(c, '100'),
  'brake-50': (c) => board(c, '50'),
  'curve-right': (c) =>
    triangle(c, () => {
      c.beginPath();
      c.moveTo(108, 206);
      c.bezierCurveTo(108, 160, 114, 146, 142, 130);
      c.stroke();
      arrowHead(c, 146, 126, 1.0);
    }),
  'curve-left': (c) => {
    c.translate(256, 0);
    c.scale(-1, 1);
    DRAW['curve-right'](c);
  },
  'hairpin-right': (c) =>
    triangle(c, () => {
      c.beginPath();
      c.moveTo(100, 206);
      c.lineTo(100, 150);
      c.arc(125, 150, 25, Math.PI, 0);
      c.lineTo(150, 166);
      c.stroke();
      arrowHead(c, 150, 172, Math.PI);
    }),
  'hairpin-left': (c) => {
    c.translate(256, 0);
    c.scale(-1, 1);
    DRAW['hairpin-right'](c);
  },
  tunnel: (c) => {
    plate(c, '#0c3f86', WHITE);
    c.fillStyle = WHITE;
    c.beginPath();
    c.moveTo(46, 212);
    c.lineTo(46, 126);
    c.arc(128, 126, 82, Math.PI, 0);
    c.lineTo(210, 212);
    c.closePath();
    c.fill();
    c.fillStyle = BLACK;
    c.beginPath();
    c.moveTo(74, 212);
    c.lineTo(74, 132);
    c.arc(128, 132, 54, Math.PI, 0);
    c.lineTo(182, 212);
    c.closePath();
    c.fill();
    c.fillStyle = WHITE;
    c.beginPath();
    c.moveTo(100, 212);
    c.lineTo(122, 140);
    c.lineTo(134, 140);
    c.lineTo(156, 212);
    c.closePath();
    c.fill();
  },
  slippery: (c) =>
    triangle(c, () => {
      c.fillRect(104, 112, 48, 26);
      c.fillRect(98, 132, 60, 22);
      c.lineWidth = 9;
      for (const x of [106, 146]) {
        c.beginPath();
        c.moveTo(x, 158);
        c.bezierCurveTo(x - 26, 176, x + 24, 188, x - 4, 210);
        c.stroke();
      }
    }),
  rockfall: (c) =>
    triangle(c, () => {
      c.beginPath();
      c.moveTo(64, 208);
      c.lineTo(108, 108);
      c.lineTo(116, 140);
      c.lineTo(128, 160);
      c.lineTo(134, 208);
      c.closePath();
      c.fill();
      for (const [x, y, r] of [
        [142, 150, 8],
        [156, 176, 10],
        [174, 200, 8],
        [148, 202, 6],
      ] as const) {
        c.beginPath();
        c.arc(x, y, r, 0, Math.PI * 2);
        c.fill();
      }
    }),
  'reflector-white': (c) => reflector(c, '#ffffff', '#b9b9b4'),
  'reflector-red': (c) => reflector(c, '#ff1a10', '#5a0805'),
  'reflector-amber': (c) => reflector(c, '#ff8a08', '#6a3402'),
  hazard: (c) => {
    c.save();
    c.beginPath();
    c.roundRect(3, 3, 250, 250, 8);
    c.clip();
    c.fillStyle = WHITE;
    c.fillRect(0, 0, 256, 256);
    c.fillStyle = RED;
    for (let i = -4; i < 6; i += 2) {
      c.beginPath();
      c.moveTo(i * 52, 256);
      c.lineTo(i * 52 + 256, 0);
      c.lineTo(i * 52 + 308, 0);
      c.lineTo(i * 52 + 52, 256);
      c.closePath();
      c.fill();
    }
    c.restore();
  },
  'exit-right': exitSign,
  'exit-left': (c) => {
    c.translate(256, 0);
    c.scale(-1, 1);
    exitSign(c);
  },
  phone: (c) => {
    c.fillStyle = '#f06a00';
    c.fillRect(0, 0, 256, 256);
    c.strokeStyle = WHITE;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    // Handset: a bent bar with two pads, lying on a slant.
    c.translate(128, 122);
    c.rotate(-0.62);
    c.lineWidth = 26;
    c.beginPath();
    c.moveTo(-62, 0);
    c.quadraticCurveTo(0, -44, 62, 0);
    c.stroke();
    c.lineWidth = 40;
    for (const x of [-62, 62]) {
      c.beginPath();
      c.moveTo(x - 7, 8);
      c.lineTo(x + 7, 22);
      c.stroke();
    }
  },
};

/** Lit emergency-exit panel, twice as wide as high (squeezed into its cell): runner, doorway, arrow. */
function exitSign(c: CanvasRenderingContext2D): void {
  c.scale(0.5, 1);
  c.fillStyle = '#00a24a';
  c.fillRect(0, 0, 512, 256);
  c.fillStyle = c.strokeStyle = WHITE;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const bar = (width: number, ...pts: number[]): void => {
    c.lineWidth = width;
    c.beginPath();
    c.moveTo(pts[0]!, pts[1]!);
    for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i]!, pts[i + 1]!);
    c.stroke();
  };
  c.beginPath();
  c.arc(178, 52, 22, 0, Math.PI * 2);
  c.fill();
  bar(34, 160, 92, 142, 140); // body, leaning into the run
  bar(18, 166, 88, 206, 112, 232, 94);
  bar(18, 154, 90, 112, 100, 94, 134);
  bar(22, 146, 146, 188, 168, 176, 218);
  bar(22, 140, 146, 116, 188, 66, 194);
  // Doorway: a frame the runner is heading for.
  c.lineWidth = 14;
  c.strokeRect(266, 32, 84, 188);
  bar(22, 388, 128, 468, 128);
  bar(22, 434, 92, 472, 128, 434, 164);
}

export function createSignAtlas(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const c = canvas.getContext('2d')!;
  ORDER.forEach((face, i) => {
    c.save();
    c.translate((i % 4) * CELL, Math.floor(i / 4) * CELL);
    DRAW[face](c);
    c.restore();
  });
  const t = new CanvasTexture(canvas);
  t.name = 'sign atlas';
  t.colorSpace = SRGBColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  return t;
}
