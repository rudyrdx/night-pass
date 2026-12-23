/**
 * Textures the road shaders read. All are built once at load:
 *
 * detail  2048² RGBA8  R,G = surface slope along +u / +v (0.5 = flat),
 *                      B = aggregate brightness with the large blotches removed,
 *                      A = slope² (so mips keep the variance that filtering hides:
 *                          distant roughness = A - (R² + G²), LEAN style).
 * gravel  1024² RGBA8  same layout as detail, 2 m of loose stones.
 * noise    512² RGBA8  R,G = slope of a smooth height field, B,A = two fbm fields.
 * cracks  1024x4096    R = cracks, G = tar bands, B = crazing. Covers 4 m x 20 m in (d, s).
 * ripples  256² RGBA8  R = ring profile, G,B = direction from the drop, A = phase.
 */
import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RGBAFormat,
  RepeatWrapping,
  UnsignedByteType,
  type Texture,
} from 'three/webgpu';
import { download } from '../core/net';

export interface RoadTextures {
  detail: Texture;
  gravel: Texture;
  noise: Texture;
  cracks: Texture;
  ripples: Texture;
  /** True when the photographic asphalt was found, false for the procedural stand-in. */
  photographic: boolean;
  bytes: number;
}

/** Metres covered by the crack map: across, along. */
export const CRACK_SPAN = [4, 20] as const;
/** slope² is stored multiplied by this. */
export const SLOPE2_SCALE = 3;

