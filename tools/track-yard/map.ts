/**
 * Draws the yard from above, with the numbers that say whether it is wide enough.
 *   pnpm exec tsx tools/track-yard/map.ts [out.png]
 */
import sharp from 'sharp';
import { STYLE, createYardTrack } from '../../src/track-yard';
import { paintYard } from '../../src/track-yard/paint';
import { EDGE, PAVED } from '../../src/track-yard/plan';

const track = createYardTrack();
const geo = track.buildGeometry();
const K = 3;
const px = (v: number): string => ((v + EDGE + 8) * K).toFixed(1);
const size = (2 * EDGE + 16) * K;
const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="#10180e"/>`];
parts.push(`<circle cx="${px(0)}" cy="${px(0)}" r="${EDGE * K}" fill="#1c2a18" stroke="#ccc" stroke-width="2"/><circle cx="${px(0)}" cy="${px(0)}" r="${PAVED * K}" fill="#4a4a48"/>`);
for (let j = -65; j <= 65; j++) {
  for (let i = -65; i <= 65; i++) {
    if (Math.hypot(i * 4, j * 4) > PAVED) continue;
    track.ground.evaluate(i * 4, j * 4);
    if (track.ground.water > 0.6) parts.push(`<rect x="${px(i * 4 - 2)}" y="${px(j * 4 - 2)}" width="${4 * K}" height="${4 * K}" fill="#5a7fa0" opacity="${(track.ground.water - 0.6) * 2.5}"/>`);
  }
}
const INK = { [STYLE.white]: '#fff', [STYLE.yellow]: '#fc3', [STYLE.rubber]: '#222', [STYLE.dashed]: '#bbb' } as Record<number, string>;
for (const s of paintYard(track.yard.bends, 23)) {
  parts.push(`<polyline points="${s.points.map(([x, z]) => `${px(x)},${px(z)}`).join(' ')}" fill="none" stroke="${INK[s.style]}" stroke-width="${Math.max(0.8, s.width * K)}" ${s.style === STYLE.dashed ? 'stroke-dasharray="12 15"' : ''}/>`);
}
for (const p of geo.props) {
  const [x, , z] = p.position;
  if (p.kind === 'cone') parts.push(`<circle cx="${px(x)}" cy="${px(z)}" r="2.4" fill="#f60"/>`);
  else if (p.kind === 'mast') parts.push(`<circle cx="${px(x)}" cy="${px(z)}" r="6" fill="#fd6"/>`);
  else {
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    parts.push(`<line x1="${px(x - c * 2)}" y1="${px(z + s * 2)}" x2="${px(x + c * 2)}" y2="${px(z - s * 2)}" stroke="#6cf" stroke-width="4"/><text x="${px(x + 3)}" y="${px(z)}" fill="#6cf" font-size="15" font-family="Arial">${p.print!.number ?? ''} ${p.print!.title}</text>`);
  }
}
for (const s of track.yard.stations) {
  const { x, z, heading } = s.start;
  parts.push(`<line x1="${px(x)}" y1="${px(z)}" x2="${px(x - Math.sin(heading) * 12)}" y2="${px(z - Math.cos(heading) * 12)}" stroke="#0f0" stroke-width="4"/><circle cx="${px(x)}" cy="${px(z)}" r="5" fill="#0f0"/>`);
}
parts.push('</svg>');
const out = process.argv[2];
if (out) await sharp(Buffer.from(parts.join(''))).png().toFile(out);

let least = Infinity;
for (const p of geo.props) if (p.kind !== 'mast') least = Math.min(least, EDGE - Math.hypot(p.position[0], p.position[2]));
console.log(JSON.stringify({
  acrossPaved: 2 * PAVED, fromAnythingMarkedToTheEdge: +least.toFixed(1), length: +track.length.toFixed(1),
  cones: geo.props.filter((p) => p.kind === 'cone').length, boards: geo.props.filter((p) => p.print).length, lights: geo.lights.length,
  triangles: geo.meshes.map((m) => [m.name, m.indices.length / 3]),
}));
