import { clamp, smoothstep } from '../core/math';
import type { EnvState, Track, TrackZone } from '../core/types';
import type { GameSettings } from './api';
import { mod } from './maths';

export type WiperMode = 'off' | 'intermittent' | 'slow' | 'fast';

/** Light and sound close in over this distance, half of it outside the portal, metres. */
const PORTAL_BLEND = 24;
/** Rain is cut off much more sharply: the roof edge crosses the car. */
const RAIN_BLEND = 5;
/** How much thicker the mist is inside a tunnel, as a share. */
const TUNNEL_HAZE = 0.3;
/** Seconds without rain on the glass after which the wipers are switched off. The sweep under way still ends. */
const WIPE_ON = 1.6;

/** Seconds for one sweep out and back, and the rest between sweeps. */
const WIPER: Record<Exclude<WiperMode, 'off'>, { sweep: number; rest: number }> = {
  intermittent: { sweep: 1.5, rest: 3.2 },
  slow: { sweep: 1.35, rest: 0 },
  fast: { sweep: 0.92, rest: 0 },
};

/** From slowest to fastest. */
const WIPER_MODES: readonly WiperMode[] = ['off', 'intermittent', 'slow', 'fast'];

/** How closed in a zone is: a gallery is open on one side, a bridge is open air. */
const COVER: Record<TrackZone['kind'], number> = { tunnel: 1, gallery: 0.6, bridge: 0 };

/** 0 outside a zone, 1 inside, blending over `blend` metres centred on each end. */
function inside(track: Track, zone: TrackZone, s: number, blend: number): number {
  const { length, closed } = track;
  const span = closed ? mod(zone.endS - zone.startS, length) : zone.endS - zone.startS;
  let from = s - zone.startS;
  // Measure from the middle of the zone, so that the lap seam cannot fall inside a blend.
  if (closed) from = mod(from - span / 2 + length / 2, length) - length / 2 + span / 2;
  const half = Math.min(blend, span) / 2;
  return smoothstep(-half, half, Math.min(from, span - from));
}

export function enclosedAt(track: Track, s: number, blend = PORTAL_BLEND): number {
  let most = 0;
  for (const zone of track.zones) {
    const cover = COVER[zone.kind];
    if (cover > most) most = Math.max(most, cover * inside(track, zone, s, blend));
  }
  return most;
}

function roofAt(track: Track, s: number): number {
  let most = 0;
  for (const zone of track.zones) {
    if (COVER[zone.kind] > 0) most = Math.max(most, inside(track, zone, s, RAIN_BLEND));
  }
  return most;
}

/**
 * One wiper motor. A new speed takes effect only when the blades are parked, so
 * a sweep is never cut short.
 */
export class Wiper {
  mode: WiperMode = 'off';
  /** 0 parked .. 1 end of the stroke. */
  position = 0;
  direction = 0;
  private wanted: WiperMode = 'off';
  /** Seconds into the current sweep and rest. */
  private clock = 0;

  set(mode: WiperMode): void {
    this.wanted = mode;
  }

  update(dt: number): void {
    if (this.mode === 'off') {
      this.mode = this.wanted;
      this.clock = 0;
    }
    if (this.mode !== 'off') {
      const { sweep, rest } = WIPER[this.mode];
      this.clock += dt;
      if (this.clock < sweep) {
        const phase = this.clock / sweep;
        this.position = 0.5 - 0.5 * Math.cos(2 * Math.PI * phase);
        this.direction = phase < 0.5 ? 1 : -1;
        return;
      }
      // Parked. Take a new speed now, or rest and go again.
      if (this.mode !== this.wanted) {
        this.mode = this.wanted;
        this.clock = 0;
      } else if (this.clock >= sweep + rest) {
        this.clock %= sweep + rest;
      }
    }
    this.position = 0;
    this.direction = 0;
  }
}

/** Rain at which each faster speed takes over. */
const LEVELS = [0.05, 0.3, 0.7];

/** Picks a wiper speed from the rain, with a dead band so it does not dither. */
export class RainSensor {
  mode: WiperMode = 'off';

  read(rain: number): WiperMode {
    let i = WIPER_MODES.indexOf(this.mode);
    while (i < LEVELS.length && rain > LEVELS[i]! + 0.03) i++;
    while (i > 0 && rain < LEVELS[i - 1]! - 0.03) i--;
    return (this.mode = WIPER_MODES[i]!);
  }
}

export class Environment {
  readonly state: EnvState = {
    rain: 0,
    mist: 0,
    enclosed: 0,
    wiper: 0,
    wiperDirection: 0,
    time: 0,
  };
  private readonly wiper = new Wiper();
  private readonly sensor = new RainSensor();
  private dryFor = 0;

  constructor(private readonly track: Track) {}

  /** `power`: the engine runs, so the wipers can. */
  update(settings: GameSettings, s: number, dt: number, power: boolean): void {
    const { state, wiper } = this;
    const rain = clamp(settings.rain, 0, 1);
    const roof = roofAt(this.track, s);
    state.time += dt;
    state.enclosed = enclosedAt(this.track, s);
    state.rain = rain * (1 - roof);
    // Haze gathers in a tunnel, so that its far lamps melt into a glow.
    state.mist = clamp(settings.mist * (1 + TUNNEL_HAZE * state.enclosed), 0, 1);

    this.dryFor = roof > 0.5 ? this.dryFor + dt : 0;
    wiper.set(!power || this.dryFor > WIPE_ON ? 'off' : this.sensor.read(rain));
    wiper.update(dt);
    state.wiper = wiper.position;
    state.wiperDirection = wiper.direction;
  }
}
