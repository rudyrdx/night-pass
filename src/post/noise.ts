import { DataTexture, LinearFilter, NoColorSpace, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three/webgpu';

export const NOISE_SIZE = 512;
/** One standard deviation of the stored noise, in texture units (value - 0.5). */
export const NOISE_SIGMA = 36 / 255;

/** Small deterministic generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Gaussian blur that wraps around, so the texture tiles. */
function blurWrapped(src: Float32Array, size: number, sigma: number, horizontal: boolean): Float32Array {
  const radius = Math.ceil(sigma * 3);
  const kernel: number[] = [];
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp((-0.5 * i * i) / (sigma * sigma));
    kernel.push(w);
    sum += w;
  }
  const out = new Float32Array(src.length);
  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (let i = -radius; i <= radius; i++) {
        const sx = horizontal ? (x + i) & mask : x;
        const sy = horizontal ? y : (y + i) & mask;
        v += src[sy * size + sx]! * kernel[i + radius]!;
      }
      out[y * size + x] = v / sum;
    }
  }
  return out;
}

/** Correlated Gaussian noise with zero mean and unit variance. */
function field(rnd: () => number, size: number, sigmaX: number, sigmaY: number): Float32Array {
  let data: Float32Array = new Float32Array(size * size);
  for (let i = 0; i < data.length; i += 2) {
    const r = Math.sqrt(-2 * Math.log(1 - rnd()));
    const a = 2 * Math.PI * rnd();
    data[i] = r * Math.cos(a);
    data[i + 1] = r * Math.sin(a);
  }
  data = blurWrapped(data, size, sigmaX, true);
  data = blurWrapped(data, size, sigmaY, false);
  let mean = 0;
  for (const v of data) mean += v;
  mean /= data.length;
  let variance = 0;
  for (const v of data) variance += (v - mean) ** 2;
  const scale = 1 / Math.sqrt(variance / data.length);
  for (let i = 0; i < data.length; i++) data[i] = (data[i]! - mean) * scale;
  return data;
}

/**
 * R: luminance grain as left by a camera's own noise reduction (under 2 px, wider than tall).
 * G: luminance blotches. B, A: blue and red difference blotches.
 */
export function createNoiseTexture(seed: number): DataTexture {
  const rnd = random(seed);
  const channels = [
    field(rnd, NOISE_SIZE, 0.75, 0.6),
    field(rnd, NOISE_SIZE, 3.4, 2.4),
    field(rnd, NOISE_SIZE, 4.2, 3.2),
    field(rnd, NOISE_SIZE, 4.6, 3.4),
  ];
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
  for (let c = 0; c < 4; c++) {
    const src = channels[c]!;
    for (let i = 0; i < src.length; i++) {
      data[i * 4 + c] = Math.max(0, Math.min(255, Math.round(127.5 + src[i]! * 255 * NOISE_SIGMA)));
    }
  }
  const tex = new DataTexture(data, NOISE_SIZE, NOISE_SIZE, RGBAFormat, UnsignedByteType);
  tex.name = 'post / noise';
  tex.colorSpace = NoColorSpace;
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.magFilter = tex.minFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
