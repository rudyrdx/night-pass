/**
 * The beam pattern of one late-1980s halogen (H4) headlamp, as pure maths.
 *
 * Everything is expressed as luminous intensity in candela for a direction
 * given by two tangents in the lamp's own frame:
 *   h = right / forward      (+ to the right)
 *   v = up / forward         (+ up)
 * v = 0, h = 0 is the elbow of the cutoff ("HV"). The lamp frame itself is
 * dipped by about 1 %, which is done where the lamps are posed, not here.
 *
 * Right-hand traffic: flat cutoff on the left, rising by 15 degrees to the
 * right of the elbow. Levels follow section 5 of the visual spec.
 */

const DEG = Math.PI / 180;

export const PATTERN_WIDTH = 1024;
export const PATTERN_HEIGHT = 256;

/**
 * The texture covers every forward direction. A tangent t maps to
 * 0.5 + 0.5 * t / (K + |t|), so the centre gets most of the texels
 * (about 0.06 degrees each) and nothing ever has to be clamped.
 */
export const PATTERN_K_H = 0.5;
export const PATTERN_K_V = 0.15;

function gauss(x: number, sigma: number): number {
  const t = x / sigma;
  return Math.exp(-0.5 * t * t);
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Smooth 1D value noise, -1..1. */
function noise(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return (hash(i) * (1 - u) + hash(i + 1) * u) * 2 - 1;
}

/** The lamp frame is dipped by this much (1 %), so v = 0 is the flat part of the cutoff. */
const DIP_DEG = 0.6;

/**
 * Height of the low-beam cutoff in degrees above HV, for a horizontal angle in
 * degrees: flat on the left, a 15 degree climb to the right of the elbow, flat
 * again 1.3 degrees higher (visual spec, section 5). Corners slightly rounded.
 */
export function cutoffHeight(hDeg: number): number {
  const elbow = 0.35;
  const rise = Math.tan(15 * DEG) * 0.5 * (hDeg + Math.sqrt(hDeg * hDeg + elbow * elbow));
  const top = 1.35;
  return (rise * top) / Math.pow(Math.pow(rise, 6) + Math.pow(top, 6), 1 / 6);
}

/**
 * The fluted front glass spreads the light in vertical ribs, so the pattern is
 * streaky from side to side. On the road these become faint rays fanning out
 * from the car.
 */
function ribs(hDeg: number, seed: number): number {
  const bend = hDeg / (1 + Math.abs(hDeg) * 0.012);
  const noisy = 0.16 * noise(bend / 3 + seed) + 0.1 * noise(bend * 0.9 + seed * 3.1) + 0.045 * noise(bend * 2.3 + seed * 7.7);
  // Three brighter bands where neighbouring ribs overlap.
  const bands = 0.13 * gauss(hDeg + 9.5, 0.8) + 0.1 * gauss(hDeg - 6.8, 0.7) + 0.12 * gauss(hDeg - 14.5, 1.1);
  return 1 + noisy + bands;
}

/**
 * Where the lens stops: nothing beyond 45 degrees to the side, and nothing
 * steeper than about 24 degrees down, so the road only begins to be lit a good
 * two metres ahead of the bumper instead of in two hot cones right under it.
 */
function lensLimit(hDeg: number, axisDeg: number): number {
  return (1 - smooth(15, 45, Math.abs(hDeg))) * smooth(-24, -6, axisDeg);
}

export function lowBeamCandela(h: number, v: number): number {
  const hd = Math.atan(h) / DEG;
  const vd = Math.atan(v) / DEG;
  const axis = vd - DIP_DEG; // measured from the horizontal, as the spec does
  const above = vd - cutoffHeight(hd);

  // The edge: about 0.6 degrees wide on the flat side, softer up the climb and far out.
  const soft = 0.36 + 0.14 * smooth(0, 5, hd) + 0.018 * Math.max(0, Math.abs(hd) - 12);
  const gate = 1 - smooth(-soft, soft * 0.8, above);

  const hot = 14000 * gauss(hd - 1.5, 4) * gauss(axis + 1.2, 1.1);
  const band = 3500 * gauss(hd, 16) * gauss(axis + 2.5, 2.8);
  // A quarter below the spec's 1200: the visual director found the road right over the bonnet too bright.
  const near = 900 * gauss(hd, 28) * gauss(axis + 7, 4);
  // Not in the spec: the last weak light at the sides and right in front of the bumper.
  const spill = 170 * gauss(hd, 36) * gauss(axis + 9, axis > -9 ? 7 : 12);

  // Stray light above the cutoff: what lets a sign overhead shine a little.
  const stray = 250 * gauss(hd, 20) * Math.exp(-Math.max(above, 0) / 6);

  // The filament shield leaves weak patches low in the pattern, so the near spill is blotchy.
  const notch = 1 - 0.3 * gauss(hd + 5.5, 3.2) * gauss(axis + 7.4, 2.2) - 0.22 * gauss(hd - 9, 4) * gauss(axis + 9.5, 3);
  return (0.9 * gate * (hot + band + near + spill) * ribs(hd, 4.2) * notch + stray) * lensLimit(hd, axis);
}

/**
 * What an old lamp with a wet, dirty, fluted glass throws beside its beam: weak,
 * wide, on both sides, more on the kerb side, reaching well above the cutoff.
 * It is what lets trunks, rock and grass beside the road show up at all. It
 * leaves out the five degrees either side of straight ahead, so the cutoff over
 * the road stays sharp and nobody oncoming would be dazzled. The beams in the
 * mist are drawn WITHOUT it (haze.ts), or they would grow a pale panel again.
 */
export function sideSpillCandela(h: number, v: number): number {
  const hd = Math.atan(h) / DEG;
  const axis = Math.atan(v) / DEG - DIP_DEG;
  const side = Math.abs(hd);
  const kerb = hd > 0 ? 1 : 0.86;
  const across = smooth(4.5, 13, side) * (1 - smooth(18, 40, side));
  // Strongest at eye level, a third left 11 degrees up, gone at about 24. Little of it goes down: the road has the beam.
  const up = axis > 0 ? Math.exp(-axis / 11) * (1 - smooth(14, 24, axis)) : gauss(axis, 3.5);
  return 1800 * kerb * across * up * ribs(hd * 0.8, 17.3);
}

export function highBeamCandela(h: number, v: number): number {
  const hd = Math.atan(h) / DEG;
  const vd = Math.atan(v) / DEG;
  const up = 0.55; // the frame is dipped; the high beam aims level
  const hot = 27000 * gauss(hd, 2.6) * gauss(vd - up, 1.35);
  const wide = 9500 * gauss(hd, 8.5) * gauss(vd - up + 0.3, vd > up ? 2.1 : 2.8);
  const near = 1500 * gauss(hd, 20) * gauss(vd + 4, vd > -4 ? 4 : 5.5);
  const spill = 260 * gauss(hd, 34) * gauss(vd + 4, 13);
  return (hot + wide + near + spill) * ribs(hd, 9.6) * lensLimit(hd, vd - DIP_DEG);
}

function decode(u: number, k: number): number {
  const s = Math.min(0.9995, Math.max(-0.9995, u * 2 - 1));
  return (s * k) / (1 - Math.abs(s));
}

/** Interleaved [low, high, side spill, 0] candela, row 0 = lowest v. */
export function buildPattern(width = PATTERN_WIDTH, height = PATTERN_HEIGHT): Float32Array {
  const out = new Float32Array(width * height * 4);
  let o = 0;
  for (let j = 0; j < height; j++) {
    const v = decode((j + 0.5) / height, PATTERN_K_V);
    for (let i = 0; i < width; i++) {
      const h = decode((i + 0.5) / width, PATTERN_K_H);
      out[o++] = lowBeamCandela(h, v);
      out[o++] = highBeamCandela(h, v);
      out[o++] = sideSpillCandela(h, v);
      out[o++] = 0;
    }
  }
  return out;
}
