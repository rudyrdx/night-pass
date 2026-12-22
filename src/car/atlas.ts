/**
 * Everything that is printed and lit from behind, drawn once into a canvas:
 * the dial faces, the switch row, the radio, the heater panel, the warning
 * lamps. The texture holds the colour of the emitted light.
 *
 * The layout is our own: rev counter on the left, speedometer on the right,
 * fuel and temperature as two small fans between them.
 */
import { CanvasTexture, SRGBColorSpace, LinearMipmapLinearFilter, LinearFilter } from 'three/webgpu';
import type { VehicleInfo } from '../core/types';
import { CLUSTER, STACK, STACK_ROWS } from './layout';

export interface Rect { x: number; y: number; w: number; h: number }

const W = 2048, H = 1024;
/** Pixels per metre of dial plate and of console. */
const DIAL_PX = 1376 / (2 * CLUSTER.halfWidth);
const STACK_PX = 640 / (2 * STACK.halfWidth);

export const clusterRect: Rect = { x: 4, y: 4, w: 1376, h: 2 * CLUSTER.halfHeight * DIAL_PX };
export const consoleRect: Rect = { x: 1392, y: 4, w: 640, h: 2 * STACK.halfHeight * STACK_PX };

export const ATLAS = {
  width: W,
  height: H,
  needleUV: [40 / W, 1 - 984 / H] as const,
  blackUV: [120 / W, 1 - 984 / H] as const,
  /** Width of one cell of the tape-number strip, in uv. */
  tapeStep: 108 / W,
};

/** Sweep of the two big dials: from -SWEEP to +SWEEP, clockwise from straight up, radians. */
const SWEEP = (128 * Math.PI) / 180;
/** Half opening of the two small fans. */
const FAN = (46 * Math.PI) / 180;

export const DIAL = {
  rev: { at: [-0.098, 0.008] as const, r: 0.0565, sweep: SWEEP },
  speed: { at: [0.098, 0.008] as const, r: 0.0565, sweep: SWEEP, max: 220 },
  fuel: { at: [0, 0.02] as const, r: 0.028, sweep: FAN },
  temp: { at: [0, -0.034] as const, r: 0.028, sweep: FAN },
};

/** Full scale of the rev counter: the first whole thousand well past the limiter. */
export const revMax = (info: VehicleInfo): number => Math.max(6000, Math.ceil((info.limiterRpm + 700) / 1000) * 1000);

// Warning lamps, in the order of their gain slots.
export const LAMPS = ['battery', 'oil', 'brake', 'abs', 'traction', 'lights', 'mainBeam', 'left', 'right'] as const;
export type LampName = (typeof LAMPS)[number];

const LAMP_PX = 96;
const lampAt: Record<LampName, [number, number, number]> = {
  battery: [-0.0465, -0.066, 0.0062],
  oil: [-0.031, -0.066, 0.0062],
  brake: [-0.0155, -0.066, 0.0062],
  abs: [0, -0.066, 0.0062],
  traction: [0.0155, -0.066, 0.0062],
  lights: [0.031, -0.066, 0.0062],
  mainBeam: [0.0465, -0.066, 0.0062],
  left: [-0.024, 0.0665, 0.0055],
  right: [0.024, 0.0665, 0.0055],
};
export const dialLampRects = LAMPS.map((name, i) => ({
  name,
  at: [lampAt[name][0], lampAt[name][1]] as const,
  half: lampAt[name][2],
  rect: { x: 168 + i * (LAMP_PX + 6), y: 920, w: LAMP_PX, h: LAMP_PX } as Rect,
}));

/** Groups of lit things; each has a brightness of its own (index into the gains array). */
export const GLOW = {
  dials: 0, needle: 1, console: 2, display: 3, tape: 4,
  /** Warning lamps follow, in the order of LAMPS. */
  firstLamp: 5,
} as const;

