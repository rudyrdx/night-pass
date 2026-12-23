/** Loads the prepared recordings and fills any gap with a stand-in. */
import { download } from '../core/net.ts';
import { buildEngineBank, type EngineBank } from './dsp/bank.ts';
import { HANDOVER } from './ignition.ts';
import type { RevRange } from './dsp/cabin.ts';
import { parseWav } from './dsp/wav.ts';
import { LOOP_ROLES, SHOT_ROLES, standInBank, standInSfx, type LoopRole, type Role, type ShotRole } from './standin.ts';
import type { EngineBankJson, SfxEntry } from './types.ts';

export interface Sound {
  id: string;
  buffer: AudioBuffer;
  /** Seconds. */
  loopStart: number;
  loopEnd: number;
  /** Loudest 20 ms of a one-shot, linear RMS. Unused for loops. */
  level: number;
}

export interface StartSound {
  /** Mono, at the bank's sample rate. */
  samples: Float32Array;
  sampleRate: number;
  /** Seconds until the engine catches, and until it idles. */
  catches: number;
  idle: number;
}

export interface SoundSet {
  bank: EngineBank;
  range: RevRange;
  loops: Record<LoopRole, Sound>;
  shots: Record<ShotRole, Sound[]>;
  /** Starter and catch in one recording, when the engine bank ships one. */
  start: StartSound | null;
  /** Only ever a recording: no file, no horn. */
  horn: Sound | null;
  /** Which roles are still stand-ins ("engine" included). */
  standIns: string[];
}

/**
 * Which recordings play each role, best first, by manifest id. A role without
 * a recording of its own borrows a real one before it falls back to a stand-in.
 */
const MATCH: Record<Role, RegExp[]> = {
  roll: [/^cabin_roll/],
  kerb: [/^kerb|^rumble/, /^cabin_roll/],
  gravel: [/^gravel(?!_stones)/],
  spray: [/^spray/],
  // The front pair groans: rubber dragged over stone, slowed down. The rear pair hisses: water under rubber.
  scrubLow: [/^scrub_low/, /^gravel(?!_stones)/],
  scrubHigh: [/^scrub_high/, /^spray/],
  squeal: [/^squeal/],
  wind: [/^wind(?!screen)/],
  rainRoof: [/^rain_roof$/, /^rain_roof/],
  rainGlass: [/^rain_glass/],
  rattleBed: [/^rattle_bed/, /^rattle/],
  scrapeMetal: [/^scrape_metal/],
  scrapeRough: [/^scrape_rough/],
  wiper: [/^wiper/],
  impactMetal: [/^impact_metal/],
  impactHard: [/^impact_concrete/, /^impact/],
  impactSoft: [/^impact_soft/, /^suspension_thump/],
  thump: [/^suspension_thump/, /thump/],
  shift: [/^gear_lever/],
  stonePing: [/^gravel_stones/],
  ratchet: [/^handbrake/],
  pop: [/^exhaust_pop/],
  starter: [/^starter/],
};

const isLoop = (r: Role): r is LoopRole => (LOOP_ROLES as readonly string[]).includes(r);

/** Every entry that fits a role, from the first pattern that finds any. */
export function pickEntries(manifest: readonly SfxEntry[], role: Role): SfxEntry[] {
  const kind = isLoop(role) ? 'loop' : 'oneshot';
  for (const re of MATCH[role]) {
    const hits = manifest.filter((e) => e.kind === kind && re.test(e.id));
    if (hits.length > 0) return hits;
  }
  return [];
}

/** Loudest 20 ms, RMS. */
export function burstLevel(x: Float32Array, sampleRate: number): number {
  const w = Math.max(1, Math.round(0.02 * sampleRate));
  let sum = 0, best = 0;
  for (let i = 0; i < x.length; i++) {
    sum += x[i]! * x[i]!;
    if (i >= w) sum -= x[i - w]! * x[i - w]!;
    best = Math.max(best, sum);
  }
  return Math.sqrt(best / w);
}

/** Where a start-up recording stops cranking and starts firing: the steepest rise of its 60 ms loudness. */
export function findCatch(x: Float32Array, sampleRate: number): number {
  const hop = Math.round(0.02 * sampleRate);
  const db: number[] = [];
  for (let i = 0; i + 3 * hop <= x.length; i += hop) {
    let s = 0;
    for (let k = i; k < i + 3 * hop; k++) s += x[k]! * x[k]!;
    db.push(10 * Math.log10(s / (3 * hop) + 1e-9));
  }
  let best = 0, at = 0;
  // Skip the first 0.2 s: the starter engaging is a rise too.
  for (let i = Math.round(0.2 / 0.02); i + 6 < db.length; i++) {
    const rise = db[i + 6]! - db[i]!;
    if (rise > best) {
      best = rise;
      at = i + 3;
    }
  }
  return at * 0.02;
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const r = await download(url);
    // A dev server answers unknown paths with the index page, so check the type too.
    if (!r.ok || (r.headers.get('content-type') ?? '').includes('html')) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const r = await download(url);
  if (!r.ok || (r.headers.get('content-type') ?? '').includes('html')) throw new Error(`cannot load ${url}`);
  return r.arrayBuffer();
}

