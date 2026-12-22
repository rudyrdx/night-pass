/**
 * Draws the city circuit: plan view with buildings, lamps, signs, zones and
 * timing lines, the elevation profile below, and prints the section table.
 *
 *   pnpm exec tsx tools/track-city/map.ts <output folder>        writes map.svg and map.png
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import type { TrackFrame, Vec3 } from '../../src/core/types';
import { createCityTrack } from '../../src/track-city';
import { AREA_NAMES, CITY, buildCourse } from '../../src/track-city/course';

const folder = process.argv[2];
if (!folder) {
  console.error('usage: pnpm exec tsx tools/track-city/map.ts <output folder>');
  process.exit(2);
}
const track = createCityTrack();
const geometry = track.buildGeometry();
const { segments } = buildCourse().c;
const L = track.length;
const frame: TrackFrame = {
  s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0,
  leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
};
const at = (s: number, d = 0): Vec3 => track.toWorld(s, d, [0, 0, 0]);
const f1 = (v: number): string => v.toFixed(1);

const W = 1800;
const M = 100;
let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity, y1 = -Infinity;
for (let s = 0; s < L; s += 2) {
  const p = at(s);
  x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
  z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]);
  y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
}
const k = (W - 2 * M) / (x1 - x0);
const X = (x: number): number => M + (x - x0) * k;
const Z = (z: number): number => 170 + (z - z0) * k;
const planBottom = Z(z1) + 90;
const profileTop = planBottom + 60;
const PH = 170;
const PX = (s: number): number => M + (s / L) * (W - 2 * M);
const PY = (y: number): number => profileTop + PH - ((y - y0) / (y1 - y0)) * PH;
const H = profileTop + PH + 40;

const text = (x: number, y: number, t: string, size = 12, fill = '#d5dbe2', extra = ''): string =>
  `<text x="${f1(x)}" y="${f1(y)}" font-size="${size}" fill="${fill}" ${extra}>${t}</text>`;
const line = (a: number, b: number, d: number | ((s: number) => number)): string => {
  let out = '';
  for (let s = a; s <= b + 0.01; s += 2) {
    const e = Math.min(s, b);
    const p = at(e, typeof d === 'number' ? d : d(e));
    out += `${out ? 'L' : 'M'}${f1(X(p[0]))} ${f1(Z(p[2]))}`;
  }
  return out;
};
const css = (c: Vec3): string => `rgb(${c.map((v) => Math.round(255 * Math.pow(Math.min(1, v), 1 / 2.2))).join(',')})`;

const svg: string[] = [];
for (const b of geometry.buildings) {
  const c = Math.cos(b.yaw);
  const s = Math.sin(b.yaw);
  const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
    const lx = (i! * b.width) / 2;
    const lz = (j! * b.depth) / 2;
    return `${f1(X(b.x + lx * c + lz * s))},${f1(Z(b.z - lx * s + lz * c))}`;
  });
  svg.push(`<polygon points="${pts.join(' ')}" fill="${b.role ? '#1d6f86' : b.tower ? '#39424f' : '#262c35'}" stroke="#4a5563" stroke-width="0.6"/>`);
}
const AREA_COLOUR: Record<string, string> = { deck: '#d8813a', ramp: '#8d7a3c', canyon: '#c43a8b', underpass: '#4b5fc4', boulevard: '#2f9c6a', street: '#7b8794' };
const limit = (side: number) => (s: number): number => {
  track.frameAt(s, frame);
  return side < 0 ? frame.leftLimit : frame.rightLimit;
};
segments.forEach((p, n) => {
  const colour = AREA_COLOUR[AREA_NAMES[CITY[n]!.area]!]!;
  const mid = track.frameAt((p.startS + p.endS) / 2, frame);
  svg.push(`<path d="${line(p.startS, p.endS, 0)}" fill="none" stroke="${colour}" stroke-width="${f1(mid.halfWidth * 2 * k)}"/>`);
});
for (const side of [-1, 1]) svg.push(`<path d="${line(0, L, limit(side))}" fill="none" stroke="#c9d1d9" stroke-width="1"/>`);
for (const z of track.zones) {
  if (z.kind !== 'bridge') svg.push(`<path d="${line(z.startS, z.endS, 0)}" fill="none" stroke="#fff" stroke-width="3" stroke-dasharray="5 4"/>`);
}
for (const q of geometry.props) {
  if (/flyover|viaduct/.test(q.kind)) {
    const [w, , d] = q.size;
    svg.push(`<rect x="${f1((-w / 2) * k)}" y="${f1((-d / 2) * k)}" width="${f1(w * k)}" height="${f1(d * k)}" fill="#98a4b3" opacity="0.4" transform="translate(${f1(X(q.position[0]))} ${f1(Z(q.position[2]))}) rotate(${f1((-q.yaw * 180) / Math.PI)})"/>`);
  } else if (/steam|gantry|sky_tower|bridge|tram_stop/.test(q.kind)) {
    svg.push(`<rect x="${f1(X(q.position[0]) - 3)}" y="${f1(Z(q.position[2]) - 3)}" width="6" height="6" fill="#fff" stroke="#000" stroke-width="0.6"/>`);
  }
}
for (const l of geometry.lights) {
  const r = l.kind === 'screen_wall' ? 9 : /street|bridge/.test(l.kind) ? 3.6 : /beacon/.test(l.kind) ? 6 : /tunnel/.test(l.kind) ? 1.8 : 3;
  svg.push(`<circle cx="${f1(X(l.position[0]))}" cy="${f1(Z(l.position[2]))}" r="${r}" fill="${l.intensity ? css(l.color) : '#000'}" stroke="#000" stroke-width="0.5"/>`);
}
segments.forEach((p) => {
  const s = (p.startS + p.endS) / 2;
  const bend = p.seg.kind === 'bend' ? p.seg : null;
  const q = at(s, bend && bend.angle > 0 ? -40 : 40);
  svg.push(text(X(q[0]), Z(q[2]), p.seg.name, 13, '#fff', 'text-anchor="middle" font-weight="600" paint-order="stroke" stroke="#0c0f13" stroke-width="3"'));
  const note = bend ? `R ${bend.radius} m, ${Math.abs(bend.angle)}°` : `${(p.endS - p.startS).toFixed(0)} m`;
  svg.push(text(X(q[0]), Z(q[2]) + 14, note, 11, '#ffd28a', 'text-anchor="middle" paint-order="stroke" stroke="#0c0f13" stroke-width="3"'));
});
const mark = (s: number, label: string, c: string): void => {
  const a = at(s, -15);
  const b = at(s, 15);
  svg.push(`<path d="M${f1(X(a[0]))} ${f1(Z(a[2]))}L${f1(X(b[0]))} ${f1(Z(b[2]))}" stroke="${c}" stroke-width="3.5"/>`);
  const t = at(s, -26);
  svg.push(text(X(t[0]), Z(t[2]), `${label} ${s.toFixed(0)}`, 13, c, 'text-anchor="middle" font-weight="700" paint-order="stroke" stroke="#0c0f13" stroke-width="3"'));
  svg.push(`<path d="M${f1(PX(s))} ${profileTop - 6}V${profileTop + PH}" stroke="${c}" stroke-width="1.5"/>`);
};

segments.forEach((p, n) => {
  let area = `M${f1(PX(p.startS))} ${profileTop + PH}`;
  for (let s = p.startS; s < p.endS; s += 3) area += `L${f1(PX(s))} ${f1(PY(at(s)[1]))}`;
  area += `L${f1(PX(p.endS))} ${f1(PY(at(p.endS - 0.01)[1]))}L${f1(PX(p.endS))} ${profileTop + PH}Z`;
  svg.push(`<path d="${area}" fill="${AREA_COLOUR[AREA_NAMES[CITY[n]!.area]!]}" opacity="0.75"/>`);
});
for (const y of [-5, 0, 5, 10]) {
  svg.push(`<path d="M${PX(0)} ${f1(PY(y))}H${PX(L)}" stroke="#7c8792" stroke-width="0.5" stroke-dasharray="3 4"/>${text(PX(0) - 8, PY(y) + 4, `${y} m`, 11, '#9aa5b1', 'text-anchor="end"')}`);
}
for (let s = 0; s < L; s += 250) svg.push(text(PX(s), profileTop + PH + 16, `${s}`, 11, '#9aa5b1', 'text-anchor="middle"'));
mark(track.gridS, 'grid', '#8fd3ff');
mark(track.startS, 'start / finish', '#54e08a');
track.sectorS.forEach((s, i) => mark(s, `split ${i + 1}`, '#c58bff'));

let legend = M;
for (const [name, colour] of Object.entries(AREA_COLOUR)) {
  svg.push(`<rect x="${legend}" y="74" width="18" height="10" fill="${colour}"/>${text(legend + 24, 84, name)}`);
  legend += 120;
}
svg.push(text(legend, 84, 'dots: lamps in their colour. Dashed white: roofed. Dark grey: towers, darker: street blocks, teal: screen tower.'));
const bends = segments.filter((p) => p.seg.kind === 'bend').length;
svg.push(text(M, 44, `Glass District: ${L} m, ${bends} bends, ${f1(y0)} to ${f1(y1)} m. Driven clockwise.`, 22, '#fff', 'font-weight="600"'));
svg.push(`<path d="M${W - M - 100 * k} 40h${f1(100 * k)}m0 -4v8M${W - M - 100 * k} 36v8" stroke="#fff" fill="none"/>${text(W - M - 50 * k, 30, '100 m', 12, '#fff', 'text-anchor="middle"')}`);

const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H.toFixed(0)}" viewBox="0 0 ${W} ${H.toFixed(0)}" font-family="Segoe UI, Arial, sans-serif"><rect width="100%" height="100%" fill="#0c0f13"/>${svg.join('\n')}</svg>`;
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'map.svg'), doc);
await sharp(Buffer.from(doc)).png().toFile(join(folder, 'map.png'));

console.log('segment               area         from    to   len   radius  height  grade%');
segments.forEach((p, n) => {
  track.frameAt((p.startS + p.endS) / 2, frame);
  console.log(
    p.seg.name.padEnd(21), AREA_NAMES[CITY[n]!.area]!.padEnd(10), p.startS.toFixed(0).padStart(6), p.endS.toFixed(0).padStart(5),
    (p.endS - p.startS).toFixed(0).padStart(5), (p.seg.kind === 'bend' ? `${p.seg.angle > 0 ? 'R' : 'L'}${p.seg.radius}` : '-').padStart(8),
    f1(frame.position[1]).padStart(7), (frame.grade * 100).toFixed(1).padStart(7),
  );
});
console.log(resolve(folder, 'map.svg'));