/** The deck shows a tape number from 1 to this. */
export const TAPE_CELLS = 12;
const TAPE_W = 104, TAPE_H = 92;
/** The number's place in the window: centre on the console face and half size, metres. */
export const tapeRect = {
  at: [0.0125, STACK_ROWS.deck + 0.0105] as const,
  half: [0.0089, 0.0079] as const,
  rect: { x: 200, y: 740, w: TAPE_W, h: TAPE_H } as Rect,
};

/** Display window: position on the console face and half size, metres. */
export const displayRect = {
  at: [0.002, STACK_ROWS.deck + 0.0105] as const,
  half: [0.046, 0.0105] as const,
  rect: { x: 1100, y: 900, w: 536, h: 122 } as Rect,
};

const AMBER = 'rgb(255,150,14)';
const AMBER_DIM = 'rgb(150,86,8)';
/** The deck's window: unlit ground, unlit segments, lit segments. */
const WINDOW = 'rgb(38,16,2)', GHOSTED = 'rgb(54,25,3)', LIT = 'rgb(255,146,14)';
const PALE = AMBER;
const RED = 'rgb(255,44,22)';
const FONT = "'Bahnschrift','DIN Alternate','Arial Narrow',Arial,sans-serif";

export function drawAtlas(info: VehicleInfo): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const sharp = document.createElement('canvas');
  sharp.width = W;
  sharp.height = H;
  const s = sharp.getContext('2d')!;
  s.textAlign = 'center';
  s.textBaseline = 'middle';
  s.lineCap = 'butt';

  s.save();
  s.beginPath();
  s.rect(clusterRect.x, clusterRect.y, clusterRect.w, clusterRect.h);
  s.clip();
  s.translate(clusterRect.x + clusterRect.w / 2, clusterRect.y + clusterRect.h / 2);
  s.scale(DIAL_PX / 1000, DIAL_PX / 1000); // now in millimetres, y down
  drawCluster(s, info);
  s.restore();

  s.save();
  s.translate(consoleRect.x + consoleRect.w / 2, consoleRect.y + consoleRect.h / 2);
  s.scale(STACK_PX / 1000, STACK_PX / 1000);
  drawConsole(s);
  s.restore();

  for (const l of dialLampRects) {
    s.save();
    s.translate(l.rect.x + LAMP_PX / 2, l.rect.y + LAMP_PX / 2);
    s.scale(LAMP_PX / 24, LAMP_PX / 24);
    drawLamp(s, l.name);
    s.restore();
  }
  drawDisplay(s, displayRect.rect);
  for (let i = 0; i < TAPE_CELLS; i++) {
    const { x, y } = tapeRect.rect;
    s.save();
    s.translate(x + i * 108, y);
    s.fillStyle = WINDOW;
    s.fillRect(0, 0, TAPE_W, TAPE_H);
    sevenSeg(s, '88', 6, 10, 72, GHOSTED);
    sevenSeg(s, i >= 9 ? '1' : '0', 6, 10, 72, LIT);
    sevenSeg(s, String((i + 1) % 10), 55, 10, 72, LIT);
    s.restore();
  }

  // Needle and unlit patches.
  s.fillStyle = 'rgb(255,92,30)';
  s.fillRect(8, 952, 64, 64);

  // Compose: light spilling in the lens first, the print itself on top.
  const c = canvas.getContext('2d')!;
  c.fillStyle = 'black';
  c.fillRect(0, 0, W, H);
  dialGround(c);
  c.globalCompositeOperation = 'lighter';
  c.filter = 'blur(16px)';
  c.globalAlpha = 0.24;
  c.drawImage(sharp, 0, 0);
  c.filter = 'blur(5px)';
  c.globalAlpha = 0.34;
  c.drawImage(sharp, 0, 0);
  c.filter = 'none';
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
  c.drawImage(sharp, 0, 0);
  uneven(c);
  c.fillStyle = 'black';
  c.fillRect(88, 952, 64, 64);

  const t = new CanvasTexture(canvas);
  t.name = 'instrument atlas';
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  return t;
}

