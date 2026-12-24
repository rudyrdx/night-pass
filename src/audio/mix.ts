import type { CameraMount, FrameContext, SimEvent } from '../core/types.ts';
import { engineLevelDb, engineTone, type EngineTone, type RevRange } from './dsp/cabin.ts';
import { clamp, clamp01, dbToGain, gainToDb, onePole, smoothstep } from './dsp/math.ts';
import { LIMIT_PERIOD } from './dsp/engine.ts';
import { Rng } from './dsp/random.ts';
import { HANDOVER, HANDOVER_FAST, ignitionPhase, stumble, type IgnitionPhase } from './ignition.ts';

/**
 * What every sound should be doing for the current frame. Pure: the graph
 * (graph.ts) only copies these numbers onto audio parameters.
 *
 * Levels are dBFS RMS in the dry sum, before the camera microphone, as laid
 * down in audio-design.md sections 3, 4 and 8. Frequencies in Hz.
 */
export const OFF = -120;

/** The tyre voice of one axle: the player's grip gauge. */
export interface AxleTargets {
  scrub: number;
  scrubHz: number;
  scrubRate: number;
  squeal: number;
  squealRate: number;
  /** -1 left .. 1 right: which side is working harder. */
  pan: number;
}

export interface MixTargets {
  engineRpm: number;
  engineLoad: number;
  engineLimiter: number;
  engineCut: number;
  engineRunning: number;
  /** 0..1: revving with nothing to push. */
  engineFree: number;
  engine: number;
  readonly engineTone: EngineTone;

  roll: number;
  rollCutoff: number;
  kerb: number;
  /** Rumble-strip or edge-line ribs per second. */
  kerbHz: number;
  kerbPan: number;
  gravel: number;
  spray: number;
  readonly front: AxleTargets;
  readonly rear: AxleTargets;
  wind: number;
  windCentre: number;
  /** Linear multiplier around 1. */
  buffet: number;
  rainRoof: number;
  rainGlass: number;
  rattleBed: number;
  scrapeMetal: number;
  scrapeRough: number;
  scrapeRate: number;
  scrapePan: number;
  /** 0 open air .. 1 in a tunnel: scales every reverb send. May pass 1 when the microphone is outside. */
  tunnel: number;
  horn: boolean;
  /** 0 the stereo as heard in the cabin .. 1 through the bodywork from outside. */
  stereoOutside: number;

  /** True on the frame in which the starter begins to turn. */
  crank: boolean;
  /** True on the frame in which the start-up recording has to make way for the driver. */
  startOver: boolean;

  /** One-shots to start this frame: level, or OFF. */
  /** A whole wiper stroke, blade and thump. */
  wiper: number;
  /** Exhaust pops: how many, and how loud. */
  pops: number;
  popLevel: number;
  rattle: number;
  portal: number;
  puddleLeft: number;
  puddleRight: number;
  stonePing: number;
  handbrake: number;
  cabinTick: number;
}

/**
 * Grip gauge (game-design.md, A1 and A5; outranks the rest of the mix).
 * The scrub starts at 70% of the grip limit, climbs in level and pitch to the
 * limit, and turns into a squeal beyond it. The front pair groans low, the rear
 * pair hisses and sings high, so a player can tell push from slide by ear.
 */
export const GRIP_ONSET = 0.68;
export interface AxleVoice {
  /** Centre of the scrub band at the onset and well past the limit. */
  hz: [from: number, to: number];
  scrubRate: [from: number, to: number];
  squealRate: [from: number, to: number];
  /**
   * How far each competing layer sits below its own level inside this voice's
   * band (500-1,400 Hz in front, 1,500-3,800 Hz at the rear), dB. Measured on
   * the recordings; measure again if they are replaced.
   */
  mask: { engineLoad: number; engineCoast: number; roll: number; spray: number; wind: number; rain: number; music: number };
}
export const FRONT: AxleVoice = {
  hz: [650, 1000], scrubRate: [0.72, 0.95], squealRate: [0.72, 0.9],
  mask: { engineLoad: -6.5, engineCoast: -14.5, roll: -28, spray: -15, wind: -2, rain: -5, music: -10 },
};
export const REAR: AxleVoice = {
  hz: [1800, 2800], scrubRate: [1.1, 1.45], squealRate: [1.15, 1.5],
  mask: { engineLoad: -11.5, engineCoast: -24, roll: -48, spray: -2, wind: -10.5, rain: -4, music: -15 },
};
const axleTargets = (v: AxleVoice): AxleTargets => ({
  scrub: OFF, scrubHz: v.hz[0], scrubRate: v.scrubRate[0], squeal: OFF, squealRate: v.squealRate[0], pan: 0,
});