export function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dataTexture(data: Uint8Array | Uint8ClampedArray, w: number, h: number, anisotropy: number): DataTexture {
  const t = new DataTexture(data as Uint8Array<ArrayBuffer>, w, h, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = anisotropy;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

async function loadPixels(url: string, size: number): Promise<Uint8ClampedArray | null> {
  try {
    const res = await download(url);
    if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return null;
    const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = new OffscreenCanvas(size, size);
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(bmp, 0, 0, size, size);
    bmp.close();
    return g.getImageData(0, 0, size, size).data;
  } catch {
    return null;
  }
}

/** Box-average a single channel down by `f`, then blur it once, wrapping. */
function shrink(src: Float32Array, size: number, f: number): { data: Float32Array; size: number } {
  const n = size / f;
  const out = new Float32Array(n * n);
  for (let y = 0; y < size; y++) {
    const oy = ((y / f) | 0) * n;
    for (let x = 0; x < size; x++) out[oy + ((x / f) | 0)]! += src[y * size + x]!;
  }
  const k = 1 / (f * f);
  for (let i = 0; i < out.length; i++) out[i]! *= k;
  return { data: out, size: n };
}

function sampleWrap(img: { data: Float32Array; size: number }, u: number, v: number): number {
  const n = img.size;
  const x = u * n - 0.5;
  const y = v * n - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const xa = ((x0 % n) + n) % n;
  const xb = (xa + 1) % n;
  const ya = (((y0 % n) + n) % n) * n;
  const yb = ((((y0 + 1) % n) + n) % n) * n;
  const d = img.data;
  return (d[ya + xa]! * (1 - fx) + d[ya + xb]! * fx) * (1 - fy) + (d[yb + xa]! * (1 - fx) + d[yb + xb]! * fx) * fy;
}

function packDetail(diff: Uint8ClampedArray, nor: Uint8ClampedArray, size: number, heal: boolean): Uint8Array {
  const n = size * size;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = (diff[i * 4]! * 0.3 + diff[i * 4 + 1]! * 0.59 + diff[i * 4 + 2]! * 0.11) / 255;

  // The photo has long cracks. Repeated every few metres they are what gives a
  // tiled road away, so find them (dark at a 6 cm scale) and heal them with a
  // clean part of the same photo. Cracks are placed separately, once each.
  const mid = shrink(lum, size, 16);
  const low = shrink(lum, size, 128);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += lum[i]!;
  mean /= n;
  const mSize = 256;
  const mask = new Float32Array(mSize * mSize);
  for (let y = 0; y < mSize; y++) {
    for (let x = 0; x < mSize; x++) {
      const u = (x + 0.5) / mSize;
      const v = (y + 0.5) / mSize;
      const dark = sampleWrap(low, u, v) - sampleWrap(mid, u, v);
      mask[y * mSize + x] = heal ? Math.min(1, Math.max(0, (dark - 0.018) / 0.03)) : 0;
    }
  }
  const dil = { data: new Float32Array(mSize * mSize), size: mSize };
  for (let y = 0; y < mSize; y++) {
    for (let x = 0; x < mSize; x++) {
      let m = 0;
      for (let j = -3; j <= 3; j++)
        for (let i = -3; i <= 3; i++) {
          const k = mask[((y + j + mSize) % mSize) * mSize + ((x + i + mSize) % mSize)]! * (1 - Math.hypot(i, j) / 5);
          if (k > m) m = k;
        }
      dil.data[y * mSize + x] = Math.min(1, m * 1.8);
    }
  }
  // Pick the shift that lands crack pixels on the cleanest ground.
  let best = Infinity;
  let sx = 0;
  let sy = 0;
  const rnd = mulberry(7);
  for (let t = 0; t < (heal ? 60 : 0); t++) {
    const ax = Math.floor(rnd() * mSize);
    const ay = Math.floor(rnd() * mSize);
    let cost = 0;
    for (let y = 0; y < mSize; y += 2)
      for (let x = 0; x < mSize; x += 2) {
        const m = dil.data[y * mSize + x]!;
        if (m > 0) cost += m * dil.data[((y + ay) % mSize) * mSize + ((x + ax) % mSize)]!;
      }
    if (cost < best) {
      best = cost;
      sx = Math.round((ax / mSize) * size);
      sy = Math.round((ay / mSize) * size);
    }
  }

  const out = new Uint8Array(n * 4);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    const yb = ((y + sy) % size) * size;
    const vb = (((y + sy) % size) + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const u = (x + 0.5) / size;
      const m = sampleWrap(dil, u, v);
      let l = lum[i]! - sampleWrap(low, u, v);
      let nx = (nor[i * 4]! - 128) / 127;
      let ny = (nor[i * 4 + 1]! - 128) / 127;
      if (m > 0.004) {
        const xb = (x + sx) % size;
        const j = yb + xb;
        l = l * (1 - m) + (lum[j]! - sampleWrap(low, (xb + 0.5) / size, vb)) * m;
        nx = nx * (1 - m) + ((nor[j * 4]! - 128) / 127) * m;
        ny = ny * (1 - m) + ((nor[j * 4 + 1]! - 128) / 127) * m;
      }
      const nz = Math.sqrt(Math.max(0.05, 1 - nx * nx - ny * ny));
      // Green points up in the photo, rows run down: flip so G is slope along +v.
      const gx = Math.max(-1, Math.min(1, nx / nz));
      const gy = Math.max(-1, Math.min(1, -ny / nz));
      const o = i * 4;
      out[o] = Math.round(gx * 127 + 128);
      out[o + 1] = Math.round(gy * 127 + 128);
      out[o + 2] = Math.max(0, Math.min(255, Math.round((l * 1.35 + 0.36) * 255)));
      out[o + 3] = Math.min(255, Math.round((gx * gx + gy * gy) * SLOPE2_SCALE * 255));
    }
  }
  return out;
}

/** Stones in a binder, for when no photo is available. */
function proceduralDetail(size: number): Uint8Array {
  const cells = 128;
  const rnd = mulberry(11);
  const px = new Float32Array(cells * cells);
  const py = new Float32Array(cells * cells);
  const ph = new Float32Array(cells * cells);
  for (let i = 0; i < px.length; i++) {
    px[i] = rnd();
    py[i] = rnd();
    ph[i] = rnd();
  }
  const h = new Float32Array(size * size);
  const c = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const gy = (y / size) * cells;
    const cy = Math.floor(gy);
    for (let x = 0; x < size; x++) {
      const gx = (x / size) * cells;
      const cx = Math.floor(gx);
      let d1 = 9;
      let d2 = 9;
      let id = 0;
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const k = ((cy + j + cells) % cells) * cells + ((cx + i + cells) % cells);
          const dx = cx + i + px[k]! - gx;
          const dy = cy + j + py[k]! - gy;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < d1) {
            d2 = d1;
            d1 = d;
            id = k;
          } else if (d < d2) d2 = d;
        }
      const e = Math.min(1, (d2 - d1) * 2.2);
      h[y * size + x] = e * (0.4 + 0.6 * ph[id]!);
      c[y * size + x] = 0.16 + e * (0.12 + 0.5 * ph[id]! * ph[id]!);
    }
  }
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const gx = (h[y * size + ((x + size - 1) % size)]! - h[y * size + ((x + 1) % size)]!) * 0.7;
      const gy = (h[((y + size - 1) % size) * size + x]! - h[((y + 1) % size) * size + x]!) * 0.7;
      const o = (y * size + x) * 4;
      out[o] = Math.round(Math.max(-1, Math.min(1, gx)) * 127 + 128);
      out[o + 1] = Math.round(Math.max(-1, Math.min(1, gy)) * 127 + 128);
      out[o + 2] = Math.round(Math.min(1, c[y * size + x]!) * 255);
      out[o + 3] = Math.min(255, Math.round((gx * gx + gy * gy) * SLOPE2_SCALE * 255));
    }
  return out;
}

