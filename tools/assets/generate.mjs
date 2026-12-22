/**
 * Makes the procedural textures in public/assets/textures/generated/ and lists them in the manifest:
 * single images under `generated`, full surfaces (colour, normal, occlusion/roughness/metal) under
 * `textures`, where loadPBR() finds them like any downloaded one.
 *   node tools/assets/generate.mjs            all of them
 *   node tools/assets/generate.mjs <id> ...   only these
 * Deterministic: the same seeds give the same files. Every image tiles in both directions.
 * Image rows run downwards; normals are OpenGL style (green = up in the image), like the _nor_gl_ maps.
 * Owner: textures.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { measureAlbedo } from './albedo.mjs';
import { PUBLIC, readManifest, writeManifest } from './manifest.mjs';

// ---------------------------------------------------------------- helpers

/** mulberry32 */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const mod = (a, n) => ((a % n) + n) % n;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const over = (a, b) => 1 - (1 - a) * (1 - b);

/** Periodic gradient noise on [0,1)², `period` cells across. Roughly -0.7..0.7. */
function gradientNoise(periodX, periodY, seed) {
  const r = rng(seed);
  const gx = new Float32Array(periodX * periodY);
  const gy = new Float32Array(periodX * periodY);
  for (let i = 0; i < gx.length; i++) {
    const a = r() * Math.PI * 2;
    gx[i] = Math.cos(a);
    gy[i] = Math.sin(a);
  }
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  return (u, v) => {
    const x = mod(u, 1) * periodX;
    const y = mod(v, 1) * periodY;
    const x0 = Math.floor(x) % periodX;
    const y0 = Math.floor(y) % periodY;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const x1 = (x0 + 1) % periodX;
    const y1 = (y0 + 1) % periodY;
    const d = (ix, iy, dx, dy) => gx[iy * periodX + ix] * dx + gy[iy * periodX + ix] * dy;
    const wx = fade(fx);
    const wy = fade(fy);
    const a = d(x0, y0, fx, fy) * (1 - wx) + d(x1, y0, fx - 1, fy) * wx;
    const b = d(x0, y1, fx, fy - 1) * (1 - wx) + d(x1, y1, fx - 1, fy - 1) * wx;
    return a * (1 - wy) + b * wy;
  };
}

/** Sum of octaves, each one a separate periodic noise. */
function fbm(period, octaves, seed, gain = 0.5, stretchY = 1) {
  const layers = [];
  for (let o = 0; o < octaves; o++) {
    const p = period * 2 ** o;
    layers.push([gradientNoise(p, Math.max(1, Math.round(p / stretchY)), seed + o * 101), gain ** o]);
  }
  return (u, v) => {
    let s = 0;
    for (const [n, w] of layers) s += w * n(u, v);
    return s;
  };
}

function field(size, fn) {
  const f = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) f[y * size + x] = fn((x + 0.5) / size, (y + 0.5) / size);
  return f;
}

/** Replaces each value by its rank, 0..1: afterwards `f > t` covers exactly (1 - t) of the area. */
function equalise(f) {
  const order = Uint32Array.from(f.keys()).sort((a, b) => f[a] - f[b]);
  const out = new Float32Array(f.length);
  order.forEach((i, rank) => (out[i] = rank / (f.length - 1)));
  return out;
}

const packRGB = (size, r, g, b) => {
  const out = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    out[i * 3] = Math.round(clamp01(r[i]) * 255);
    out[i * 3 + 1] = Math.round(clamp01(g[i]) * 255);
    out[i * 3 + 2] = Math.round(clamp01(b[i]) * 255);
  }
  return out;
};