interface LoadedBank {
  bank: EngineBank;
  range: RevRange;
  start: StartSound | null;
  real: boolean;
}

/** Idle and limiter as given by the car, or the range the recordings cover when nobody says. */
const rangeOf = (json: EngineBankJson, info: RevRange | undefined): RevRange => {
  if (info) return { idleRpm: info.idleRpm, limiterRpm: info.limiterRpm };
  const rpm = json.grains.map((g) => g.rpm);
  return { idleRpm: Math.min(...rpm), limiterRpm: Math.max(...rpm) };
};

function standInEngine(info: RevRange | undefined): LoadedBank {
  const s = standInBank();
  const range = rangeOf(s.json, info);
  return { bank: buildEngineBank(s.json, s.load, s.overrun, null, range), range, start: null, real: false };
}

async function loadBank(base: string, info: RevRange | undefined): Promise<LoadedBank> {
  const json = await fetchJson<EngineBankJson>(`${base}engine/bank.json`);
  if (json) {
    try {
      const wav = async (file: string): Promise<Float32Array> => parseWav(await fetchBytes(`${base}engine/${file}`)).channels[0]!;
      const [load, overrun, free] = await Promise.all([
        wav(json.files.load), wav(json.files.overrun), json.files.free ? wav(json.files.free) : Promise.resolve(null),
      ]);
      const range = rangeOf(json, info);
      let start: StartSound | null = null;
      if (json.files.start) {
        const w = parseWav(await fetchBytes(`${base}engine/${json.files.start}`));
        const samples = w.channels[0]!;
        const catches = json.startCatch ?? json.start?.catches ?? findCatch(samples, w.sampleRate);
        start = { samples, sampleRate: w.sampleRate, catches, idle: json.startIdle ?? json.start?.idle ?? samples.length / w.sampleRate - HANDOVER };
      }
      return { bank: buildEngineBank(json, load, overrun, free, range), range, start, real: true };
    } catch (e) {
      console.error('Engine recordings could not be used, playing the stand-in:', e);
    }
  }
  return standInEngine(info);
}

export async function loadSounds(ctx: BaseAudioContext, base: string, info: RevRange | undefined, forceStandIns = false): Promise<SoundSet> {
  const standIns: string[] = [];
  const raw = forceStandIns ? null : await fetchJson<SfxEntry[] | { sounds: SfxEntry[] }>(`${base}sfx/manifest.json`);
  const manifest: SfxEntry[] = Array.isArray(raw) ? raw : (raw?.sounds ?? []);

  const decoded = new Map<string, Promise<AudioBuffer>>();
  const decode = (file: string): Promise<AudioBuffer> => {
    let p = decoded.get(file);
    if (!p) decoded.set(file, (p = fetchBytes(`${base}sfx/${file}`).then((b) => ctx.decodeAudioData(b))));
    return p;
  };
  const toSound = async (e: SfxEntry): Promise<Sound | null> => {
    try {
      const buffer = await decode(e.file);
      // Loop points are in samples of the 48 kHz source.
      const rate = 48000;
      return {
        id: e.id,
        buffer,
        loopStart: (e.loopStart ?? 0) / rate,
        loopEnd: e.loopEnd ? Math.min(e.loopEnd / rate, buffer.duration) : buffer.duration,
        level: burstLevel(buffer.getChannelData(0), buffer.sampleRate),
      };
    } catch (err) {
      console.error(`Sound "${e.id}" could not be loaded:`, err);
      return null;
    }
  };
  const standIn = (role: Role): Sound => {
    standIns.push(role);
    const s = standInSfx(role, ctx.sampleRate);
    const buffer = ctx.createBuffer(1, s.samples.length, ctx.sampleRate);
    buffer.copyToChannel(s.samples as Float32Array<ArrayBuffer>, 0);
    return { id: s.entry.id, buffer, loopStart: 0, loopEnd: buffer.duration, level: burstLevel(s.samples, ctx.sampleRate) };
  };

  const bankJob = forceStandIns ? Promise.resolve(standInEngine(info)) : loadBank(base, info);

  const loops = {} as Record<LoopRole, Sound>;
  const shots = {} as Record<ShotRole, Sound[]>;
  await Promise.all([
    ...LOOP_ROLES.map(async (role) => {
      const e = pickEntries(manifest, role)[0];
      loops[role] = (e && (await toSound(e))) || standIn(role);
    }),
    ...SHOT_ROLES.map(async (role) => {
      const found = (await Promise.all(pickEntries(manifest, role).slice(0, 8).map(toSound))).filter((s): s is Sound => s !== null);
      shots[role] = found.length > 0 ? found : [standIn(role)];
    }),
  ]);
  const hornEntry = manifest.find((x) => x.id === 'horn');
  const horn = hornEntry ? await toSound(hornEntry) : null;
  const { bank, range, start, real } = await bankJob;
  // A recorded start makes the separate starter sound unnecessary.
  if (start && standIns.includes('starter')) standIns.splice(standIns.indexOf('starter'), 1);
  if (!real) standIns.unshift('engine');
  return { bank, range, start, loops, shots, horn, standIns };
}