/** The dial discs are not black: the light guide behind them leaks a little. */
function dialGround(c: CanvasRenderingContext2D): void {
  for (const d of [DIAL.rev, DIAL.speed]) {
    const x = clusterRect.x + clusterRect.w / 2 + d.at[0] * DIAL_PX;
    const y = clusterRect.y + clusterRect.h / 2 - d.at[1] * DIAL_PX;
    const r = d.r * DIAL_PX;
    const g = c.createRadialGradient(x, y + r * 0.2, r * 0.1, x, y, r);
    g.addColorStop(0, 'rgb(20,9,0)');
    g.addColorStop(0.8, 'rgb(26,12,0)');
    g.addColorStop(1, 'rgb(12,5,0)');
    c.fillStyle = g;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }
}

/** Two bulbs behind the cluster, one of them older: brightness varies across the plate. */
function uneven(c: CanvasRenderingContext2D): void {
  const { x, y, w, h } = clusterRect;
  c.globalCompositeOperation = 'multiply';
  const g = c.createLinearGradient(x, y, x + w, y);
  const at = (t: number, v: number): void => g.addColorStop(t, `rgb(${v},${Math.round(v * 0.985)},${Math.round(v * 0.96)})`);
  at(0, 196);
  at(0.1, 214);
  at(0.27, 255);
  at(0.42, 206);
  at(0.58, 200);
  at(0.72, 246);
  at(0.9, 208);
  at(1, 180);
  c.fillStyle = g;
  c.fillRect(x, y, w, h);
  const v = c.createLinearGradient(x, y, x, y + h);
  v.addColorStop(0, 'rgb(214,210,204)');
  v.addColorStop(0.45, 'rgb(255,255,255)');
  v.addColorStop(1, 'rgb(212,206,198)');
  c.fillStyle = v;
  c.fillRect(x, y, w, h);
  c.globalCompositeOperation = 'source-over';
}

type C = CanvasRenderingContext2D;

const polar = (cx: number, cy: number, r: number, a: number): [number, number] => [cx + r * Math.sin(a), cy - r * Math.cos(a)];

function tick(c: C, cx: number, cy: number, r0: number, r1: number, a: number, w: number, colour: string): void {
  c.strokeStyle = colour;
  c.lineWidth = w;
  c.beginPath();
  c.moveTo(...polar(cx, cy, r0, a));
  c.lineTo(...polar(cx, cy, r1, a));
  c.stroke();
}

function arc(c: C, cx: number, cy: number, r: number, a0: number, a1: number, w: number, colour: string): void {
  c.strokeStyle = colour;
  c.lineWidth = w;
  c.beginPath();
  c.arc(cx, cy, r, a0 - Math.PI / 2, a1 - Math.PI / 2);
  c.stroke();
}

function text(c: C, t: string, x: number, y: number, size: number, colour: string, weight = 600): void {
  c.font = `${weight} ${size}px ${FONT}`;
  c.fillStyle = colour;
  c.fillText(t, x, y);
}