/** 0 at the onset, 1 at the grip limit. */
export const gripUse = (slide: number): number => clamp01((slide - GRIP_ONSET) / (1 - GRIP_ONSET));
/** 0 at the grip limit, 1 when the tyre is well past it. */
export const gripOver = (slide: number): number => clamp01((slide - 0.97) / 0.45);

/** Scrub level against whatever would mask it in the same band, dB. */
export const scrubOverMask = (use: number, over: number): number => -9 + 10 * use + 4 * over;

const power = (db: number): number => Math.pow(10, db / 10);

/**
 * When a front wheel throws a sheet of water over the windscreen. The whoosh must come with that
 * picture and never without it, so these are the weather module's own numbers (GlassWater.puddles in
 * src/weather/water.ts); tests/audio/puddle.test.ts runs both side by side and fails when they part.
 */
const SHEET = {
  /** Only real standing water: the damp ruts reach 0.85 to 0.95 every few metres. */
  deep: 0.98,
  /** Metres a wheel has to plough through it without a break. */
  plough: 5,
  /** 70 km/h, m/s. */
  speed: 19.4,
  /** Seconds before another puddle counts, and how long the other wheel may still join in. */
  pause: 6,
  join: 0.3,
};

function puddles(frame: FrameContext, mem: MixMemory, out: MixTargets): void {
  out.puddleLeft = out.puddleRight = OFF;
  // The weather module's own step and speed: forward only, at most 50 ms.
  const dt = Math.min(frame.dt, 0.05);
  const speed = Math.max(0, -frame.vehicle.localVelocity[2]);
  // Another camera is a cut in the footage: the picture forgets the puddle it was in.
  const mount = frame.camera.mount ?? 'head';
  if (mount !== mem.mount) mem.forgetPuddle();
  mem.mount = mount;
  mem.sincePuddle = Math.min(60, mem.sincePuddle + dt);
  for (let i = 0; i < 2; i++) {
    const w = frame.vehicle.wheels[i]!;
    if (!w.grounded || w.wetness < SHEET.deep) {
      mem.ploughed[i] = 0;
      continue;
    }
    const before = mem.ploughed[i]!;
    mem.ploughed[i] = before + speed * dt;
    if (before >= SHEET.plough || mem.ploughed[i]! < SHEET.plough || speed < SHEET.speed) continue;
    if (mem.sincePuddle >= SHEET.join) {
      if (mem.sincePuddle < SHEET.pause) continue;
      mem.sincePuddle = 0;
    }
    // On the bumper there is no windscreen for the water to land on.
    if (mount === 'bumper') continue;
    if (i === 0) out.puddleLeft = -18;
    else out.puddleRight = -18;
  }
}

export function createTargets(): MixTargets {
  return {
    engineRpm: 0, engineLoad: 0, engineLimiter: 0, engineCut: 0, engineRunning: 0, engineFree: 0, engine: OFF,
    engineTone: { cutoff: 1600, boomDb: 0, intakeDb: 0 },
    roll: OFF, rollCutoff: 250, kerb: OFF, kerbHz: 20, kerbPan: 0, gravel: OFF, spray: OFF,
    front: axleTargets(FRONT), rear: axleTargets(REAR),
    wind: OFF, windCentre: 300, buffet: 1, rainRoof: OFF, rainGlass: OFF, rattleBed: OFF,
    scrapeMetal: OFF, scrapeRough: OFF, scrapeRate: 1, scrapePan: 0, tunnel: 0, horn: false, stereoOutside: 0,
    crank: false, startOver: false, wiper: OFF, pops: 0, popLevel: OFF, rattle: OFF, portal: OFF, puddleLeft: OFF, puddleRight: OFF, stonePing: OFF, handbrake: OFF, cabinTick: OFF,
  };
}

/** Things the mix has to remember from one frame to the next. */
export class MixMemory {
  readonly rng = new Rng(4242);
  wiperDirection = 0;
  enclosed = 0;
  sinceTunnel = 99;
  sinceRattle = 1;
  /** Set by load at high revs: the next lift may pop. */
  armed = false;
  limiterTime = 0;
  sinceTick = 0;
  nextTick = 8;
  handbrake = 0;
  buffet = 0;
  /** Metres each front wheel has been in standing water without a break, and seconds since the last sheet of it. */
  readonly ploughed: [number, number] = [0, 0];
  sincePuddle = 60;
  mount: CameraMount = 'head';
  /** Water still carried by the tread: tyres take seconds to dry after leaving a wet road. */
  tread = 0;
  started = false;
  time = 0;
  /** Car-stereo level in the dry sum, dB; OFF when silent. Set by the module that owns the stereo. */
  musicDb = OFF;

