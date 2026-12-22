/**
 * Demo-only: turns "does it shimmer, does it ghost" into numbers.
 *
 * truth(t)    64 jittered frames taken at the same instant, averaged: what the image should be.
 * inMotion(t) the frame at t after 60 frames of real movement, compared with truth(t).
 * still(t)    16 consecutive frames with the camera stopped: how much each pixel still changes.
 * Means are over lit pixels only. Differences are in 8-bit display steps (0..255) after exposure and the sRGB curve.
 */
import { DataUtils } from 'three/webgpu';
import type { RenderTarget, WebGPURenderer } from 'three/webgpu';
import type { GameRenderer } from './api';

interface Demo { runTo(t: number, frames?: number): void; drawAt(t: number): void }

export interface Measure {
  inMotion(t: number): Promise<Difference & { flickerMean: number; flickerP99: number }>;
  still(t: number): Promise<{ mean: number; p99: number; max: number }>;
  /** Total light in the upscaled HDR image over 48 moving frames: mean, and spread relative to the mean. */
  energy(t: number): Promise<{ mean: number; spread: number; range: number }>;
  /** Covers the page with: reference | result crops (zoomed), or the signed difference x4 when no crop is given. */
  show(t: number, crop?: [x: number, y: number, w: number, h: number]): Promise<string>;
}
interface Difference { mean: number; p99: number; max: number; darker: number; brighter: number }

export function installMeasure(renderer: GameRenderer, demo: Demo): Measure {
  const read = async (): Promise<Float32Array> => {
    const bitmap = await createImageBitmap(renderer.renderer.domElement);
    const c = new OffscreenCanvas(bitmap.width, bitmap.height);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bitmap, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const out = new Float32Array(d.length / 4);
    for (let i = 0; i < out.length; i++) out[i] = 0.3 * d[i * 4]! + 0.59 * d[i * 4 + 1]! + 0.11 * d[i * 4 + 2]!;
    return out;
  };
  const p99 = (v: Float32Array) => {
    const bins = new Uint32Array(512);
    let n = 0;
    for (let i = 0; i < v.length; i++) if (lit === null || lit[i]) { bins[Math.min(511, Math.floor(v[i]! * 2))]!++; n++; }
    let left = n * 0.01;
    for (let b = 511; b >= 0; b--) if ((left -= bins[b]!) <= 0) return b / 2;
    return 0;
  };
  let lit: Uint8Array | null = null; // pixels that are more than background in the reference
  const mean = (v: Float32Array) => {
    let sum = 0, n = 0;
    for (let i = 0; i < v.length; i++) if (lit === null || lit[i]) { sum += v[i]!; n++; }
    return n ? sum / n : 0;
  };
  const max = (v: Float32Array) => v.reduce((a, b) => Math.max(a, b), 0);

  const truth = async (t: number): Promise<Float32Array> => {
    renderer.setScale(1);
    renderer.cut();
    for (let i = 0; i < 64; i++) demo.drawAt(t);
    return read();
  };

  const snapshot = () => createImageBitmap(renderer.renderer.domElement);

  return {
    async energy(t) {
      const { upscaler, renderer: three } = renderer as unknown as {
        upscaler: { current: RenderTarget }; renderer: WebGPURenderer;
      };
      demo.runTo(t);
      const totals: number[] = [];
      for (let i = 1; i <= 48; i++) {
        demo.drawAt(t + i / 72);
        const target = upscaler.current;
        const half = await three.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height) as Uint16Array;
        let sum = 0;
        for (let j = 1; j < half.length; j += 4) if (half[j]! > 0x3000) sum += DataUtils.fromHalfFloat(half[j]!);
        totals.push(sum);
      }
      const m = totals.reduce((a, b) => a + b, 0) / totals.length;
      const sd = Math.sqrt(totals.reduce((a, b) => a + (b - m) ** 2, 0) / totals.length);
      return { mean: m, spread: sd / m, range: (Math.max(...totals) - Math.min(...totals)) / m };
    },
    async show(t, crop) {
      const scale = renderer.stats().scale;
      renderer.setScale(1);
      renderer.cut();
      for (let i = 0; i < 64; i++) demo.drawAt(t);
      const want = await snapshot();
      renderer.setScale(scale);
      demo.runTo(t);
      const got = await snapshot();
      const c = document.createElement('canvas');
      c.width = got.width;
      c.height = got.height;
      c.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh';
      const g = c.getContext('2d')!;
      g.imageSmoothingEnabled = false;
      if (crop) {
        const [x, y, w, h] = crop;
        g.drawImage(want, x, y, w, h, 0, 0, c.width / 2 - 4, c.height);
        g.drawImage(got, x, y, w, h, c.width / 2 + 4, 0, c.width / 2 - 4, c.height);
      } else {
        g.drawImage(want, 0, 0);
        const a = g.getImageData(0, 0, c.width, c.height);
        g.drawImage(got, 0, 0);
        const b = g.getImageData(0, 0, c.width, c.height);
        for (let i = 0; i < a.data.length; i += 4) {
          const d = (b.data[i]! + b.data[i + 1]! - a.data[i]! - a.data[i + 1]!) * 2;
          b.data[i] = Math.max(0, d);
          b.data[i + 1] = 0;
          b.data[i + 2] = Math.max(0, -d);
        }
        g.putImageData(b, 0, 0);
      }
      document.body.append(c);
      return 'shown';
    },
    async inMotion(t) {
      const scale = renderer.stats().scale;
      const want = await truth(t);
      lit = Uint8Array.from(want, (v) => (v > 20 ? 1 : 0));
      renderer.setScale(scale);
      demo.runTo(t);
      const got = await read();
      const diff = got.map((v, i) => Math.abs(v - want[i]!));
      let darker = 0, brighter = 0;
      got.forEach((v, i) => { const d = v - want[i]!; if (d < -24) darker++; else if (d > 24) brighter++; });
      // Shimmer: error against the truth that changes from one frame to the next.
      const errors = [got.map((v, i) => v - want[i]!)];
      for (let k = 1; k <= 3; k++) {
        const w = await truth(t + k / 72);
        renderer.setScale(scale);
        demo.runTo(t + k / 72);
        const g = await read();
        errors.push(g.map((v, i) => v - w[i]!));
      }
      const flicker = got.map((_, i) => {
        const e = errors.map((x) => x[i]!);
        return Math.max(...e) - Math.min(...e);
      });
      return { mean: mean(diff), p99: p99(diff), max: max(diff), darker, brighter, flickerMean: mean(flicker), flickerP99: p99(flicker) };
    },
    async still(t) {
      renderer.cut();
      for (let i = 0; i < 90; i++) demo.drawAt(t);
      let low: Float32Array | null = null, high: Float32Array | null = null;
      for (let i = 0; i < 16; i++) {
        demo.drawAt(t);
        const f = await read();
        low = low ? low.map((v, j) => Math.min(v, f[j]!)) : f.slice();
        high = high ? high.map((v, j) => Math.max(v, f[j]!)) : f.slice();
      }
      const range = high!.map((v, i) => v - low![i]!);
      return { mean: mean(range), p99: p99(range), max: max(range) };
    },
  };
}