function drawCluster(c: C, info: VehicleInfo): void {
  const mm = 1000;
  // Rev counter.
  {
    const d = DIAL.rev;
    const cx = d.at[0] * mm, cy = -d.at[1] * mm, R = d.r * mm;
    const max = revMax(info);
    const ang = (rpm: number): number => (rpm / max) * 2 * SWEEP - SWEEP;
    const redFrom = info.limiterRpm;
    for (let r = 0; r <= max; r += 250) {
      const major = r % 1000 === 0, half = r % 500 === 0;
      const red = r >= redFrom - 1;
      tick(c, cx, cy, R * (major ? 0.8 : half ? 0.85 : 0.89), R * 0.955, ang(r), major ? 1.25 : half ? 0.75 : 0.45, red ? RED : major ? AMBER : half ? AMBER : AMBER_DIM);
    }
    arc(c, cx, cy, R * 0.93, ang(redFrom), ang(max), R * 0.055, RED);
    for (let k = 0; k * 1000 <= max; k++) {
      const [x, y] = polar(cx, cy, R * 0.635, ang(k * 1000));
      text(c, String(k), x, y + 0.4, 11.2, k * 1000 > redFrom ? RED : AMBER);
    }
    text(c, 'r/min', cx, cy + R * 0.42, 5, AMBER, 400);
    text(c, '×1000', cx, cy + R * 0.56, 5, AMBER, 400);
  }
  // Speedometer.
  {
    const d = DIAL.speed;
    const cx = d.at[0] * mm, cy = -d.at[1] * mm, R = d.r * mm;
    const ang = (v: number): number => (v / d.max) * 2 * SWEEP - SWEEP;
    for (let v = 0; v <= d.max; v += 5) {
      const major = v % 20 === 0, ten = v % 10 === 0;
      tick(c, cx, cy, R * (major ? 0.82 : ten ? 0.86 : 0.9), R * 0.955, ang(v), major ? 1.25 : ten ? 0.75 : 0.42, ten ? AMBER : AMBER_DIM);
    }
    for (let v = 0; v <= d.max; v += 20) {
      const [x, y] = polar(cx, cy, R * (v >= 100 ? 0.655 : 0.67), ang(v));
      text(c, String(v), x, y + 0.3, v >= 100 ? 7.3 : 8.6, AMBER);
    }
    text(c, 'km/h', cx, cy + R * 0.32, 5.2, AMBER, 400);
    // Mileage drum: pale digits in a window, the last one between two numbers.
    const ox = cx, oy = cy + R * 0.57;
    c.fillStyle = 'rgb(18,8,3)';
    c.fillRect(ox - 15.4, oy - 3.6, 30.8, 7.2);
    '218407'.split('').forEach((ch, i) => {
      c.save();
      c.beginPath();
      c.rect(ox - 15 + i * 5, oy - 3.4, 4.7, 6.8);
      c.clip();
      const last = i === 5;
      text(c, ch, ox - 12.6 + i * 5, oy + (last ? -1.6 : 0.3), 5.8, AMBER_DIM, 400);
      if (last) text(c, '8', ox - 12.6 + i * 5, oy + 4.6, 5.8, AMBER_DIM, 400);
      c.restore();
    });
  }
  // Fuel and temperature: two fans, one above the other.
  const fan = (at: readonly [number, number], r: number, lo: string, hi: string, redLow: boolean, icon: (x: number, y: number) => void): void => {
    const cx = at[0] * mm, cy = -at[1] * mm + 8, R = r * mm;
    const a = (t: number): number => (t * 2 - 1) * FAN;
    for (let i = 0; i <= 8; i++) {
      const major = i % 4 === 0;
      tick(c, cx, cy, R * (major ? 0.78 : 0.86), R * 0.98, a(i / 8), major ? 1.1 : 0.55, AMBER);
    }
    arc(c, cx, cy, R * 0.97, a(redLow ? 0 : 0.86), a(redLow ? 0.12 : 1), R * 0.075, RED);
    text(c, lo, cx - R * 0.44, cy - R * 0.3, 5.6, AMBER);
    text(c, hi, cx + R * 0.44, cy - R * 0.3, 5.6, AMBER);
    icon(cx, cy - R * 0.54);
  };
  fan(DIAL.fuel.at, DIAL.fuel.r, 'E', 'F', true, (x, y) => {
    c.fillStyle = AMBER_DIM;
    c.fillRect(x - 2, y - 2.3, 2.9, 4.6);
    c.strokeStyle = AMBER_DIM;
    c.lineWidth = 0.6;
    c.beginPath();
    c.moveTo(x + 0.9, y);
    c.lineTo(x + 2, y + 0.4);
    c.lineTo(x + 2.2, y + 1.9);
    c.moveTo(x + 2.1, y + 0.6);
    c.lineTo(x + 2.1, y - 1.4);
    c.stroke();
  });
  fan(DIAL.temp.at, DIAL.temp.r, 'C', 'H', false, (x, y) => {
    c.strokeStyle = AMBER_DIM;
    c.lineWidth = 0.8;
    c.beginPath();
    c.moveTo(x, y - 2.6);
    c.lineTo(x, y + 0.7);
    c.moveTo(x - 2.4, y + 2.1);
    c.quadraticCurveTo(x - 1.2, y + 1.1, x, y + 2.1);
    c.quadraticCurveTo(x + 1.2, y + 3.1, x + 2.4, y + 2.1);
    c.stroke();
    c.fillStyle = AMBER_DIM;
    c.beginPath();
    c.arc(x, y + 0.5, 1.1, 0, 7);
    c.fill();
  });
}