  ignition: IgnitionPhase | null = null;
  sinceCrank = 99;
  /** 0..1: how far the idle grains have taken over from the start-up recording. */
  handover = 1;
  pulledAway = false;
  sinceCatch = 99;

  /**
   * Idle and limiter rpm come from VehicleInfo. `startIdle` is when the
   * start-up recording has settled, from the first crank; 0 without one.
   */
  constructor(
    readonly range: RevRange,
    readonly startIdle = 0,
  ) {}

  /** After a restart the car is somewhere else: do not mistake the jump for an event. */
  forget(): void {
    this.started = false;
    this.sinceTunnel = 99;
    this.forgetPuddle();
  }

  forgetPuddle(): void {
    this.ploughed[0] = this.ploughed[1] = 0;
    this.sincePuddle = 60;
  }
}

const db20 = (x: number): number => gainToDb(x);
/** Pops only follow a lift from above this. */
const POP_RPM = 4500;
const REF = 27.8; // 100 km/h

function axle(
  frame: FrameContext, first: number, voice: AxleVoice, speed: number, maskPower: number, out: AxleTargets,
): void {
  let use = 0, over = 0, slip = 0, left = 0, right = 0, wet = 0;
  for (let i = first; i < first + 2; i++) {
    const w = frame.vehicle.wheels[i]!;
    if (!w.grounded) continue;
    // A wheel that carries nothing says nothing; the loaded outer one speaks for the axle.
    const weight = Math.sqrt(clamp01(w.load / 2200));
    const soft = w.surface === 'gravel' || w.surface === 'dirt' || w.surface === 'grass' ? 0.4 : 1;
    const u = gripUse(w.slide) * weight * soft;
    if (i === first) left = u;
    else right = u;
    if (u >= use) {
      use = u;
      over = gripOver(w.slide) * weight * soft;
      slip = w.slideSpeed;
      wet = clamp01(w.wetness);
    }
  }
  const moving = clamp01((speed - 1) / 4);
  if (use * moving < 0.01) {
    out.scrub = OFF;
    out.squeal = OFF;
    return;
  }
  const climb = clamp01(0.6 * use + 0.4 * over);
  const mask = 10 * Math.log10(maskPower + 1e-9);
  // Never quieter than the open-road floor, never so loud that it stops being a tyre.
  const base = clamp(mask + scrubOverMask(use, over), -46 + 20 * use + 6 * over, -11);
  out.scrub = base + gainToDb(smoothstep(0, 0.12, use) * moving);
  out.scrubHz = voice.hz[0] + (voice.hz[1] - voice.hz[0]) * climb;
  out.scrubRate = voice.scrubRate[0] + (voice.scrubRate[1] - voice.scrubRate[0]) * climb;
  // Water keeps rubber from singing, but not entirely: past the limit there is always a voice.
  const sing = smoothstep(0, 0.8, over) * clamp01(slip / 2.5) * (1 - 0.6 * wet);
  out.squeal = sing > 0.01 ? clamp(mask + 3, -30, -11) + gainToDb(sing) : OFF;
  out.squealRate = voice.squealRate[0] + (voice.squealRate[1] - voice.squealRate[0]) * clamp01(slip / 10);
  out.pan = (0.8 * (right - left)) / (right + left);
}

const add = (level: number, db: number): number => (level <= OFF ? OFF : level + db);

/** The microphone moves with the camera. Offsets: audio-design.md, section 8, "Other camera mounts". */
function applyMount(mount: CameraMount, out: MixTargets): void {
  out.stereoOutside = 0;
  if (mount === 'dash') {
    out.engine = add(out.engine, 2);
    out.wind = add(out.wind, -2);
    out.rainGlass = add(out.rainGlass, 3);
    out.wiper = add(out.wiper, 4);
    out.rattleBed = add(out.rattleBed, 4);
  } else if (mount === 'bumper') {
    out.engine = add(out.engine, 6);
    out.engineTone.cutoff = 6000;
    out.engineTone.boomDb = 0;
    out.roll = add(out.roll, 6);
    out.rollCutoff *= 2;
    out.kerb = add(out.kerb, 6);
    out.gravel = add(out.gravel, 6);
    out.spray = add(out.spray, 8);
    out.wind = add(out.wind, 10);
    out.buffet = Math.max(0.1, 1 + 2 * (out.buffet - 1));
    out.rainRoof = out.rainGlass = out.wiper = out.rattleBed = OFF;
    out.tunnel *= 2;
    out.stereoOutside = 1;
  }
}

