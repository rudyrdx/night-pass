/** GPU time of the whole frame and of each step, sampled every few frames and smoothed. */
import { GPUTimer } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';
import type { RenderStats } from './api';

type Passes = NonNullable<RenderStats['gpuPasses']>;
type Name = keyof Passes;

const SAMPLE_EVERY = 6;

export class GpuClock {
  total: number | null = null;
  passes: Passes | null = null;

  private readonly timers: Record<Name | 'total', GPUTimer>;
  private readonly sums: Passes = { reflections: 0, scene: 0, upscale: 0, effects: 0, overlay: 0, finish: 0 };
  private waiting = 0;
  private active = false;
  private open: Name | null = null;

  constructor(renderer: WebGPURenderer) {
    const t = () => new GPUTimer(renderer);
    this.timers = { total: t(), reflections: t(), scene: t(), upscale: t(), effects: t(), overlay: t(), finish: t() };
  }

  beginFrame(frame: number): void {
    this.active = this.waiting === 0 && frame % SAMPLE_EVERY === 0;
    if (this.active) this.timers.total.begin();
  }

  begin(name: Name): void {
    if (!this.active) return;
    this.open = name;
    this.timers[name].begin();
  }

  end(): void {
    if (!this.active || this.open === null) return;
    const name = this.open;
    this.open = null;
    this.read(name, (ms) => {
      this.sums[name] = smooth(this.passes === null || this.sums[name] === 0 ? null : this.sums[name], ms);
      this.passes = this.sums;
    });
  }

  endFrame(): void {
    if (!this.active) return;
    this.read('total', (ms) => { this.total = smooth(this.total, ms); });
    this.active = false;
  }

  private read(name: Name | 'total', use: (ms: number) => void): void {
    this.waiting++;
    this.timers[name].end()
      .then((r) => { if (r && r.delta >= 0 && r.delta < 1000) use(r.delta); })
      .finally(() => { this.waiting--; });
  }
}

function smooth(old: number | null, ms: number): number {
  return old === null ? ms : old + (ms - old) * 0.15;
}