/** Icons on a 24 x 24 grid centred on the origin. */
function drawLamp(c: C, name: LampName): void {
  c.lineWidth = 1.8;
  c.lineJoin = 'round';
  const col: Record<LampName, string> = {
    battery: RED, oil: RED, brake: RED, abs: 'rgb(255,150,20)', traction: 'rgb(255,150,20)', lights: 'rgb(60,235,90)', mainBeam: 'rgb(60,130,255)', left: 'rgb(60,235,90)', right: 'rgb(60,235,90)',
  };
  c.strokeStyle = c.fillStyle = col[name];
  switch (name) {
    case 'battery':
      c.strokeRect(-8, -4, 16, 10);
      c.fillRect(-6, -7, 4, 3);
      c.fillRect(2, -7, 4, 3);
      c.fillRect(-5.5, 0, 4, 1.6);
      c.fillRect(1.5, 0, 4, 1.6);
      c.fillRect(2.7, -1.2, 1.6, 4);
      break;
    case 'oil':
      c.beginPath();
      c.moveTo(-9, -2); c.lineTo(-6, -2); c.lineTo(-6, 5); c.lineTo(4, 5); c.lineTo(9, -3); c.lineTo(3, 0); c.lineTo(1, -2); c.lineTo(-6, -2);
      c.moveTo(-3, -2); c.lineTo(-3, -5); c.moveTo(-5.5, -5); c.lineTo(-0.5, -5);
      c.stroke();
      break;
    case 'brake':
      c.beginPath();
      c.arc(0, 0, 6.2, 0, 7);
      c.moveTo(-6.4, -7.4); c.arc(0, 0, 9.6, Math.PI + 0.8, Math.PI - 0.8, true);
      c.moveTo(6.7, -6.9); c.arc(0, 0, 9.6, -0.8, 0.8);
      c.stroke();
      c.fillRect(-0.95, -3.6, 1.9, 4.6);
      c.fillRect(-0.95, 2.1, 1.9, 1.9);
      break;
    case 'abs':
      c.beginPath();
      c.arc(0, 0, 8.6, 0, 7);
      c.stroke();
      c.font = `700 7.4px ${FONT}`;
      c.fillText('ABS', 0, 0.5);
      break;
    case 'traction':
      // A tyre over two skid marks.
      c.strokeRect(-3.4, -9, 6.8, 7.4);
      c.fillRect(-1.1, -8, 2.2, 5.4);
      c.beginPath();
      for (const k of [-4, 4]) {
        c.moveTo(k - 1.6, 9); c.quadraticCurveTo(k - 3.4, 6.6, k - 0.4, 5); c.quadraticCurveTo(k + 2.6, 3.4, k + 0.8, 1);
      }
      c.stroke();
      break;
    case 'lights':
    case 'mainBeam': {
      const tilt = name === 'lights' ? 2 : 0;
      c.beginPath();
      c.moveTo(1, -6.5); c.quadraticCurveTo(9.5, -6, 9.5, 0); c.quadraticCurveTo(9.5, 6, 1, 6.5); c.closePath();
      for (let i = 0; i < 4; i++) {
        const y = -5.2 + i * 3.4;
        c.moveTo(-2, y); c.lineTo(-9.5, y + tilt);
      }
      c.stroke();
      break;
    }
    case 'left':
    case 'right': {
      const s = name === 'left' ? -1 : 1;
      c.beginPath();
      c.moveTo(s * 9.5, 0); c.lineTo(s * 0.5, -7.5); c.lineTo(s * 0.5, -3); c.lineTo(-s * 8, -3); c.lineTo(-s * 8, 3); c.lineTo(s * 0.5, 3); c.lineTo(s * 0.5, 7.5);
      c.closePath();
      c.fill();
      break;
    }
  }
}

