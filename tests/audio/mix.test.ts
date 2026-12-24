import { describe, expect, it } from 'vitest';
import type { SimEvent } from '../../src/core/types.ts';
import { applyState, STATES } from '../../src/audio/checks.ts';
import { computeMix, createTargets, eventLevelDb, FRONT, gripOver, gripUse, MixMemory, musicKnobDb, OFF, volumeGain, type MixTargets } from '../../src/audio/mix.ts';
import { DEMO_INFO, neutralFrame, setWheels } from '../../src/audio/script.ts';
import { stumble } from '../../src/audio/ignition.ts';
import { LapTones } from '../../src/audio/tones.ts';

type Frame = ReturnType<typeof neutralFrame>;
/** Run one frame setup for a while and return the settled targets. */
function settle(setup: (f: Frame) => void, seconds = 3, mem = new MixMemory(DEMO_INFO)): MixTargets {
  const f = neutralFrame();
  const out = createTargets();
  for (let t = 0; t < seconds; t += f.dt) {
    f.vehicle.time = t;
    setup(f);
    computeMix(f, mem, out);
  }
  return out;
}

describe('levels of audio-design.md, section 3', () => {
  const near = (a: number, b: number): void => {
    expect(Math.abs(a - b)).toBeLessThanOrEqual(2);
  };
  it('parked', () => {
    const m = settle((f) => applyState(f, STATES.parked));
    near(m.engine, -33);
    near(m.rainRoof, -36);
    near(m.rainGlass, -40);
    for (const x of [m.roll, m.spray, m.wind, m.rattleBed, m.front.scrub, m.rear.squeal]) expect(x).toBe(OFF);
  });
  it('cruise', () => {
    const m = settle((f) => applyState(f, STATES.cruise));
    near(m.engine, -25);
    near(m.roll, -26);
    near(m.spray, -31);
    near(m.wind, -30);
    near(m.rainGlass, -34);
  });
  it('full load', () => {
    const m = settle((f) => applyState(f, STATES.full));
    near(m.engine, -12);
    near(m.roll, -22);
    near(m.spray, -27);
    near(m.wind, -23);
    near(m.rainGlass, -32);
  });
});

describe('grip gauge', () => {
  const at = (slide: number, which: 'front' | 'rear', load = 1): MixTargets =>
    settle((f) => {
      applyState(f, { ...STATES.full, load });
      setWheels(f, { slide: 0.3, slideSpeed: 0 });
      setWheels(f, { slide, slideSpeed: 4 * slide * slide }, which);
    }, 0.2);

  it('starts at about 70% of the limit', () => {
    expect(gripUse(0.65)).toBe(0);
    expect(gripUse(0.75)).toBeGreaterThan(0.1);
    expect(gripUse(1)).toBeCloseTo(1);
    expect(gripOver(0.95)).toBe(0);
    expect(at(0.65, 'front').front.scrub).toBe(OFF);
    expect(at(0.75, 'front').front.scrub).toBeGreaterThan(OFF);
  });

  it('rises in level and pitch all the way, and squeals past the limit', () => {
    let last = at(0.72, 'rear').rear;
    last = { ...last };
    for (let s = 0.76; s < 1.41; s += 0.04) {
      const now = { ...at(s, 'rear').rear };
      expect(now.scrub).toBeGreaterThanOrEqual(last.scrub - 0.01);
      expect(now.scrubHz).toBeGreaterThanOrEqual(last.scrubHz);
      expect(now.scrubRate).toBeGreaterThanOrEqual(last.scrubRate);
      last = now;
    }
    expect(at(0.95, 'rear').rear.squeal).toBe(OFF);
    expect(at(1.3, 'rear').rear.squeal).toBeGreaterThan(-32);
  });

  it('tells front from rear, and left from right', () => {
    const m = at(1, 'front');
    expect(m.front.scrub).toBeGreaterThan(OFF);
    expect(m.rear.scrub).toBe(OFF);
    const f = m.front.scrubHz * m.front.scrubRate;
    const r = at(1, 'rear').rear;
    expect((r.scrubHz * r.scrubRate) / f).toBeGreaterThan(2.5);
    const side = settle((x) => {
      applyState(x, STATES.cruise);
      setWheels(x, { slide: 1, slideSpeed: 3 }, 1);
    }, 0.2);
    expect(side.front.pan).toBeGreaterThan(0.5);
  });

  it('gets louder with the engine, so full throttle does not hide it', () => {
    expect(at(1, 'front', 1).front.scrub).toBeGreaterThan(at(1, 'front', 0).front.scrub + 3);
  });

  it('is never under the stereo in its own band at the limit', () => {
    const run = (db: number): number => {
      const mem = new MixMemory(DEMO_INFO);
      mem.musicDb = db;
      return settle((f) => {
        applyState(f, STATES.parked);
        f.vehicle.speed = 12;
        setWheels(f, { slide: 1, slideSpeed: 3 }, 'front');
      }, 0.2, mem).front.scrub;
    };
    // -26 dBFS is the default knob, -20 is as loud as it goes.
    for (const db of [-26, -20]) expect(run(db)).toBeGreaterThanOrEqual(db + FRONT.mask.music);
  });

  it('says nothing for a wheel in the air', () => {
    const m = settle((f) => {
      applyState(f, STATES.cruise);
      setWheels(f, { slide: 1.4, slideSpeed: 5 });
      for (const w of f.vehicle.wheels) w.grounded = false;
    }, 0.2);
    expect(m.front.scrub).toBe(OFF);
    expect(m.roll).toBe(OFF);
  });
});