export function computeMix(frame: FrameContext, mem: MixMemory, out: MixTargets): MixTargets {
  const { vehicle: v, env } = frame;
  const dt = clamp(frame.dt, 1e-4, 0.1);
  const speed = Math.abs(v.speed);
  const enc = clamp01(env.enclosed);
  const rng = mem.rng;
  if (v.time < mem.time) mem.forget();
  mem.time = v.time;

  // Engine ------------------------------------------------------------------
  // On the limiter the sim shuts the throttle. With the driver's foot still down the engine must
  // stutter at full voice, not sound as if he had lifted; the synth cuts the ignition.
  const limited = v.engine.limiter && frame.controls.throttle > 0.2;
  const load = limited ? Math.max(0.9, v.engine.load) : clamp(v.engine.load, -1, 1);
  out.engineRpm = v.engine.rpm;
  out.engineLoad = load;
  out.engineLimiter = limited ? 1 : 0;
  out.engineCut = v.shifting ? 1 : 0;
  out.engineFree = v.gear === 0 || v.clutch < 0.5 ? 1 - clamp01(speed / 4) : 0;
  out.engine = engineLevelDb(v.engine.rpm, v.shifting ? Math.min(load, 0) : load, mem.range);
  engineTone(v.engine.rpm, load, enc, mem.range, out.engineTone);

  // Ignition ----------------------------------------------------------------
  const phase = ignitionPhase(frame);
  mem.sinceCrank += dt;
  mem.sinceCatch += dt;
  out.crank = false;
  if (phase !== mem.ignition) {
    if (phase === 'cranking') {
      out.crank = true;
      mem.sinceCrank = 0;
      mem.pulledAway = false;
      mem.handover = mem.startIdle > 0 ? 0 : 1;
    }
    // Joining a car that is already running (first frame, a restart) is not a start.
    if (phase === 'running' && mem.ignition !== null) mem.sinceCatch = 0;
    mem.ignition = phase;
  }
  out.startOver = false;
  let heard = phase === 'running' && v.engine.running ? 1 : 0;
  if (mem.startIdle > 0) {
    if (heard > 0 && mem.handover === 0 && !mem.pulledAway && v.engine.throttle > 0.15) {
      out.startOver = true;
      mem.pulledAway = true;
    }
    if (mem.pulledAway) mem.handover = Math.min(1, mem.handover + dt / HANDOVER_FAST);
    else if (mem.sinceCrank > mem.startIdle) mem.handover = Math.min(1, mem.handover + dt / HANDOVER);
    heard *= Math.sqrt(mem.handover);
  } else if (heard > 0) {
    const s = stumble(mem.sinceCatch);
    // Only when the sim is not already playing out a start of its own.
    if (v.engine.rpm < mem.range.idleRpm * 1.15) {
      out.engineRpm = v.engine.rpm * s;
      out.engine += 9 * Math.max(0, s - 1);
    }
  }
  out.engineRunning = heard;

  // Pops: rare and soft, this is a saloon. After a lift from high revs, and now and then on the limiter.
  out.pops = 0;
  if (load > 0.4 && v.engine.rpm > POP_RPM) mem.armed = true;
  if (mem.armed && load < -0.3 && !v.shifting) {
    mem.armed = false;
    if (v.engine.rpm > POP_RPM - 400 && rng.next() < 0.3) {
      out.pops = 1 + Math.floor(rng.next() * 3);
      out.popLevel = rng.range(-26, -20);
    }
  }
  mem.limiterTime = limited ? mem.limiterTime + dt : 0;
  if (mem.limiterTime > 3 * LIMIT_PERIOD) {
    mem.limiterTime = 0;
    if (rng.next() < 0.4) {
      out.pops = 1;
      out.popLevel = -22;
    }
  }

  // Tyres -------------------------------------------------------------------
  let ribsL = 0, ribsR = 0;
  let grounded = 0, rough = 0, wet = 0, kerb = 0, loose = 0, concrete = 0;
  let bump = 0;
  puddles(frame, mem, out);
  for (let i = 0; i < 4; i++) {
    const w = v.wheels[i]!;
    bump = Math.max(bump, Math.abs(w.compressionRate));
    if (!w.grounded) continue;
    grounded++;
    rough += w.roughness;
    wet += w.wetness;
    // The painted edge line is ribbed where its roughness is high: the same thrum, one side only.
    const ribbed = w.surface === 'kerb' ? 1 : w.surface === 'paint' ? smoothstep(0.6, 0.85, w.roughness) : 0;
    if (i % 2 === 0) ribsL += ribbed;
    else ribsR += ribbed;
    if (w.surface === 'kerb') kerb++;
    else if (w.surface === 'gravel' || w.surface === 'dirt' || w.surface === 'grass') loose++;
    else if (w.surface === 'concrete') concrete++;
  }
  const contact = grounded / 4;
  const mean = grounded > 0 ? 1 / grounded : 0;
  rough = clamp01(rough * mean);
  wet *= mean;
  const kerbShare = kerb / 4;
  const looseShare = loose / 4;
  const speedDb = db20(speed / REF);

  const rollBase = speed < 1.5 || grounded === 0 ? OFF : Math.min(-20, -26 + speedDb + 6 * rough + 2 * concrete * mean + 3 * enc) + db20(contact);
  out.roll = rollBase === OFF ? OFF : rollBase + db20(Math.sqrt(Math.max(0, 1 - 0.8 * kerbShare - looseShare)));
  out.rollCutoff = 220 + 18 * speed;
  const ribs = ribsL + ribsR;
  out.kerb = ribs > 0.02 && speed > 1.5 ? rollBase + 6 + db20(Math.sqrt(ribs / 4)) : OFF;
  out.kerbPan = ribs > 0.02 ? (0.7 * (ribsR - ribsL)) / ribs : 0;
  out.kerbHz = clamp(speed / 0.45, 4, 160);
  out.gravel = loose > 0 && speed > 1 ? rollBase + 4 + db20(Math.sqrt(looseShare)) : OFF;
  out.stonePing = loose > 0 && rng.next() < 0.6 * speed * looseShare * dt ? rng.range(-30, -22) : OFF;
  mem.tread += (wet - mem.tread) * onePole(wet > mem.tread ? 0.12 : 0.85, dt);
  const tread = mem.tread;
  out.spray = tread > 0.03 && speed > 1.5 && grounded > 0
    ? Math.min(-22, -31 + speedDb + 12 * Math.log10(Math.max(tread, 0.05) / 0.55)) + db20(smoothstep(0.03, 0.12, tread))
    : OFF;

  // Air ---------------------------------------------------------------------
  out.wind = speed < 8 ? OFF : Math.min(-16, -30 + 2 * speedDb) - 3 * enc;
  out.windCentre = 300 + 14.4 * speed;
  mem.buffet += (rng.range(-1, 1) - mem.buffet) * onePole(1 / (2 * Math.PI * 7), dt);
  // The low-passed noise is about a third of its input; scale it back to full swing.
  out.buffet = Math.max(0.15, 1 + (0.15 + 0.35 * Math.min(1, speed / 55)) * clamp(mem.buffet * 2.2, -1, 1));

  // Rain --------------------------------------------------------------------
  // env.rain already falls to 0 in a tunnel; the lower of the two avoids fading twice.
  const rain = clamp01(env.rain);
  const openDb = db20(Math.min(1, (1 - enc) / 0.98));
  mem.sinceTunnel = enc > 0.5 ? 0 : mem.sinceTunnel + dt;
  const back = mem.started && enc <= 0.5 && mem.sinceTunnel < 1.5 ? 3 : 0;
  out.rainRoof = rain > 0.01 ? -36 + 14 * (Math.max(rain, 0.05) - 0.6) + openDb : OFF;
  out.rainGlass = rain > 0.01 ? -40 + 14 * (Math.max(rain, 0.05) - 0.6) + 8 * Math.pow(Math.min(1, speed / 41.7), 0.7) + openDb + back : OFF;
  out.tunnel = enc;
  // Air trapped at the mouth: a soft pressure thump that grows with speed, weaker on the way out.
  const crossed = mem.started && speed > 5 && enc >= 0.5 !== mem.enclosed >= 0.5;
  out.portal = crossed ? Math.min(-14, -21 + speedDb + (enc >= 0.5 ? 0 : -5)) : OFF;
  mem.enclosed = enc;

  // Wipers ------------------------------------------------------------------
  const dir = env.wiperDirection;
  // Each stroke is one recording, from its start to the thump at its end.
  out.wiper = mem.started && dir !== mem.wiperDirection && dir !== 0 ? -30 : OFF;
  mem.wiperDirection = dir;

  // Where the microphone is ----------------------------------------------------
  // Fitted to the level table (section 3); the formula in section 4 stays 7 dB under it at full speed.
  out.rattleBed = speed > 1.5 ? Math.min(-34, -44 + 2.25 * speedDb + 8 * (rough - 0.27)) : OFF;
  applyMount(frame.camera.mount ?? 'head', out);
  out.horn = frame.horn === true;

  // Grip gauge: set against everything that could hide it --------------------
  for (let k = 0; k < 2; k++) {
    const voice = k === 0 ? FRONT : REAR;
    const m = voice.mask;
    const mask =
      power(out.engine + (load > 0 ? m.engineCoast + (m.engineLoad - m.engineCoast) * load : m.engineCoast)) * out.engineRunning +
      power(Math.max(out.roll, out.kerb, out.gravel) + m.roll) + power(out.spray + m.spray) + power(out.wind + m.wind) +
      power(out.rainRoof + m.rain) + power(out.rainGlass + m.rain) + power((frame.music?.playing === false ? OFF : mem.musicDb) + m.music - 18 * out.stereoOutside);
    axle(frame, k * 2, voice, speed, mask, k === 0 ? out.front : out.rear);
  }

  // Barrier -----------------------------------------------------------------
  const scrape = clamp01(v.scrape);
  const scrapeDb = scrape > 0.01 && speed > 0.5 ? -34 + 20 * scrape + db20(clamp01(speed / 5)) : OFF;
  const metal = v.scrapeBarrier === 'guardrail';
  out.scrapeMetal = metal ? scrapeDb : OFF;
  out.scrapeRough = metal ? OFF : scrapeDb;
  out.scrapeRate = 0.8 + 0.4 * Math.min(1, speed / 40);
  out.scrapePan = v.d > 0 ? 0.6 : -0.6;

  // Camera mount ------------------------------------------------------------
  mem.sinceRattle += dt;
  const shake = clamp01(frame.camera.shake);
  // Suspension faster than about 0.35 m/s is a knock the camera clip answers to.
  const knock = Math.max(shake > 0.5 ? shake : 0, smoothstep(0.35, 1.8, bump));
  out.rattle = OFF;
  if (knock > 0.06 && speed > 1 && mem.sinceRattle > 0.09) {
    out.rattle = -34 + 14 * knock + (frame.camera.mount === 'dash' ? 4 : 0);
    mem.sinceRattle = 0;
  }
  out.handbrake = mem.started && v.handbrake > 0.2 && mem.handbrake <= 0.2 ? -30 : OFF;
  mem.handbrake = v.handbrake;

  // An empty parked car still creaks now and then.
  out.cabinTick = OFF;
  mem.sinceTick += dt;
  if (phase === 'standby' && speed < 0.5 && mem.sinceTick > mem.nextTick) {
    out.cabinTick = -46;
    mem.sinceTick = 0;
    mem.nextTick = rng.range(6, 15);
  }
  mem.started = true;
  return out;
}

/** Level of the sound an event makes. */
export function eventLevelDb(e: SimEvent): number {
  switch (e.type) {
    case 'shift':
      return -28;
    case 'impact':
      return clamp(-22 + 20 * Math.log10(Math.max(e.speed, 0.1) / 2), -30, 0);
    case 'bottomOut':
      return Math.min(-10, -26 + 3 * e.speed);
    case 'landing':
      return Math.min(-6, -22 + 3 * e.speed);
  }
}

/** Closing speed above which an impact also stuns the microphone and jolts the tape. */
export const HARD_IMPACT = 6;

const MUSIC_TAPER = 6 / Math.log(1.5);
/** Stereo volume knob 0..1: smooth taper from off at 0, 0 dB at 2/3, +6 dB at 1. */
export const musicKnobDb = (v: number): number => {
  const x = clamp01(v);
  if (x <= 0) return OFF;
  return Math.max(OFF, MUSIC_TAPER * Math.log(1.5 * x));
};
/** Master volume slider 0..1, square law. The default 0.7 is -6 dB. */
export const volumeGain = (v: number): number => clamp01(v) * clamp01(v);
export { dbToGain };