function drawConsole(c: C): void {
  // Millimetres, y down, origin at the centre of the panel (236 x 200).
  const step = 224 / 6;
  const cx = (i: number): number => -112 + step * (i + 0.5);
  c.strokeStyle = c.fillStyle = AMBER;
  c.lineWidth = 1;
  c.lineJoin = 'round';
  const y = -STACK_ROWS.switches * 1000;
  // Heated rear window.
  c.strokeRect(cx(0) - 6, y - 4, 12, 8);
  for (const k of [-3, 0, 3]) {
    c.beginPath();
    c.moveTo(cx(0) + k - 0.7, y + 2.6); c.quadraticCurveTo(cx(0) + k + 1.6, y + 0.8, cx(0) + k, y); c.quadraticCurveTo(cx(0) + k - 1.6, y - 0.8, cx(0) + k + 0.7, y - 2.6);
    c.stroke();
  }
  // Rear fog lamp.
  c.strokeStyle = PALE;
  c.beginPath();
  c.moveTo(cx(1) - 1, y - 4.4); c.quadraticCurveTo(cx(1) - 7, y - 4, cx(1) - 7, y); c.quadraticCurveTo(cx(1) - 7, y + 4, cx(1) - 1, y + 4.4); c.closePath();
  for (const k of [-3, 0, 3]) { c.moveTo(cx(1) + 1.4, y + k); c.lineTo(cx(1) + 7.4, y + k); }
  c.moveTo(cx(1) + 4, y - 4.6); c.quadraticCurveTo(cx(1) + 6, y - 1.8, cx(1) + 4.4, y); c.quadraticCurveTo(cx(1) + 3, y + 2, cx(1) + 4.8, y + 4.6);
  c.stroke();
  // Hazard lights.
  c.strokeStyle = RED;
  c.lineWidth = 1.5;
  for (const k of [6.6, 3]) {
    c.beginPath();
    c.moveTo(cx(2), y - k); c.lineTo(cx(2) + k * 1.08, y + k * 0.78); c.lineTo(cx(2) - k * 1.08, y + k * 0.78);
    c.closePath();
    c.stroke();
  }
  // Interior fan, screen vents, blank with a tell-tale.
  c.strokeStyle = AMBER;
  c.lineWidth = 1;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + 0.4;
    c.beginPath();
    c.ellipse(cx(3) + 3 * Math.cos(a), y + 3 * Math.sin(a), 2.9, 1.5, a, 0, 7);
    c.stroke();
  }
  c.beginPath();
  c.moveTo(cx(4) - 7, y + 3.4); c.quadraticCurveTo(cx(4), y - 8.4, cx(4) + 7, y + 3.4); c.quadraticCurveTo(cx(4), y + 0.4, cx(4) - 7, y + 3.4);
  for (const k of [-2.6, 0, 2.6]) { c.moveTo(cx(4) + k, y + 5.2); c.lineTo(cx(4) + k, y - 1.2); }
  c.stroke();
  c.fillStyle = 'rgb(60,235,90)';
  c.beginPath();
  c.arc(cx(5), y - 5, 1.1, 0, 7);
  c.fill();
  c.fillStyle = AMBER_DIM;
  c.fillRect(cx(5) - 5, y + 1, 10, 0.9);

  // Cassette deck (drawn for a middle at y = -30, moved to its row): transport keys under the window, small legends, knob marks.
  c.save();
  c.translate(0, 30 - STACK_ROWS.deck * 1000);
  const key = (i: number, draw: (x: number, yy: number) => void): void => {
    const px = -44 + i * 18.4;
    c.fillStyle = 'rgb(52,24,7)';
    c.fillRect(px - 7.4, -22.2, 14.8, 8.4);
    c.fillStyle = AMBER;
    draw(px, -18);
  };
  const tri = (x: number, yy: number, d: number, k = 2.3): void => {
    c.beginPath();
    c.moveTo(x - d * k * 0.6, yy - k);
    c.lineTo(x + d * k * 0.8, yy);
    c.lineTo(x - d * k * 0.6, yy + k);
    c.fill();
  };
  key(0, (x, yy) => { tri(x - 2, yy, -1); tri(x + 1.8, yy, -1); });
  key(1, (x, yy) => { tri(x, yy, 1, 2.7); });
  key(2, (x, yy) => { tri(x - 1.8, yy, 1); tri(x + 2, yy, 1); });
  key(3, (x, yy) => { c.fillRect(x - 2.2, yy - 2.2, 4.4, 4.4); });
  key(4, (x, yy) => { tri(x - 2.6, yy, -1, 2); tri(x + 2.6, yy, 1, 2); });
  key(5, (x, yy) => {
    c.beginPath(); c.moveTo(x - 3, yy + 0.6); c.lineTo(x, yy - 2.8); c.lineTo(x + 3, yy + 0.6); c.fill();
    c.fillRect(x - 3, yy + 1.5, 6, 1.1);
  });
  text(c, 'VOL', -66, -46, 4.4, AMBER_DIM, 400);
  text(c, 'BAL', -66, -38.6, 4.4, AMBER_DIM, 400);
  text(c, 'BASS', 67, -46, 4.4, AMBER_DIM, 400);
  text(c, 'TREB', 67, -38.6, 4.4, AMBER_DIM, 400);
  for (const kx of [-97, 97]) for (let i = 0; i <= 8; i++) tick(c, kx, -30, 13.2, i % 4 === 0 ? 16.2 : 15, ((i - 4) / 4) * 2.2, 0.55, i % 4 === 0 ? AMBER : AMBER_DIM);
  c.fillStyle = 'rgb(255,60,30)';
  c.fillRect(-78, -17, 2.2, 1.6);
  c.restore();

  // Heater: three slides.
  const slide = (yy: number, draw: (x0: number, x1: number) => void): void => {
    draw(-62, 62);
    c.fillStyle = 'rgb(24,11,4)';
    c.fillRect(-62, yy - 0.9, 124, 1.8);
  };
  slide(29, (x0, x1) => {
    // Temperature: dots that grow.
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      c.fillStyle = t > 0.5 ? AMBER : AMBER_DIM;
      const r = 0.6 + 1.3 * t;
      c.beginPath();
      c.arc(x0 + (x1 - x0) * t, 21.5, r, 0, 7);
      c.fill();
    }
  });
  slide(51, (x0, x1) => {
    // Air direction: four little arrows.
    c.strokeStyle = AMBER;
    c.lineWidth = 0.9;
    for (let i = 0; i < 4; i++) {
      const x = x0 + 8 + ((x1 - x0 - 16) * i) / 3, a = -Math.PI / 2 + i * 1.05;
      c.beginPath();
      c.moveTo(x - 3.4 * Math.cos(a), 43 - 3.4 * Math.sin(a));
      c.lineTo(x + 3.4 * Math.cos(a), 43 + 3.4 * Math.sin(a));
      c.lineTo(x + 3.4 * Math.cos(a) - 2.6 * Math.cos(a - 0.6), 43 + 3.4 * Math.sin(a) - 2.6 * Math.sin(a - 0.6));
      c.stroke();
    }
  });
  slide(73, (x0, x1) => {
    // Fan: a wedge that grows.
    c.fillStyle = AMBER;
    for (let i = 0; i < 12; i++) {
      const h = 0.8 + i * 0.42;
      c.fillRect(x0 + 3 + ((x1 - x0 - 8) * i) / 11, 67.6 - h, 2.1, h);
    }
  });
  text(c, 'A/C', -87, 51, 5.4, AMBER_DIM, 400);
  text(c, 'REC', 87, 51, 5.4, AMBER, 400);
  c.fillStyle = 'rgb(255,120,30)';
  c.fillRect(85, 57, 4, 1.3);
}