// ---------------------------------------------------------------------------
// Noise
// ---------------------------------------------------------------------------

function periodicFbm(size: number, base: number, octaves: number, gain: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  const rnd = mulberry(seed);
  let amp = 1;
  let freq = base;
  for (let o = 0; o < octaves; o++) {
    const gx = new Float32Array(freq * freq);
    const gy = new Float32Array(freq * freq);
    for (let i = 0; i < gx.length; i++) {
      const a = rnd() * Math.PI * 2;
      gx[i] = Math.cos(a);
      gy[i] = Math.sin(a);
    }
    for (let y = 0; y < size; y++) {
      const fy = ((y + 0.5) / size) * freq;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const wy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
      const r0 = (y0 % freq) * freq;
      const r1 = ((y0 + 1) % freq) * freq;
      for (let x = 0; x < size; x++) {
        const fx = ((x + 0.5) / size) * freq;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const wx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
        const c0 = x0 % freq;
        const c1 = (x0 + 1) % freq;
        const a = gx[r0 + c0]! * tx + gy[r0 + c0]! * ty;
        const b = gx[r0 + c1]! * (tx - 1) + gy[r0 + c1]! * ty;
        const c = gx[r1 + c0]! * tx + gy[r1 + c0]! * (ty - 1);
        const d = gx[r1 + c1]! * (tx - 1) + gy[r1 + c1]! * (ty - 1);
        out[y * size + x]! += amp * ((a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy);
      }
    }
    amp *= gain;
    freq *= 2;
  }
  return out;
}

/** Rescale to 0..1 with mean 0.5, spreading +-2.4 sigma over the range. */
function normalise(f: Float32Array): void {
  let m = 0;
  for (const v of f) m += v;
  m /= f.length;
  let s = 0;
  for (const v of f) s += (v - m) * (v - m);
  s = Math.sqrt(s / f.length);
  for (let i = 0; i < f.length; i++) f[i] = Math.max(0, Math.min(1, 0.5 + (f[i]! - m) / (s * 4.8)));
}

function buildNoise(size: number): Uint8Array {
  const h = periodicFbm(size, 4, 4, 0.42, 21);
  const a = periodicFbm(size, 4, 6, 0.55, 22);
  const b = periodicFbm(size, 4, 6, 0.55, 23);
  normalise(a);
  normalise(b);
  const gx = new Float32Array(size * size);
  const gy = new Float32Array(size * size);
  let rms = 0;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      gx[i] = h[y * size + ((x + size - 1) % size)]! - h[y * size + ((x + 1) % size)]!;
      gy[i] = h[((y + size - 1) % size) * size + x]! - h[((y + 1) % size) * size + x]!;
      rms += gx[i]! * gx[i]! + gy[i]! * gy[i]!;
    }
  rms = Math.sqrt(rms / (2 * size * size));
  const k = 127 / (rms * 3.5);
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = Math.max(0, Math.min(255, Math.round(gx[i]! * k + 128)));
    out[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(gy[i]! * k + 128)));
    out[i * 4 + 2] = Math.round(a[i]! * 255);
    out[i * 4 + 3] = Math.round(b[i]! * 255);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cracks and tar bands
// ---------------------------------------------------------------------------

type Pt = [number, number];