describe('road and tunnel', () => {
  it('buzzes on the ribbed edge line, on that side only', () => {
    const m = settle((f) => {
      applyState(f, STATES.cruise);
      setWheels(f, { surface: 'paint', roughness: 0.9 }, 1);
      setWheels(f, { surface: 'paint', roughness: 0.9 }, 3);
    });
    expect(m.kerb).toBeGreaterThan(-26);
    expect(m.kerbPan).toBeGreaterThan(0.5);
    expect(m.kerbHz).toBeCloseTo(100 / 3.6 / 0.45, 0);
    const smooth = settle((f) => {
      applyState(f, STATES.cruise);
      setWheels(f, { surface: 'paint', roughness: 0.12 });
    });
    expect(smooth.kerb).toBe(OFF);
  });

  it('thumps at the mouth, faster is louder, and dries the tyres over seconds', () => {
    const enter = (kmh: number): { thump: number; spray: number[]; rain: number } => {
      const mem = new MixMemory(DEMO_INFO);
      const f = neutralFrame();
      const out = createTargets();
      let thump = OFF;
      const spray: number[] = [];
      for (let t = 0; t < 7; t += f.dt) {
        const inside = t >= 2;
        applyState(f, { ...STATES.cruise, kmh, enclosed: inside ? 1 : 0, rain: inside ? 0 : 0.6, wetness: inside ? 0 : 0.55 });
        f.vehicle.time = t;
        computeMix(f, mem, out);
        thump = Math.max(thump, out.portal);
        if (inside) spray.push(out.spray);
      }
      return { thump, spray, rain: out.rainRoof };
    };
    const a = enter(60), b = enter(140);
    expect(b.thump).toBeGreaterThan(a.thump + 5);
    expect(a.rain).toBeLessThan(-100);
    const at = (s: number): number => b.spray[Math.round(s * 72)]!;
    expect(at(0.5)).toBeGreaterThan(-36);
    expect(at(1.5)).toBeGreaterThan(OFF);
    expect(at(1.5)).toBeLessThan(at(0.5) - 3);
    expect(at(3.2)).toBe(OFF);
  });

  it('does not mistake a restart for an event', () => {
    const mem = new MixMemory(DEMO_INFO);
    settle((f) => applyState(f, { ...STATES.cruise, enclosed: 1 }), 1, mem);
    const f = neutralFrame();
    applyState(f, STATES.cruise);
    f.vehicle.time = 0;
    const out = computeMix(f, mem, createTargets());
    expect(out.portal).toBe(OFF);
    expect(out.puddleLeft).toBe(OFF);
  });
});

