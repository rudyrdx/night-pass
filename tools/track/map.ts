/**
 * Draws the circuit: plan view with corner radii, tunnels, lamps, mast, timing
 * lines, and the elevation profile below. Also prints a table of the course and
 * how much of the lap can see the red beacon.
 *
 *   npx tsx tools/track/map.ts <output folder>        writes map.svg and map.png
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import type { TrackFrame, Vec3 } from '../../src/core/types';
import { createTrack } from '../../src/track';
import { buildCentreline } from '../../src/track/course';

const folder = process.argv[2];
if (!folder) {
  console.error('usage: npx tsx tools/track/map.ts <output folder>');
  process.exit(2);
}
const track = createTrack();
const geometry = track.buildGeometry();
const { segments } = buildCentreline();
const L = track.length;
const frame: TrackFrame = {
  s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0,
  leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
};
const at = (s: number, d = 0): Vec3 => track.toWorld(s, d, [0, 0, 0]);
const f1 = (v: number): string => v.toFixed(1);

const W = 1500;
let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity, y1 = -Infinity;
for (let s = 0; s < L; s += 2) {
  const p = at(s);
  x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
  z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]);
  y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
}
const M = 90;
const k = (W - 2 * M) / (x1 - x0);
const X = (x: number): number => M + (x - x0) * k;
const Z = (z: number): number => 100 + (z - z0) * k;
const planBottom = Z(z1) + 60;
const profileTop = planBottom + 50;
const PH = 230;
const PX = (s: number): number => M + (s / L) * (W - 2 * M);
const PY = (y: number): number => profileTop + PH - ((y - y0) / (y1 - y0)) * PH;
const H = profileTop + PH + 60;

const line = (a: number, b: number, d: number): string => {
  let out = '';
  for (let s = a; s <= b + 0.01; s += 2) {
    const p = at(Math.min(s, b), d);
    out += `${out ? 'L' : 'M'}${f1(X(p[0]))} ${f1(Z(p[2]))}`;
  }
  return out;
};
const text = (x: number, y: number, t: string, size = 12, fill = '#333', extra = ''): string =>
  `<text x="${f1(x)}" y="${f1(y)}" font-size="${size}" fill="${fill}" ${extra}>${t}</text>`;

const svg: string[] = [];
svg.push(`<path d="${line(0, L, 0)}Z" fill="none" stroke="#2e3238" stroke-width="${f1(7.6 * k)}" stroke-linejoin="round"/>`);
for (const z of track.zones) svg.push(`<path d="${line(z.startS, z.endS, 0)}" fill="none" stroke="#c9822b" stroke-width="${f1(13 * k)}"/>`);

// Barriers: rock and wall inside dark lines, rail thin.
const colour: Record<string, string> = { rock: '#7a5c3c', wall: '#8d949c', guardrail: '#3b7ddd' };
for (const side of ['left', 'right'] as const) {
  let from = 0;
  const kind = (s: number): string => {
    track.frameAt(s, frame);
    return side === 'left' ? frame.leftBarrier : frame.rightBarrier;
  };
  let now = kind(0);
  for (let s = 2; s <= L; s += 2) {
    const next = s >= L ? '' : kind(s);
    if (next === now) continue;
    svg.push(`<path d="${line(from, s, side === 'left' ? -9 : 9)}" fill="none" stroke="${colour[now] ?? '#f0f'}" stroke-width="2.2"/>`);
    from = s;
    now = next;
  }
}

for (const p of segments) {
  const s = (p.startS + p.endS) / 2;
  if (p.seg.kind === 'bend') {
    const out = p.seg.angle > 0 ? -1 : 1;
    const q = at(s, out * 34);
    svg.push(text(X(q[0]), Z(q[2]) - 2, p.seg.name, 13, '#a32020', 'text-anchor="middle" font-weight="600"'));
    svg.push(text(X(q[0]), Z(q[2]) + 12, `R ${p.seg.radius} m, ${Math.abs(p.seg.angle)}°`, 11, '#a32020', 'text-anchor="middle"'));
  } else if (p.endS - p.startS >= 90) {
    const q = at(s, 20);
    svg.push(text(X(q[0]), Z(q[2]) + 4, `${(p.endS - p.startS).toFixed(0)} m`, 12, '#1f5fa8', 'text-anchor="middle"'));
  }
}
for (const l of geometry.lights) {
  const c = l.kind === 'beacon_red' ? '#e01010' : l.kind === 'street_led' ? '#58a6ff' : '#ffb000';
  svg.push(`<circle cx="${f1(X(l.position[0]))}" cy="${f1(Z(l.position[2]))}" r="${l.kind === 'beacon_red' ? 7 : l.kind.startsWith('tunnel') ? 1.8 : 4.5}" fill="${c}" stroke="#333" stroke-width="0.6"/>`);
}
const mark = (s: number, label: string, c: string): void => {
  const a = at(s, -14);
  const b = at(s, 14);
  svg.push(`<path d="M${f1(X(a[0]))} ${f1(Z(a[2]))}L${f1(X(b[0]))} ${f1(Z(b[2]))}" stroke="${c}" stroke-width="3"/>`);
  const t = at(s, 26);
  svg.push(text(X(t[0]), Z(t[2]) + 10, `${label} ${s.toFixed(0)}`, 12, c, 'text-anchor="middle" font-weight="600"'));
  svg.push(`<path d="M${f1(PX(s))} ${profileTop - 6}V${profileTop + PH}" stroke="${c}" stroke-width="1.5"/>`);
};

// Elevation profile.
let area = `M${PX(0)} ${profileTop + PH}`;
for (let s = 0; s <= L; s += 4) area += `L${f1(PX(s))} ${f1(PY(at(Math.min(s, L - 0.01))[1]))}`;
svg.push(`<path d="${area}L${PX(L)} ${profileTop + PH}Z" fill="#dfe5ea" stroke="#2e3238" stroke-width="1.6"/>`);
for (const z of track.zones) {
  svg.push(`<rect x="${f1(PX(z.startS))}" y="${profileTop}" width="${f1(PX(z.endS) - PX(z.startS))}" height="${PH}" fill="#c9822b" opacity="0.25"/>`);
  svg.push(text(PX((z.startS + z.endS) / 2), profileTop + PH - 6, 'tunnel', 11, '#8a5515', 'text-anchor="middle"'));
}
for (let y = 0; y <= y1; y += 20) {
  svg.push(`<path d="M${PX(0)} ${f1(PY(y))}H${PX(L)}" stroke="#9aa4ad" stroke-width="0.5" stroke-dasharray="3 4"/>`);
  svg.push(text(PX(0) - 8, PY(y) + 4, `${y} m`, 11, '#555', 'text-anchor="end"'));
}
for (let s = 0; s < L; s += 500) svg.push(text(PX(s), profileTop + PH + 16, `${s}`, 11, '#555', 'text-anchor="middle"'));
for (const p of segments) {
  if (p.seg.kind !== 'bend') continue;
  const s = (p.startS + p.endS) / 2;
  const y = PY(at(s)[1]);
  svg.push(`<g transform="translate(${f1(PX(s) + 4)} ${f1(y - 8)}) rotate(-60)">${text(0, 0, `${p.seg.name} R${p.seg.radius}`, 10.5, '#a32020')}</g>`);
}
mark(track.startS, 'start / finish', '#0a8a2a');
track.sectorS.forEach((s, i) => mark(s, `split ${i + 1}`, '#7a28b8'));

const crest = segments.find((p) => p.seg.name === 'top sweeper 1')!.startS - 7;
const c = at(crest, 24);
svg.push(text(X(c[0]), Z(c[2]) - 24, `blind crest ${crest.toFixed(0)}, mast`, 12, '#e01010', 'text-anchor="middle" font-weight="600"'));

const legend: [string, string][] = [
  ['#7a5c3c', 'rock'], ['#8d949c', 'concrete wall'], ['#3b7ddd', 'guard rail'], ['#c9822b', 'tunnel'],
  ['#ffb000', 'sodium lamp'], ['#58a6ff', 'white lamp'], ['#e01010', 'mast with beacon'],
];
legend.forEach(([fill, label], i) => {
  svg.push(`<rect x="${M + i * 170}" y="${planBottom - 6}" width="18" height="8" fill="${fill}"/>`);
  svg.push(text(M + i * 170 + 24, planBottom + 3, label));
});
svg.push(text(M, 34, `Night Pass: ${L} m, ${(y1 - y0).toFixed(0)} m of climb, ${segments.filter((p) => p.seg.kind === 'bend').length} bends. Driven anticlockwise.`, 20, '#111', 'font-weight="600"'));
svg.push(`<path d="M${M} 62h${f1(100 * k)}m0 -4v8M${M} 58v8" stroke="#333" fill="none"/>${text(M + 100 * k + 8, 66, '100 m')}`);

const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H.toFixed(0)}" viewBox="0 0 ${W} ${H.toFixed(0)}" font-family="Segoe UI, Arial, sans-serif"><rect width="100%" height="100%" fill="#fbfbf9"/>${svg.join('\n')}</svg>`;
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'map.svg'), doc);
await sharp(Buffer.from(doc)).png().toFile(join(folder, 'map.png'));

console.log('segment            from    to   len   radius  height  grade%');
for (const p of segments) {
  track.frameAt((p.startS + p.endS) / 2, frame);
  console.log(
    p.seg.name.padEnd(16), p.startS.toFixed(0).padStart(6), p.endS.toFixed(0).padStart(5), (p.endS - p.startS).toFixed(0).padStart(5),
    (p.seg.kind === 'bend' ? `${p.seg.angle > 0 ? 'R' : 'L'}${p.seg.radius}` : '-').padStart(8),
    f1(frame.position[1]).padStart(7), (frame.grade * 100).toFixed(1).padStart(7),
  );
}

// Can the driver see the beacon? Eye 1.2 m up; the ground is the terrain mesh, looked up on a 4 m grid.
const beacon = geometry.lights.find((l) => l.kind === 'beacon_red')!;
const cell = 4;
const ground = new Map<string, number>();
for (const m of geometry.meshes) {
  if (m.material !== 'terrain') continue;
  for (let i = 0; i < m.indices.length; i += 3) {
    const v = [0, 1, 2].map((j) => m.indices[i + j]! * 3);
    for (let a = 0; a <= 4; a++) {
      for (let b = 0; a + b <= 4; b++) {
        const w = [a / 4, b / 4, (4 - a - b) / 4];
        const g = (o: number): number => v.reduce((t, j, n) => t + m.positions[j + o]! * w[n]!, 0);
        const key = `${Math.floor(g(0) / cell)},${Math.floor(g(2) / cell)}`;
        ground.set(key, Math.max(ground.get(key) ?? -Infinity, g(1)));
      }
    }
  }
}
const height = Number(process.argv[3] ?? 0); // try the beacon this much higher
let seen = 0;
let ahead = 0;
let total = 0;
const hidden: number[] = [];
for (let s = 0; s < L; s += 10) {
  total++;
  const inside = track.zones.some((z) => s > z.startS && s < z.endS);
  track.frameAt(s, frame);
  const eye: Vec3 = [frame.position[0], frame.position[1] + 1.2, frame.position[2]];
  const v: Vec3 = [beacon.position[0] - eye[0], beacon.position[1] + height - eye[1], beacon.position[2] - eye[2]];
  const far = Math.hypot(v[0], v[2]);
  let clear = !inside;
  for (let r = 10; r < far - 8 && clear; r += 3) {
    const g = ground.get(`${Math.floor((eye[0] + (v[0] * r) / far) / cell)},${Math.floor((eye[2] + (v[2] * r) / far) / cell)}`);
    if (g !== undefined && g > eye[1] + (v[1] * r) / far) clear = false;
  }
  if (!clear) {
    hidden.push(s);
    continue;
  }
  seen++;
  // Inside the windscreen: within 55 degrees of straight ahead and 22 degrees above the car's axis.
  const cos = (v[0] * frame.tangent[0] + v[2] * frame.tangent[2]) / far;
  if (cos > Math.cos((55 * Math.PI) / 180) && Math.atan2(v[1], far) - Math.atan(frame.grade) < (22 * Math.PI) / 180) ahead++;
}
const spans: string[] = [];
hidden.forEach((s, i) => {
  if (i === 0 || s - hidden[i - 1]! > 10) spans.push(`${s}`);
  if (i === hidden.length - 1 || hidden[i + 1]! - s > 10) spans[spans.length - 1] += `-${s}`;
});
console.log(`beacon: clear line of sight from ${((100 * seen) / total).toFixed(0)} % of the lap, through the windscreen from ${((100 * ahead) / total).toFixed(0)} %`);
console.log(`hidden at s ${spans.join(', ')}`);
console.log(resolve(folder, 'map.svg'));