function buildCracks(w: number, h: number): Uint8ClampedArray {
  const rnd = mulberry(5);
  const [SX, SY] = CRACK_SPAN;
  const mx = w / SX; // px per metre across
  const my = h / SY; // px per metre along
  const layer = (): OffscreenCanvasRenderingContext2D => {
    const g = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    return g;
  };
  /** Midpoint displacement: the jagged path a crack takes around the stones. */
  const jag = (p: Pt[], depth: number, rough: number): Pt[] => {
    let q = p;
    for (let k = 0; k < depth; k++) {
      const out: Pt[] = [q[0]!];
      for (let i = 1; i < q.length; i++) {
        const a = q[i - 1]!;
        const b = q[i]!;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const o = (rnd() - 0.5) * l * rough;
        out.push([(a[0] + b[0]) / 2 - ((b[1] - a[1]) / (l + 1e-6)) * o, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / (l + 1e-6)) * o], b);
      }
      q = out;
    }
    return q;
  };
  /** Stroke a path given in metres, wrapped at every edge; width and strength drift along it, ends fade. */
  const stroke = (g: OffscreenCanvasRenderingContext2D, p: Pt[], width: number, alpha: number, vary: number): void => {
    const f1 = 2 + rnd() * 5;
    const f2 = 9 + rnd() * 14;
    const ph = rnd() * 6;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of p) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    for (const ox of [-SX, 0, SX])
      for (const oy of [-SY, 0, SY]) {
        if (x1 + ox < -0.1 || x0 + ox > SX + 0.1 || y1 + oy < -0.1 || y0 + oy > SY + 0.1) continue;
        g.setTransform(mx, 0, 0, my, ox * mx, oy * my);
        for (let i = 1; i < p.length; i++) {
          const t = i / p.length;
          const wob = 1 + vary * (0.6 * Math.sin(t * f1 * 6.28 + ph) + 0.4 * Math.sin(t * f2 * 6.28 + ph * 2));
          const end = Math.min(1, t * 7, (1 - t) * 7 + 0.05);
          g.strokeStyle = `rgba(255,255,255,${Math.min(1, alpha * end * (0.55 + 0.45 * wob)).toFixed(3)})`;
          g.lineWidth = Math.max(0.0025, width * wob * (0.4 + 0.6 * end));
          g.beginPath();
          g.moveTo(p[i - 1]![0], p[i - 1]![1]);
          g.lineTo(p[i]![0], p[i]![1]);
          g.stroke();
        }
      }
    g.setTransform(1, 0, 0, 1, 0, 0);
  };
  const line = (x: number, y: number, dir: number, len: number): Pt[] => {
    const n = Math.max(2, Math.round(len / 0.7));
    const pts: Pt[] = [];
    let a = dir;
    for (let i = 0; i <= n; i++) {
      pts.push([x, y]);
      a += (rnd() - 0.5) * 0.5 + (dir - a) * 0.4;
      x += Math.cos(a) * (len / n);
      y += Math.sin(a) * (len / n);
    }
    return pts;
  };

  const cracks = layer();
  const tar = layer();
  const craze = layer();
  const along = Math.PI / 2;

  // Transverse cracks, some of them sealed.
  for (let i = 0; i < 5; i++) {
    const p = line(rnd() * SX, rnd() * SY, (rnd() - 0.5) * 0.3, 1 + rnd() * 2.6);
    if (i === 0) stroke(tar, jag(p, 3, 0.16), 0.045, 1, 0.4);
    else {
      const j = jag(p, 5, 0.5);
      stroke(cracks, j, 0.006 + rnd() * 0.006, 1, 0.6);
      for (let b = 0; b < 4; b++) {
        const q = j[Math.floor(rnd() * j.length)]!;
        stroke(cracks, jag(line(q[0], q[1], rnd() * 6.28, 0.2 + rnd() * 0.7), 4, 0.55), 0.004, 0.8, 0.5);
      }
    }
  }
  // Long cracks that follow wheel tracks and joints.
  for (let i = 0; i < 6; i++) {
    const p = line(0.3 + rnd() * (SX - 0.6), rnd() * SY, along, 2 + rnd() * 6);
    if (i === 0) stroke(tar, jag(p, 3, 0.14), 0.05, 1, 0.4);
    else stroke(cracks, jag(p, 5, 0.45), 0.005 + rnd() * 0.008, 1, 0.6);
  }
  // Fatigue crazing: polygons 5 to 12 cm across, in worn-out spots.
  for (let k = 0; k < 4; k++) {
    const cx = 0.6 + rnd() * (SX - 1.2);
    const cy = rnd() * SY;
    const rx = 0.25 + rnd() * 0.3;
    const ry = 0.7 + rnd() * 1.5;
    const cell = 0.085;
    const nx = Math.ceil(rx / cell);
    const ny = Math.ceil(ry / cell);
    const node = new Map<string, Pt>();
    const at = (i: number, j: number): Pt => {
      const key = i + ',' + j;
      let p = node.get(key);
      if (!p) {
        p = [cx + (i + (j & 1) * 0.5 + (rnd() - 0.5) * 0.85) * cell, cy + (j + (rnd() - 0.5) * 0.85) * cell];
        node.set(key, p);
      }
      return p;
    };
    for (let j = -ny; j <= ny; j++)
      for (let i = -nx; i <= nx; i++) {
        const e = (i / nx) ** 2 + (j / ny) ** 2;
        if (e > 1 || rnd() < e * 0.8) continue;
        const a = at(i, j);
        for (const b of [at(i + 1, j), at(i, j + 1), at(i - 1 + (j & 1) * 2, j + 1)]) {
          if (rnd() < 0.3) continue;
          stroke(craze, jag([a, b], 3, 0.5), 0.003 + rnd() * 0.003, (0.95 - e * 0.6) * (0.5 + rnd() * 0.5), 0.3);
        }
      }
  }

  const r = cracks.getImageData(0, 0, w, h).data;
  const g = tar.getImageData(0, 0, w, h).data;
  const b = craze.getImageData(0, 0, w, h).data;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    out[i * 4] = r[i * 4]!;
    out[i * 4 + 1] = g[i * 4]!;
    out[i * 4 + 2] = b[i * 4]!;
    out[i * 4 + 3] = 255;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rain ripples