describe('ignition', () => {
  const run = (startIdle: number, throttleAt = Infinity): { crank: number[]; heard: number[]; over: number[]; rpm: number[] } => {
    const mem = new MixMemory(DEMO_INFO, startIdle);
    const f = neutralFrame();
    const out = createTargets();
    const r = { crank: [] as number[], heard: [] as number[], over: [] as number[], rpm: [] as number[] };
    for (let i = 0; i < 72 * 7; i++) {
      const t = i / 72;
      const state = t < 1 ? 'standby' : t < 1.7 ? 'cranking' : 'running';
      f.ignition = { state, time: 0 };
      f.vehicle.time = t;
      f.vehicle.engine.running = state === 'running';
      f.vehicle.engine.throttle = t > throttleAt ? 1 : 0;
      computeMix(f, mem, out);
      if (out.crank) r.crank.push(t);
      if (out.startOver) r.over.push(t);
      r.heard.push(out.engineRunning);
      r.rpm.push(out.engineRpm);
    }
    return r;
  };
  it('is silent in standby, cranks once, then hands the recording over to idle', () => {
    const r = run(2.75);
    expect(r.crank).toHaveLength(1);
    expect(r.heard[36]).toBe(0);
    expect(r.heard[72 * 3]).toBe(0);
    expect(r.heard[72 * 5]).toBe(1);
  });
  it('gives way at once when the driver pulls away', () => {
    const r = run(2.75, 2.2);
    expect(r.over).toHaveLength(1);
    expect(r.heard[Math.round(72 * 2.45)]).toBe(1);
  });
  it('stumbles into idle when there is no recording', () => {
    const r = run(0);
    const after = r.rpm.slice(Math.round(72 * 1.7), Math.round(72 * 3));
    expect(Math.max(...after)).toBeGreaterThan(1200);
    expect(Math.min(...after.slice(20))).toBeLessThan(760);
    expect(stumble(2)).toBe(1);
  });
  it('does not replay the start for a car that is already running', () => {
    const m = settle(() => undefined, 0.1);
    expect(m.engineRunning).toBe(1);
    expect(m.engineRpm).toBe(DEMO_INFO.idleRpm);
  });
});

describe('limiter', () => {
  it('keeps the engine at full voice although the sim has shut the throttle', () => {
    const m = settle((f) => {
      applyState(f, { kmh: 100, rpm: 6500, load: -0.8 });
      f.vehicle.engine.limiter = true;
      f.controls.throttle = 1;
    });
    expect(m.engine).toBeGreaterThan(-12);
    expect(m.engineLoad).toBeGreaterThanOrEqual(0.9);
    expect(m.engineLimiter).toBe(1);
  });
  it('lets go at once when the driver lifts, although the sim still holds the flag', () => {
    const m = settle((f) => {
      applyState(f, { kmh: 100, rpm: 6400, load: -0.8 });
      f.vehicle.engine.limiter = true;
    });
    expect(m.engine).toBeLessThan(-20);
    expect(m.engineLimiter).toBe(0);
  });
});

describe('pops', () => {
  const count = (rpm: number, load: (t: number) => number, limiter = false): number => {
    const mem = new MixMemory(DEMO_INFO);
    const f = neutralFrame();
    const out = createTargets();
    let n = 0;
    for (let t = 0; t < 40; t += f.dt) {
      applyState(f, { kmh: 80, rpm, load: load(t) });
      f.vehicle.engine.limiter = limiter;
      f.controls.throttle = limiter ? 1 : 0;
      f.vehicle.time = t;
      if (computeMix(f, mem, out).pops > 0) n++;
    }
    return n;
  };
  const onOff = (t: number): number => (t % 1 < 0.5 ? 1 : -0.8);
  it('come now and then after a lift from high revs', () => {
    // 40 lifts at 30%.
    expect(count(5500, onOff)).toBeGreaterThan(4);
    expect(count(5500, onOff)).toBeLessThan(22);
  });
  it('never come from low revs or on the throttle', () => {
    expect(count(3500, onOff)).toBe(0);
    expect(count(5500, () => 1)).toBe(0);
  });
  it('are sprinkled over a held limiter', () => {
    expect(count(6500, () => 0.2, true)).toBeGreaterThan(20);
  });
});