/** Normals from a tileable height field measured in pixels. */
function normalsFromHeight(size, h) {
  const out = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h[y * size + mod(x + 1, size)] - h[y * size + mod(x - 1, size)]) / 2;
      const down = (h[mod(y + 1, size) * size + x] - h[mod(y - 1, size) * size + x]) / 2;
      const nx = -dx;
      const ny = down; // rows run down, green points up
      const l = 1 / Math.hypot(nx, ny, 1);
      const i = (y * size + x) * 3;
      out[i] = Math.round((nx * l * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round((ny * l * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round((l * 0.5 + 0.5) * 255);
    }
  }
  return out;
}

// ---------------------------------------------------------------- blue noise (void and cluster)

function blueNoise(size, seed) {
  const N = size * size;
  const R = 9;
  const SIGMA = 1.9;
  const kernel = [];
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) kernel.push([x, y, Math.exp(-(x * x + y * y) / (2 * SIGMA * SIGMA))]);
  const energy = new Float64Array(N);
  const on = new Uint8Array(N);
  const splat = (i, sign) => {
    const px = i % size;
    const py = (i / size) | 0;
    for (const [x, y, w] of kernel) energy[mod(py + y, size) * size + mod(px + x, size)] += sign * w;
  };
  const set = (i, v) => {
    on[i] = v;
    splat(i, v ? 1 : -1);
  };
  const tightest = () => {
    let best = -1;
    for (let i = 0; i < N; i++) if (on[i] && (best < 0 || energy[i] > energy[best])) best = i;
    return best;
  };
  const emptiest = () => {
    let best = -1;
    for (let i = 0; i < N; i++) if (!on[i] && (best < 0 || energy[i] < energy[best])) best = i;
    return best;
  };

  const r = rng(seed);
  const start = Math.floor(N / 10);
  for (let k = 0; k < start; ) {
    const i = Math.floor(r() * N);
    if (!on[i]) {
      set(i, 1);
      k++;
    }
  }
  for (;;) {
    const a = tightest();
    set(a, 0);
    const b = emptiest();
    set(b, 1);
    if (a === b) break;
  }

  const rank = new Uint32Array(N);
  const keepOn = on.slice();
  const keepEnergy = energy.slice();
  for (let k = start - 1; k >= 0; k--) {
    const i = tightest();
    set(i, 0);
    rank[i] = k;
  }
  on.set(keepOn);
  energy.set(keepEnergy);
  for (let k = start; k < N; k++) {
    const i = emptiest();
    set(i, 1);
    rank[i] = k;
  }
  return Float32Array.from(rank, (k) => Math.floor((k * 256) / N) / 255);
}

/** Power in the lowest eighth of the spectrum relative to white noise with the same variance. Below 0.1 is good. */
function lowFrequencyPower(f, size) {
  const mean = f.reduce((a, b) => a + b, 0) / f.length;
  let variance = 0;
  for (const v of f) variance += (v - mean) ** 2;
  variance /= f.length;
  const limit = size / 16;
  let power = 0;
  let count = 0;
  for (let ky = -limit; ky <= limit; ky++) {
    for (let kx = -limit; kx <= limit; kx++) {
      if ((kx === 0 && ky === 0) || Math.hypot(kx, ky) > limit) continue;
      let re = 0;
      let im = 0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const a = (-2 * Math.PI * (kx * x + ky * y)) / size;
          const v = f[y * size + x] - mean;
          re += v * Math.cos(a);
          im += v * Math.sin(a);
        }
      }
      power += (re * re + im * im) / f.length;
      count++;
    }
  }
  return power / count / variance;
}

// ---------------------------------------------------------------- the images

