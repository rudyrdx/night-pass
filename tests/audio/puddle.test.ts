import { describe, expect, it } from 'vitest';
import { computeMix, createTargets, MixMemory, OFF } from '../../src/audio/mix.ts';
import { DEMO_INFO, neutralFrame } from '../../src/audio/script.ts';
import { DEFAULT_GLASS, Glass } from '../../src/weather/glass.ts';
import { GlassWater } from '../../src/weather/water.ts';

/**
 * Drives the audio mix and the real water on the windscreen through the same frames, and notes the
 * moments at which each of them has a puddle hit.
 */
function drive(seconds: number, fps: number, at: (t: number) => { left: number; right: number; speed: number; cut?: boolean }) {
  const glass = new Glass(DEFAULT_GLASS);
  const water = new GlassWater(glass.spec, glass.panes);
  const mem = new MixMemory(DEMO_INFO);
  const frame = neutralFrame();
  const out = createTargets();
  const heard: string[] = [];
  const seen: string[] = [];
  let age = 60;
  let clock = 0;
  frame.dt = 1 / fps;
  for (let i = 0; i < seconds * fps; i++) {
    const { left, right, speed, cut } = at(i / fps);
    if (cut) {
      // A restart: the simulation's clock starts again and the assembler tells the weather.
      clock = 0;
      water.cut();
      age = 60;
    }
    clock += frame.dt;
    frame.vehicle.time = clock;
    frame.vehicle.speed = speed;
    frame.vehicle.localVelocity[2] = -speed;
    frame.vehicle.wheels.forEach((w, k) => {
      w.grounded = true;
      w.wetness = k % 2 === 0 ? left : right;
    });
    water.update({ dt: frame.dt, rain: 0.5, speed, sideways: 0, lateral: 0, wiper: 0, wetLeft: left, wetRight: right, closeA: NaN, closeB: NaN });
    computeMix(frame, mem, out);
    if (out.puddleLeft > OFF || out.puddleRight > OFF) heard.push(i.toString());
    // The picture's age goes back to zero in the frame of a new hit.
    if (water.sheet.age < age) seen.push(i.toString());
    age = water.sheet.age;
  }
  return { heard, seen };
}

/** One value over a stretch of time, another outside it. */
const during = (t: number, from: number, to: number, inside: number, outside: number): number => (t >= from && t < to ? inside : outside);

describe('puddle whoosh', () => {
  it('comes in the same frame as the sheet of water on the windscreen, at any frame rate', () => {
    for (const fps of [30, 60, 72, 144]) {
      const { heard, seen } = drive(20, fps, (t) => {
        // Real puddles at 2, 5 (too soon after the first) and 12 s; damp ruts all the way.
        const wet = Math.max(during(t, 2, 2.6, 1, 0), during(t, 5, 5.6, 1, 0), during(t, 12, 12.6, 1, 0), 0.8 + 0.15 * Math.sin(9 * t));
        return { left: wet, right: wet, speed: 25 };
      });
      expect(seen, `${fps} frames a second`).toHaveLength(2);
      expect(heard, `${fps} frames a second`).toEqual(seen);
    }
  });

  it('stays away with the damp ruts, a splash too short, or a car too slow', () => {
    expect(drive(10, 72, (t) => ({ left: 0.9 + 0.07 * Math.sin(5 * t), right: 0.95, speed: 30 }))).toEqual({ heard: [], seen: [] });
    expect(drive(10, 72, (t) => ({ left: during(t % 1, 0, 0.12, 1, 0.5), right: 0.5, speed: 30 }))).toEqual({ heard: [], seen: [] });
    expect(drive(10, 72, () => ({ left: 1, right: 1, speed: 18 }))).toEqual({ heard: [], seen: [] });
  });

  it('forgets the puddle at a restart, as the picture does', () => {
    const { heard, seen } = drive(8, 72, (t) => ({ left: during(t, 1, 6, 1, 0.4), right: 0.4, speed: 25, cut: Math.abs(t - 3) < 0.005 }));
    expect(seen).toHaveLength(2);
    expect(heard).toEqual(seen);
  });

  it('is silent on the bumper, where there is no windscreen', () => {
    const mem = new MixMemory(DEMO_INFO);
    const frame = neutralFrame();
    const out = createTargets();
    frame.camera.mount = 'bumper';
    frame.vehicle.localVelocity[2] = -25;
    for (const w of frame.vehicle.wheels) w.wetness = 1;
    for (let i = 0; i < 100; i++) {
      frame.vehicle.time += frame.dt;
      computeMix(frame, mem, out);
      expect(out.puddleLeft).toBe(OFF);
    }
  });
});