describe('camera mounts', () => {
  const at = (mount: 'head' | 'dash' | 'bumper'): MixTargets =>
    settle((f) => {
      applyState(f, STATES.cruise);
      f.camera.mount = mount;
      setWheels(f, { slide: 1, slideSpeed: 3 }, 'front');
    });
  it('outside is all road and wind, with no rain on glass and the stereo through the bodywork', () => {
    const head = at('head'), bumper = at('bumper');
    expect(bumper.wind - head.wind).toBeCloseTo(10);
    expect(bumper.engineTone.cutoff).toBe(6000);
    expect(bumper.rainRoof).toBe(OFF);
    expect(bumper.wiper).toBe(OFF);
    expect(bumper.stereoOutside).toBe(1);
    // The grip gauge is set against the louder road, so it is not lost out there.
    expect(bumper.front.scrub).toBeGreaterThan(head.front.scrub + 3);
  });
  it('on the dash is closer to the glass', () => {
    expect(at('dash').rainGlass - at('head').rainGlass).toBeCloseTo(3);
  });
});

describe('events and tones', () => {
  it('scales an impact with its speed, up to full scale', () => {
    const hit = (speed: number): SimEvent => ({ type: 'impact', speed, position: [0, 0, 0], normal: [1, 0, 0], barrier: 'wall' });
    expect(eventLevelDb(hit(0.1))).toBe(-30);
    expect(eventLevelDb(hit(2))).toBeCloseTo(-22);
    expect(eventLevelDb(hit(6))).toBeCloseTo(-12.5, 0);
    expect(eventLevelDb(hit(60))).toBe(0);
  });

  it('gives one tone at a split and follows the rating at the line', () => {
    const t = new LapTones();
    const lap = (rating: 'best' | 'close' | 'other', order: 'split first' | 'lap first' = 'split first'): string | null => {
      const events = [
        { type: 'sector', index: 2, time: 40, delta: null },
        { type: 'lapEnd', result: { rating } },
        // The contract's plain event comes along too; it must not add a tone of its own.
        { type: 'lap', lap: { time: 130, sectors: [], valid: true }, best: rating === 'best' },
      ] as const;
      for (const e of order === 'split first' ? events : [...events].reverse()) t.on(e as never);
      return t.take();
    };
    t.on({ type: 'split' });
    expect(t.takeCrossing()).toBe(true);
    expect(t.takeCrossing()).toBe(false);
    expect(t.take()).toBe('split');
    expect(t.take()).toBeNull();
    for (const order of ['split first', 'lap first'] as const) {
      expect(lap('best', order)).toBe('best');
      expect(lap('close', order)).toBe('close');
      expect(lap('other', order)).toBeNull();
    }
    expect(t.takeCrossing()).toBe(true);
  });

  it('maps the two volume knobs', () => {
    expect(musicKnobDb(0)).toBe(OFF);
    expect(musicKnobDb(0.01)).toBeLessThan(-50);
    expect(musicKnobDb(0.05)).toBeLessThan(-30);
    expect(musicKnobDb(0.01)).toBeLessThan(musicKnobDb(0.05));
    expect(musicKnobDb(0.05)).toBeLessThan(musicKnobDb(0.25));
    expect(musicKnobDb(0.25)).toBeLessThan(musicKnobDb(2 / 3));
    expect(musicKnobDb(2 / 3)).toBeCloseTo(0);
    expect(musicKnobDb(1)).toBeCloseTo(6);
    expect(20 * Math.log10(volumeGain(0.7))).toBeCloseTo(-6.2, 1);
  });
});
