// Ideal lap time from grip and power alone: no driver, no mistakes. Owner: handling director (T4).
import { createTrack } from '../../src/track/index.ts';
import type { SurfaceSample, TrackFrame, Vec3 } from '../../src/core/types';
import { G, KMH, clamp, pathFromPoints } from './util';
const track = createTrack();
const N = Math.floor(track.length);
const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0] } as unknown as TrackFrame;
const sm = { height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true } as SurfaceSample;
const curv = new Float64Array(N), half = new Float64Array(N), grade = new Float64Array(N);
for (let i = 0; i < N; i++) { track.frameAt(i, fr); curv[i] = fr.curvature; half[i] = fr.halfWidth; grade[i] = fr.grade; }
const smooth = (src: Float64Array, win: number) => { const o = new Float64Array(N); for (let i = 0; i < N; i++) { let a = 0, w = 0; for (let j = -win; j <= win; j++) { const k = 1 - Math.abs(j) / (win + 1); a += src[(i + j + N) % N] * k; w += k; } o[i] = a / w; } return o; };
function lap(swing: number, use: number, mass = 1100, powerW = 97000 * 0.9): { time: number; vmin: number; vmax: number; avg: number } {
  const ks = smooth(curv, 18); const d = new Float64Array(N);
  for (let i = 0; i < N; i++) { const around = 0.5 * (ks[(i + 42) % N] + ks[(i - 42 + N) % N]); const room = Math.max(0, half[i] - 1.35); d[i] = clamp((ks[i] - around) * 190 * swing, -room, room); }
  const off = smooth(d, 10); const px: number[] = [], pz: number[] = []; const grip = new Float64Array(N); const p: Vec3 = [0, 0, 0];
  for (let i = 0; i < N; i++) { track.toWorld(i, off[i], p); px.push(p[0]); pz.push(p[2]); track.sampleSurface(p[0], p[2], sm, i); grip[i] = sm.grip; }
  const path = pathFromPoints(px, pz, true); const ds = path.length / N; const v = new Float64Array(N);
  for (let i = 0; i < N; i++) { let m = 0; for (let j = -5; j <= 5; j++) m = Math.max(m, Math.abs(path.k[(i + j + N) % N])); v[i] = Math.min(58, m > 1e-5 ? Math.sqrt((use * 0.9 * grip[i] * G) / m) : 58); }
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 2 * N - 2; i >= 0; i--) { const a = i % N, b = (i + 1) % N; const dec = use * 0.9 * grip[a] * G + grade[a] * G; v[a] = Math.min(v[a], Math.sqrt(v[b] * v[b] + 2 * Math.max(1, dec) * ds)); }
    for (let i = 1; i < 2 * N; i++) { const a = i % N, b = (i - 1) % N; const vb = Math.max(3, v[b]); const drag = 0.5 * 1.22 * 0.68 * vb * vb + 150; const thrust = Math.min(powerW / vb, 0.5 * grip[b] * mass * G); const acc = (thrust - drag) / (mass * 1.08) - grade[b] * G; v[a] = Math.min(v[a], Math.sqrt(Math.max(9, vb * vb + 2 * acc * ds))); }
  }
  let t = 0, vmin = 99, vmax = 0; for (let i = 0; i < N; i++) { t += ds / v[i]; vmin = Math.min(vmin, v[i]); vmax = Math.max(vmax, v[i]); }
  return { time: t, vmin, vmax, avg: path.length / t };
}
const f = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
for (const [name, swing, use] of [['road centre, 60 % of the grip', 0, 0.6], ['road centre, 85 % of the grip', 0, 0.85], ['racing line, 85 % of the grip', 1, 0.85], ['racing line, 95 % of the grip', 1, 0.95], ['racing line, all of the grip', 1, 1.0]] as const) {
  const r = lap(swing, use); console.log(`${name.padEnd(32)} lap ${f(r.time)}  average ${(r.avg / KMH).toFixed(0)} km/h  slowest ${(r.vmin / KMH).toFixed(0)}  fastest ${(r.vmax / KMH).toFixed(0)} km/h`);
}
const more = lap(1, 0.95, 1100, 97000 * 0.9 * 1.25); console.log(`racing line, 95 % grip, 25 % more power: lap ${f(more.time)}  fastest ${(more.vmax / KMH).toFixed(0)} km/h`);