const IMAGES = {
  blue_noise: {
    size: 128,
    kind: 'noise',
    channels: { r: 'blue noise', g: 'blue noise, independent', b: 'blue noise, independent' },
    note: 'Uniform 0..1 values, void-and-cluster. Sample with nearest filtering at 1 texel per pixel; offset per frame for temporal use.',
    make(size) {
      const ch = [1, 2, 3].map((s) => blueNoise(size, s * 7919));
      console.log(`      low-frequency power against white noise: ${ch.map((c) => lowFrequencyPower(c, size).toFixed(4)).join(' ')}`);
      return packRGB(size, ...ch);
    },
  },

  variation: {
    size: 512,
    kind: 'data',
    channels: { r: 'broad patches', g: 'medium patches', b: 'streaky patches, stretched along V' },
    note: 'Each channel has a flat histogram: "value > t" covers exactly 1 - t of the area. For breaking up tiling, puddle placement, colour drift. Stretch over 20 to 60 m.',
    make(size) {
      // Gentle, smooth warp only: a strong one draws the noise out into hair.
      const warpX = fbm(2, 1, 11);
      const warpY = fbm(2, 1, 23);
      const broad = fbm(3, 6, 31, 0.5);
      const medium = fbm(9, 5, 47, 0.55);
      const streaky = fbm(16, 4, 61, 0.5, 5);
      const r = field(size, (u, v) => broad(u + 0.08 * warpX(u, v), v + 0.08 * warpY(u, v)));
      const g = field(size, (u, v) => medium(u + 0.05 * warpY(u, v), v + 0.05 * warpX(u, v)));
      const b = field(size, (u, v) => streaky(u + 0.03 * warpX(u, v), v));
      return packRGB(size, equalise(r), equalise(g), equalise(b));
    },
  },

  wall_grime: {
    size: 1024,
    kind: 'data',
    sizeM: [4, 4],
    channels: { r: 'drip streaks running down', g: 'cloudy grime', b: 'fine speckle and pits' },
    note: '0 clean, 1 dirty. Streaks run down the image, so keep V up on walls. No top-to-bottom gradient is baked in (it tiles vertically): add damp near the ground in the shader.',
    make(size) {
      const r = rng(5003);
      const streaks = new Float32Array(size * size);
      const wander = fbm(6, 3, 71);
      const breakup = fbm(24, 4, 83, 0.6, 4);
      const run = (x0, y0, len, w0, strength, bend) => {
        const phase = r();
        for (let j = 0; j < len; j++) {
          const t = j / len;
          const y = mod(Math.floor(y0 + j), size);
          const cx = x0 + bend * wander(phase, (y0 + j) / size / 2) * t;
          const w = w0 * (1 - 0.6 * t);
          const along = smooth(0, 0.14, t) * (1 - t) ** 1.2;
          for (let i = Math.floor(cx - 3 * w); i <= cx + 3 * w; i++) {
            const d = (i + 0.5 - cx) / w;
            const x = mod(i, size);
            const n = clamp01(0.7 + 1.1 * breakup((x + 0.5) / size, (y + 0.5) / size));
            const p = y * size + x;
            streaks[p] = over(streaks[p], clamp01(strength * along * Math.exp(-0.5 * d * d) * n));
          }
        }
      };
      // Broad stains are bundles of thin runs that start at slightly different heights, plus a soft veil.
      for (let k = 0; k < 26; k++) {
        const x0 = r() * size;
        const y0 = r() * size;
        const spread = 10 + 34 * r();
        const len = (0.3 + 0.55 * r()) * size;
        const strength = 0.25 + 0.45 * r();
        const threads = 8 + Math.floor(spread * 0.7);
        for (let j = 0; j < threads; j++) {
          const off = (r() + r() + r() - 1.5) / 1.5;
          const edge = 1 - Math.abs(off);
          run(x0 + off * spread, y0 + (r() * 0.16 + (1 - edge) * 0.1) * size, len * (0.35 + 0.65 * r() * (0.4 + 0.6 * edge)), 1 + 3.4 * r(), strength * (0.35 + 0.65 * r()), 14);
        }
        for (let j = 0; j < 4; j++) run(x0 + (r() - 0.5) * spread, y0 + 0.1 * r() * size, len * (0.6 + 0.4 * r()), spread * (0.25 + 0.2 * r()), strength * 0.18, 10);
      }
      for (let k = 0; k < 170; k++) run(r() * size, r() * size, (0.05 + 0.32 * r() ** 2) * size, 1 + 1.8 * r(), 0.15 + 0.45 * r(), 18);
      const cloud = fbm(4, 7, 97, 0.58);
      const cloudWarp = fbm(3, 1, 103);
      const grime = equalise(field(size, (u, v) => cloud(u + 0.05 * cloudWarp(u, v), v + 0.05 * cloudWarp(v, u))));
      for (let i = 0; i < grime.length; i++) grime[i] = grime[i] ** 1.8;
      const fine = equalise(field(size, fbm(128, 3, 109, 0.7)));
      const where = equalise(field(size, fbm(8, 3, 113)));
      for (let i = 0; i < fine.length; i++) fine[i] = smooth(0.97 - 0.22 * where[i], 1, fine[i]);
      return packRGB(size, streaks, grime, fine);
    },
  },

  droplets_normal: {
    size: 1024,
    kind: 'normal',
    sizeM: [0.25, 0.25],
    channels: { rgb: 'tangent-space normal, OpenGL style' },
    note: 'Sitting water drops, 1 to 11 mm wide, on flat glass. Flat (128,128,255) where there is no water, so 1 - normal.z works as a mask.',
    make(size) {
      const S = 2;
      const n = size * S;
      const r = rng(9001);
      const h = new Float32Array(n * n);
      const placed = [];
      const CELL = 64 * S;
      const cells = Math.ceil(n / CELL);
      const grid = Array.from({ length: cells * cells }, () => []);
      const delta = (a, b) => {
        const d = Math.abs(a - b);
        return Math.min(d, n - d);
      };
      const fits = (x, y, rad, gap) => {
        const cx = Math.floor(x / CELL);
        const cy = Math.floor(y / CELL);
        for (let j = -2; j <= 2; j++) {
          for (let i = -2; i <= 2; i++) {
            for (const d of grid[mod(cy + j, cells) * cells + mod(cx + i, cells)]) {
              if (Math.hypot(delta(x, d.x), delta(y, d.y)) < (rad + d.rad) * gap) return false;
            }
          }
        }
        return true;
      };
      // Large drops first; small ones then fill the gaps, as they do on real glass.
      const classes = [
        [34, 16, 23, 1.15],
        [230, 8, 15, 1.12],
        [1100, 4, 8, 1.1],
        [5200, 1.8, 4, 1.1],
      ];
      for (const [count, lo, hi, gap] of classes) {
        for (let k = 0, tries = 0; k < count && tries < count * 30; tries++) {
          const rad = (lo + (hi - lo) * r() ** 1.6) * S;
          const x = r() * n;
          const y = r() * n;
          if (!fits(x, y, rad, gap)) continue;
          const d = { x, y, rad };
          grid[Math.floor(y / CELL) * cells + Math.floor(x / CELL)].push(d);
          placed.push(d);
          k++;
        }
      }
      for (const d of placed) {
        const wobble = clamp01((d.rad / S - 3) / 15) * 0.17;
        const p = [r(), r(), r()].map((v) => v * Math.PI * 2);
        const a = [r(), r() * 0.7, r() * 0.35].map((v) => v * wobble);
        const contact = ((34 + 20 * r()) * Math.PI) / 180;
        const sphere = 1 / Math.sin(contact);
        const base = sphere * Math.cos(contact);
        const reach = Math.ceil(d.rad * 1.4);
        for (let j = -reach; j <= reach; j++) {
          for (let i = -reach; i <= reach; i++) {
            const phi = Math.atan2(j, i);
            const edge = d.rad * (1 + a[0] * Math.cos(2 * phi + p[0]) + a[1] * Math.cos(3 * phi + p[1]) + a[2] * Math.cos(5 * phi + p[2]));
            const q = Math.hypot(i, j) / edge;
            if (q >= 1) continue;
            const z = (Math.sqrt(sphere * sphere - q * q) - base) * d.rad;
            const at = mod(Math.floor(d.y) + j, n) * n + mod(Math.floor(d.x) + i, n);
            if (z > h[at]) h[at] = z;
          }
        }
      }
      const small = new Float32Array(size * size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          let s = 0;
          for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) s += h[(y * S + j) * n + x * S + i];
          small[y * size + x] = s / (S * S * S);
        }
      }
      let wet = 0;
      for (const v of small) if (v > 0) wet++;
      console.log(`      ${placed.length} drops, ${((100 * wet) / small.length).toFixed(1)} % of the glass covered`);
      return normalsFromHeight(size, small);
    },
  },

  ripples_normal: {
    size: 512,
    kind: 'normal',
    sizeM: [1, 1],
    channels: { rgb: 'tangent-space normal, OpenGL style' },
    note: 'Water surface agitated by rain and light wind. Scroll two copies at different scales and directions; scale the strength with rain. Keep it for puddles near the camera.',
    make(size) {
      const r = rng(4111);
      const h = new Float32Array(size * size);
      // Expanding rings left by drops at different ages.
      for (let k = 0; k < 170; k++) {
        const cx = r() * size;
        const cy = r() * size;
        const radius = 6 + 52 * r();
        const width = 4 + radius * 0.16;
        const wave = 7 + 5 * r();
        const amp = (0.55 * (1 - radius / 75)) / Math.sqrt(1 + radius / 12);
        const reach = Math.ceil(radius + 3 * width);
        for (let j = -reach; j <= reach; j++) {
          for (let i = -reach; i <= reach; i++) {
            const d = Math.hypot(i, j) - radius;
            if (Math.abs(d) > 3 * width) continue;
            const v = amp * Math.exp(-0.5 * (d / width) ** 2) * Math.cos((2 * Math.PI * d) / wave);
            h[mod(Math.floor(cy) + j, size) * size + mod(Math.floor(cx) + i, size)] += v;
          }
        }
      }
      // Wind ripples: plane waves with whole-number wave vectors, so they tile exactly.
      const waves = [];
      for (let k = 0; k < 46; k++) {
        const angle = 0.5 + (r() + r() + r() - 1.5) * 1.5;
        const f = 9 + 34 * r() ** 1.3;
        const kx = Math.round(Math.cos(angle) * f);
        const ky = Math.round(Math.sin(angle) * f);
        const len = Math.hypot(kx, ky) || 1;
        waves.push([kx, ky, r() * Math.PI * 2, 1.05 / len]);
      }
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          let s = 0;
          for (const [kx, ky, p, a] of waves) s += a * Math.sin((2 * Math.PI * (kx * x + ky * y)) / size + p);
          h[y * size + x] += s;
        }
      }
      return normalsFromHeight(size, h);
    },
  },
};