// ---------------------------------------------------------------------------

/** Non-overlapping discs; the shader animates one expanding ring group in each. */
function buildRipples(size: number): Uint8Array {
  const rnd = mulberry(31);
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    out[i * 4 + 1] = 128;
    out[i * 4 + 2] = 128;
  }
  const discs: [number, number, number][] = [];
  for (let t = 0; t < 4000 && discs.length < 70; t++) {
    const r = t < 600 ? 22 + rnd() * 16 : 8 + rnd() * 12;
    const x = rnd() * size;
    const y = rnd() * size;
    const clear = discs.every(([dx, dy, dr]) => {
      let ax = Math.abs(dx - x);
      let ay = Math.abs(dy - y);
      if (ax > size / 2) ax = size - ax;
      if (ay > size / 2) ay = size - ay;
      return Math.hypot(ax, ay) > r + dr + 1;
    });
    if (!clear) continue;
    discs.push([x, y, r]);
    const phase = Math.floor(rnd() * 255);
    const R = Math.ceil(r);
    for (let j = -R; j <= R; j++)
      for (let i = -R; i <= R; i++) {
        const px = Math.floor(x) + i;
        const py = Math.floor(y) + j;
        const dx = px + 0.5 - x;
        const dy = py + 0.5 - y;
        const d = Math.hypot(dx, dy);
        if (d > r) continue;
        const o = ((((py % size) + size) % size) * size + (((px % size) + size) % size)) * 4;
        out[o] = Math.round((1 - d / r) * 255);
        out[o + 1] = Math.round((dx / (d + 0.001)) * 127 + 128);
        out[o + 2] = Math.round((dy / (d + 0.001)) * 127 + 128);
        out[o + 3] = phase;
      }
  }
  return out;
}

// ---------------------------------------------------------------------------

export async function loadRoadTextures(): Promise<RoadTextures> {
  // Read as pixels, not through src/assets: they are repacked here and the originals never reach the GPU.
  const file = (id: string, map: string, res: string): string => `${import.meta.env.BASE_URL}assets/textures/${id}/${id}_${map}_${res}.jpg`;
  const [diff, nor, gDiff, gNor] = await Promise.all([
    loadPixels(file('asphalt_02', 'diff', '2k'), 2048),
    loadPixels(file('asphalt_02', 'nor_gl', '2k'), 2048),
    loadPixels(file('gravel_stones', 'diff', '1k'), 1024),
    loadPixels(file('gravel_stones', 'nor_gl', '1k'), 1024),
  ]);
  const photographic = !!(diff && nor);
  const dSize = photographic ? 2048 : 1024;
  const detail = dataTexture(photographic ? packDetail(diff!, nor!, dSize, true) : proceduralDetail(dSize), dSize, dSize, 8);
  const gravel = dataTexture(gDiff && gNor ? packDetail(gDiff, gNor, 1024, false) : proceduralDetail(1024), 1024, 1024, 8);
  const noise = dataTexture(buildNoise(512), 512, 512, 4);
  const cracks = dataTexture(buildCracks(1024, 4096), 1024, 4096, 8);
  const ripples = dataTexture(buildRipples(256), 256, 256, 8);
  const texels = dSize * dSize + 1024 * 1024 + 512 * 512 + 1024 * 4096 + 256 * 256;
  return { detail, gravel, noise, cracks, ripples, photographic, bytes: Math.round(texels * 4 * 1.333) };
}