/** The deck's window: TAPE, the number (separate quad, see tapeRect), a turning-reels mark and a clock. */
function drawDisplay(c: C, r: Rect): void {
  c.save();
  c.translate(r.x, r.y);
  c.fillStyle = WINDOW;
  c.fillRect(0, 0, r.w, r.h);
  c.textAlign = 'left';
  c.font = `600 58px ${FONT}`;
  c.fillStyle = LIT;
  c.fillText('TAPE', 92, 64);
  // Cassette: outline and two reels.
  c.strokeStyle = LIT;
  c.lineWidth = 4;
  c.strokeRect(20, 40, 54, 38);
  for (const x of [35, 59]) {
    c.beginPath();
    c.arc(x, 57, 6, 0, 7);
    c.stroke();
  }
  sevenSeg(c, '88:88', 392, 42, 46, GHOSTED);
  sevenSeg(c, '1:52', 392 + 31, 42, 46, LIT);
  c.restore();
}

const SEG: Record<string, number> = { '0': 0x3f, '1': 0x06, '2': 0x5b, '3': 0x4f, '4': 0x66, '5': 0x6d, '6': 0x7d, '7': 0x07, '8': 0x7f, '9': 0x6f };

function sevenSeg(c: C, t: string, x: number, y: number, h: number, colour: string): void {
  c.fillStyle = colour;
  const w = h * 0.52, k = h * 0.115, g = 1.5;
  let px = x;
  for (const ch of t) {
    if (ch === '.') { c.fillRect(px - h * 0.07, y + h - k, k, k); px += h * 0.1; continue; }
    if (ch === ':') { c.fillRect(px, y + h * 0.28, k, k); c.fillRect(px, y + h * 0.64, k, k); px += h * 0.22; continue; }
    const m = SEG[ch]!;
    const horiz = (yy: number): void => { c.beginPath(); c.moveTo(px + k * 0.5 + g, yy); c.lineTo(px + k + g, yy - k / 2); c.lineTo(px + w - k - g, yy - k / 2); c.lineTo(px + w - k * 0.5 - g, yy); c.lineTo(px + w - k - g, yy + k / 2); c.lineTo(px + k + g, yy + k / 2); c.fill(); };
    const vert = (xx: number, y0: number): void => { const y1 = y0 + h / 2 - k / 2; c.beginPath(); c.moveTo(xx, y0 + g); c.lineTo(xx + k / 2, y0 + k / 2 + g); c.lineTo(xx + k / 2, y1 - k / 2 - g); c.lineTo(xx, y1 - g); c.lineTo(xx - k / 2, y1 - k / 2 - g); c.lineTo(xx - k / 2, y0 + k / 2 + g); c.fill(); };
    if (m & 1) horiz(y + k / 2);
    if (m & 64) horiz(y + h / 2);
    if (m & 8) horiz(y + h - k / 2);
    if (m & 32) vert(px + k / 2, y + k / 2);
    if (m & 2) vert(px + w - k / 2, y + k / 2);
    if (m & 16) vert(px + k / 2, y + h / 2);
    if (m & 4) vert(px + w - k / 2, y + h / 2);
    px += w + h * 0.16;
  }
}