// ---------------------------------------------------------------- full surfaces

const toSRGB = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const meanOf = (f) => f.reduce((a, b) => a + b, 0) / f.length;

/**
 * Hot-dip galvanised sheet. Zinc freezes in crystals ("spangle"): each is a flat patch with its own
 * brightness, gloss and slight tilt, feathered inside and with an uneven edge, so under a moving lamp
 * they light up one by one. Over that lie a dull weathered bloom and faint streaks along the sheet.
 * Rust, dirt, joints and bolts are left out on purpose: they belong to places on the rail, not to the metal.
 */
function galvanised(size) {
  const S = 2; // drawn at twice the size, then averaged
  const n = size * S;
  const r = rng(6007);
  const spread = () => r() + r() - 1; // -1..1, mostly small

  // Crystal seeds on a jittered grid with some cells empty and some holding two, for uneven sizes.
  const CELLS = 72; // about 14 mm across on the 1 m tile
  const seeds = Array.from({ length: CELLS * CELLS }, (_, c) => {
    const roll = r();
    return Array.from({ length: roll < 0.2 ? 0 : roll < 0.85 ? 1 : 2 }, () => ({
      x: (c % CELLS) + r(),
      y: Math.floor(c / CELLS) + r(),
      angle: r() * Math.PI * 2,
      tone: spread(),
      gloss: spread(),
      tiltX: 0.075 * spread(),
      tiltY: 0.075 * spread(),
    }));
  });

  const warpX = field(n, fbm(90, 3, 601, 0.7));
  const warpY = field(n, fbm(90, 3, 641, 0.7));
  const bloom = equalise(field(n, fbm(11, 5, 683, 0.62)));
  const lines = fbm(40, 4, 727, 0.6, 14);
  const streak = equalise(field(n, (u, v) => lines(v, u))); // swapped: long along U, the length of the rail
  const peel = field(n, fbm(34, 2, 769, 0.5));

  const lum = new Float32Array(n * n);
  const rough = new Float32Array(n * n);
  const occlusion = new Float32Array(n * n);
  const height = new Float32Array(n * n);
  const tiltX = new Float32Array(n * n);
  const tiltY = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const px = ((x + 0.5) / n) * CELLS + 0.3 * warpX[i];
      const py = ((y + 0.5) / n) * CELLS + 0.3 * warpY[i];
      const cx = Math.floor(px);
      const cy = Math.floor(py);
      let d1 = Infinity;
      let d2 = Infinity;
      let crystal;
      let dx = 0;
      let dy = 0;
      for (let j = cy - 2; j <= cy + 2; j++) {
        for (let k = cx - 2; k <= cx + 2; k++) {
          const wrapX = k - mod(k, CELLS);
          const wrapY = j - mod(j, CELLS);
          for (const s of seeds[mod(j, CELLS) * CELLS + mod(k, CELLS)]) {
            const ex = px - s.x - wrapX;
            const ey = py - s.y - wrapY;
            const d = Math.sqrt(ex * ex + ey * ey);
            if (d < d1) {
              d2 = d1;
              d1 = d;
              crystal = s;
              dx = ex;
              dy = ey;
            } else if (d < d2) d2 = d;
          }
        }
      }
      const seam = 1 - smooth(0, 0.1, d2 - d1);
      // Zinc grows six arms from the seed, with barbs at 60 degrees to each arm.
      const sector = Math.round((Math.atan2(dy, dx) - crystal.angle) / (Math.PI / 3));
      const across = crystal.angle + (sector + 1) * (Math.PI / 3);
      const barb = Math.sin(2 * Math.PI * 3.1 * (dx * Math.cos(across) + dy * Math.sin(across))) * (1 - seam);
      const dull = smooth(0.1, 1.2, bloom[i]); // weathered: the crystals fade, the surface turns matt
      const line = streak[i] - 0.5;
      lum[i] = 1 + (0.19 * crystal.tone + 0.05 * barb) * (1 - 0.55 * dull) - 0.03 * seam + 0.05 * (dull - 0.4) + 0.05 * line;
      rough[i] = 0.4 + (0.13 * crystal.gloss + 0.015 * barb) * (1 - 0.6 * dull) + 0.03 * seam + 0.09 * dull + 0.025 * line;
      occlusion[i] = 1 - 0.06 * seam;
      height[i] = S * (0.05 * barb * (1 - 0.6 * dull) - 0.06 * seam + 0.5 * peel[i]);
      tiltX[i] = crystal.tiltX * (1 - 0.5 * dull);
      tiltY[i] = crystal.tiltY * (1 - 0.5 * dull);
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      tiltX[i] -= (height[y * n + mod(x + 1, n)] - height[y * n + mod(x - 1, n)]) / 2;
      tiltY[i] += (height[mod(y + 1, n) * n + x] - height[mod(y - 1, n) * n + x]) / 2; // rows run down
    }
  }

  const shrink = (f) => {
    const out = new Float32Array(size * size);
    for (let i = 0; i < f.length; i++) out[Math.floor(i / n / S) * size + Math.floor((i % n) / S)] += f[i] / (S * S);
    return out;
  };
  const [l, g, ao, nx, ny, matt] = [lum, rough, occlusion, tiltX, tiltY, bloom].map(shrink);
  const scale = 0.55 / meanOf(l); // reflectance the visual spec asks for
  const shift = 0.45 - meanOf(g); // and roughness
  const leanX = meanOf(nx);
  const leanY = meanOf(ny);
  // Bare zinc is faintly blue, the bloom on it a little less so. Both have luminance 1.
  const bare = [0.98, 1.003, 1.03];
  const colour = [0, 1, 2].map((k) => l.map((v, i) => toSRGB(clamp01(v * scale * (bare[k] + 0.5 * (1 - bare[k]) * smooth(0.1, 1.2, matt[i]))))));
  const normal = [new Float32Array(l.length), new Float32Array(l.length), new Float32Array(l.length)];
  for (let i = 0; i < l.length; i++) {
    const a = nx[i] - leanX;
    const b = ny[i] - leanY;
    const len = 1 / Math.hypot(a, b, 1);
    [a, b, 1].forEach((v, k) => (normal[k][i] = v * len * 0.5 + 0.5));
  }
  return {
    diff: packRGB(size, ...colour),
    nor_gl: packRGB(size, ...normal),
    arm: packRGB(size, ao, g.map((v) => v + shift), new Float32Array(l.length).fill(1)),
  };
}

