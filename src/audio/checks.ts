/** Scenarios rendered by tests/audio/render.mjs. Development only. */
import type { LayerName, NightPassAudio, OfflineFrame, OfflineOptions } from './index.ts';
import { DEMO_INFO, neutralFrame, scriptedRun, setWheels, setWiper, testTone } from './script.ts';

export interface Scenario {
  seconds: number;
  frameAt: (index: number, time: number) => OfflineFrame | null;
  meta?: unknown;
}

export interface CarState {
  kmh: number;
  rpm: number;
  load: number;
  rain?: number;
  enclosed?: number;
  wetness?: number;
}
export const STATES: Record<'parked' | 'cruise' | 'full', CarState> = {
  parked: { kmh: 0, rpm: DEMO_INFO.idleRpm, load: 0 },
  cruise: { kmh: 100, rpm: 3000, load: 0.3 },
  full: { kmh: 150, rpm: 6200, load: 1 },
};

export function applyState(f: OfflineFrame, s: CarState): void {
  f.vehicle.speed = s.kmh / 3.6;
  f.vehicle.gear = s.kmh > 1 ? 3 : 0;
  f.vehicle.clutch = s.kmh > 1 ? 1 : 0;
  f.vehicle.engine.rpm = s.rpm;
  f.vehicle.engine.load = s.load;
  f.env.rain = s.rain ?? 0.6;
  f.env.enclosed = s.enclosed ?? 0;
  // Roughness as the track gives it for plain asphalt.
  setWheels(f, { wetness: s.wetness ?? 0.55, roughness: 0.27 });
}

/** One state after another, each for its own length of time. */
function timeline(parts: [CarState, number][], tweak?: (f: OfflineFrame, t: number) => void): Scenario {
  const f = neutralFrame();
  const seconds = parts.reduce((a, p) => a + p[1], 0);
  return {
    seconds,
    frameAt: (_i, t) => {
      if (t >= seconds) return null;
      let at = 0;
      for (const [s, d] of parts) {
        if (t < at + d) {
          applyState(f, s);
          break;
        }
        at += d;
      }
      f.vehicle.time = t;
      f.env.time = t;
      setWiper(f, t);
      tweak?.(f, t);
      return f;
    },
  };
}

export const SCENARIOS: Record<string, () => Scenario> = {
  run: () => {
    const s = scriptedRun();
    return { seconds: s.seconds, frameAt: s.frameAt, meta: s };
  },
  steady3000: () => timeline([[{ kmh: 60, rpm: 3000, load: 0.5 }, 5]]),
  sweep: () => {
    const trace: [number, number][] = [];
    const s = timeline([[{ kmh: 60, rpm: 1000, load: 1 }, 16]], (f, t) => {
      const up = t < 8 ? t / 8 : 2 - t / 8;
      f.vehicle.engine.rpm = 1000 + 5500 * up;
      f.vehicle.engine.load = t < 8 ? 1 : -0.6;
      trace.push([t, f.vehicle.engine.rpm]);
    });
    return { ...s, meta: { rpmTrace: trace } };
  },
  parked: () => timeline([[STATES.parked, 6]]),
  cruise: () => timeline([[STATES.cruise, 6]]),
  full: () => timeline([[STATES.full, 6]]),
  swellback: () => timeline([[STATES.parked, 3], [STATES.full, 2], [STATES.parked, 5]]),
  tunnel: () => timeline([[STATES.cruise, 3], [{ ...STATES.cruise, rain: 0, enclosed: 1, wetness: 0 }, 5], [STATES.cruise, 3]]),
  /** Front tyres from grip to slide and back at full engine load, then the rear pair, then both parked in a slide after an impact. */
  gauge: () =>
    timeline([[STATES.full, 14]], (f, t) => {
      setWheels(f, { slide: 0.3, slideSpeed: 0.2 });
      const ramp = (from: number): number => (t < from || t > from + 6 ? 0 : 0.4 + (1.1 * (t - from)) / 6);
      const a = ramp(1), b = ramp(7.5);
      if (a > 0) setWheels(f, { slide: a, slideSpeed: 5 * a * a }, 'front');
      if (b > 0) setWheels(f, { slide: b, slideSpeed: 5 * b * b }, 'rear');
    }),
  impact: () => {
    const s = timeline([[STATES.cruise, 7]], (f, t) => {
      f.events = Math.abs(t - 2) < 0.5 / 72 ? [{ type: 'impact', speed: 9, position: [0, 0, 0], normal: [1, 0, 0], barrier: 'guardrail' }] : [];
      // The tyres stay just past the limit through the whole thing.
      setWheels(f, { slide: 1.05, slideSpeed: 3 }, 'rear');
    });
    return s;
  },
  /** Standby, 0.7 s of starter, catch, idle; the wipers wait for the engine. */
  ignition: () =>
    timeline([[STATES.parked, 9]], (f, t) => {
      const state = t < 2.5 ? 'standby' : t < 3.2 ? 'cranking' : 'running';
      f.ignition = { state, time: 0 };
      f.vehicle.engine.running = state === 'running';
      if (t < 3.8) {
        f.env.wiper = 0;
        f.env.wiperDirection = 0;
      } else setWiper(f, t - 3.8);
    }),
  /** Ribbed edge line under the right wheels from 1 to 4 s. */
  edgeLine: () =>
    timeline([[STATES.cruise, 6]], (f, t) => {
      setWheels(f, { surface: 'asphalt' });
      if (t > 1 && t < 4) for (const i of [1, 3]) setWheels(f, { surface: 'paint', roughness: 0.9 }, i);
    }),
  limiter: () =>
    timeline([[{ kmh: 60, rpm: 6500, load: 1 }, 4]], (f, t) => {
      f.controls.throttle = 1;
      f.vehicle.engine.limiter = t > 1;
      f.vehicle.engine.load = t > 1 ? 0.2 : 1;
    }),
};

const rms = (chs: Float32Array[], from: number): number => {
  let s = 0, n = 0;
  for (const c of chs) for (let i = from; i < c.length; i++, n++) s += c[i]! * c[i]!;
  return 10 * Math.log10(s / n + 1e-12);
};

const base64 = (b: ArrayBuffer): string => {
  const u = new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

export function exposeChecks(audio: NightPassAudio): void {
  const api = {
    standIns: audio.standIns,
    scenarios: Object.keys(SCENARIOS),
    async render(name: string, o: { solo?: LayerName[]; tapDry?: boolean; music?: boolean; musicVolume?: number } = {}) {
      const s = SCENARIOS[name]!();
      const opts: OfflineOptions = { solo: o.solo, tapDry: o.tapDry, musicVolume: o.musicVolume, music: o.music ? testTone : undefined };
      const started = performance.now();
      const r = await audio.renderOffline(s.frameAt, s.seconds, opts);
      return { wav: base64(r.wav), seconds: s.seconds, renderMs: performance.now() - started, meta: s.meta ?? null };
    },
    /** RMS of one layer in the dry sum, dBFS, after two seconds of settling. */
    async level(name: string, layer: LayerName) {
      const s = SCENARIOS[name]!();
      const r = await audio.renderOffline(s.frameAt, s.seconds, { solo: [layer], tapDry: true, music: layer === 'music' ? testTone : undefined });
      return rms(r.channels, 2 * r.sampleRate);
    },
  };
  (window as unknown as { __audioChecks: typeof api }).__audioChecks = api;
}