const SURFACES = {
  galvanised_steel: {
    size: 1024,
    res: '1k',
    role: 'guard-rail',
    sizeM: [1, 1],
    files: { diff: 'galvanised_steel_diff_1k', nor_gl: 'galvanised_steel_nor_gl_1k', arm: 'galvanised_steel_arm_1k' },
    note: 'Dull grey zinc with crystal pattern (spangle, about 14 mm) and faint streaks along U: keep U along the rail. Metal channel 1, roughness 0.45 on average. Clean metal only: add rust, dirt, joints and bolts in the material.',
    make: galvanised,
  },
};

// ---------------------------------------------------------------- run

const CREDIT = {
  source: 'tools/assets/generate.mjs',
  authors: ['Night Pass project'],
  licence: 'original work of this project, no third-party material',
};

/** Writes one square RGB image and returns its manifest record. */
async function save(name, size, pixels) {
  const png = await sharp(pixels, { raw: { width: size, height: size, channels: 3 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
  const file = `generated/${name}.png`;
  await writeFile(path.join(PUBLIC, file), png);
  return { png, record: { file, bytes: png.length, md5: createHash('md5').update(png).digest('hex'), width: size, height: size } };
}

const only = process.argv.slice(2);
const unknown = only.filter((id) => !IMAGES[id] && !SURFACES[id]);
if (unknown.length) throw new Error(`no such generated texture: ${unknown.join(', ')}`);

const dir = path.join(PUBLIC, 'generated');
await mkdir(dir, { recursive: true });
for (const [id, spec] of Object.entries(IMAGES)) {
  if (only.length && !only.includes(id)) continue;
  const t0 = performance.now();
  const { size, make, ...info } = spec;
  const { png, record } = await save(id, size, make(size));
  // Read again before each write: the fetch script edits the same file.
  const manifest = await readManifest();
  manifest.generated[id] = { ...record, tileable: true, ...info, ...CREDIT };
  await writeManifest(manifest);
  console.log(`ok    ${id}  ${size}x${size}  ${(png.length / 1024).toFixed(0)} KB  ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
for (const [id, { size, files, make, note, ...info }] of Object.entries(SURFACES)) {
  if (only.length && !only.includes(id)) continue;
  const t0 = performance.now();
  const pixels = make(size);
  const maps = {};
  let albedo;
  for (const [suffix, name] of Object.entries(files)) {
    const { png, record } = await save(name, size, pixels[suffix]);
    maps[suffix] = record;
    if (suffix === 'diff') albedo = await measureAlbedo(png, info.role);
  }
  const manifest = await readManifest();
  manifest.textures[id] = { role: info.role, res: info.res, sizeM: info.sizeM, maps, albedo, note, ...CREDIT };
  await writeManifest(manifest);
  const kb = Object.values(maps).reduce((a, m) => a + m.bytes, 0) / 1024;
  console.log(`ok    ${id}  3 x ${size}x${size}  ${kb.toFixed(0)} KB  ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
