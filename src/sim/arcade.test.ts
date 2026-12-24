/** The Arcade car: how a slide is asked for, what the keys do in it, how it ends, and what it must not touch. */
import { describe, expect, it } from 'vitest';
import type { Assists, Controls, Track, VehicleSim } from '../core/types.ts';
import { wayOf } from './arcade.ts';
import { createVehicleSim } from './index.ts';
import { applyCurve, DEFAULT_PAD_SETTINGS } from '../input/pad.ts';
import { events, finite, keys, run, slideAngle, yawRate } from '../../tests/sim/probe.ts';
import { straight } from '../../tests/sim/tracks.ts';

const WET = 0.75;
const DEG = 180 / Math.PI;
const ARCADE: Partial<Assists> = { drive: 'arcade' };

function car(kmh: number, o: { grip?: number; hp?: number; track?: Track; aids?: Partial<Assists> } = {}): { sim: VehicleSim; c: Controls } {
  const sim = createVehicleSim(o.track ?? straight({ grip: o.grip ?? WET }), { assists: o.aids ?? ARCADE, power: o.hp });
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  return { sim, c: keys() };
}
/** Slide angle in degrees, + = the slide of a right-hand bend. */
const slide = (sim: VehicleSim): number => -slideAngle(sim) * DEG;
const speed = (sim: VehicleSim): number => Math.hypot(sim.state.velocity[0], sim.state.velocity[2]);
const course = (sim: VehicleSim): number => Math.atan2(sim.state.velocity[0], -sim.state.velocity[2]) * DEG;

/** Turn in, tap the handbrake, let go of the steering: throttle down and nothing else. */
function sliding(kmh: number, side: 1 | -1 = 1, seconds = 1.5, o: Parameters<typeof car>[1] = {}): { sim: VehicleSim; c: Controls } {
  const { sim, c } = car(kmh, o);
  c.throttle = 1;
  run(sim, 0.5 + seconds, c, (t) => {
    c.steer = t < 0.5 ? side : 0;
    c.handbrake = t > 0.15 && t < 0.35 ? 1 : 0;
  });
  return { sim, c };
}

describe('getting in', () => {
  it.each([50, 80, 110])('a tap of the handbrake while turning in, at %i km/h, to either side', (kmh) => {
    for (const side of [1, -1] as const) expect(slide(sliding(kmh, side, 1).sim) * side).toBeGreaterThan(25);
  });

  it.each([50, 80, 110])('lifting off and turning in hard, at %i km/h', (kmh) => {
    const { sim, c } = car(kmh);
    run(sim, 2, c, (t) => {
      c.throttle = t < 0.4 || t > 1 ? 1 : 0;
      c.steer = t > 0.45 && t < 1.2 ? -1 : 0;
    });
    expect(slide(sim)).toBeLessThan(-25);
  });

  it.each([80, 130, 400])('full throttle out of a slow bend, with %i hp', (hp) => {
    const { sim, c } = car(50, { hp });
    c.steer = 1;
    const at = run(sim, 4, c, (t) => {
      c.throttle = t < 0.8 ? 0 : 1;
      return slide(sim) > 20;
    });
    expect(at - 0.8).toBeLessThan(2);
  });

  it('is asked for, never given: braking into a bend, a tap at speed and short presses stay on the tyres', () => {
    const { sim, c } = car(90);
    let most = 0;
    run(sim, 8, c, (t) => {
      c.brake = t < 1 ? 1 : 0;
      c.steer = t > 0.5 && t < 1.8 ? 1 : t > 2.5 && (t * 2) % 1 < 0.4 ? 1 : 0;
      c.throttle = t > 1.5 ? 1 : 0;
      most = Math.max(most, Math.abs(slide(sim)));
    });
    expect(most).toBeLessThan(9);
  });

  it('lets go of a tail that leans out when the key is eased in time', () => {
    const { sim, c } = car(45);
    c.steer = 1;
    c.throttle = 1;
    const at = run(sim, 3, c, () => slide(sim) > 7);
    expect(at).toBeLessThan(1.6);
    c.steer = 0;
    let most = 0;
    run(sim, 1.5, c, () => void (most = Math.max(most, slide(sim))));
    expect(most).toBeLessThan(14);
    expect(Math.abs(slide(sim))).toBeLessThan(3);
  });
});

describe('in the slide', () => {
  it.each([50, 70, 90])('throttle down and no key: angle, speed and arc stay as they are, at %i km/h', (kmh) => {
    const { sim, c } = sliding(kmh, 1, 2);
    const v = speed(sim);
    let [low, high] = [90, 0];
    run(sim, 4, c, () => {
      low = Math.min(low, slide(sim));
      high = Math.max(high, slide(sim));
    });
    expect(low).toBeGreaterThan(28);
    expect(high).toBeLessThan(40);
    expect(speed(sim) / v).toBeGreaterThan(0.9);
    expect(speed(sim) / v).toBeLessThan(1.05);
  });

  it('the key into the bend opens it, the other closes it, both turn the way at once', () => {
    const after = (steer: number) => {
      const { sim, c } = sliding(65);
      const before = course(sim);
      c.steer = steer;
      run(sim, 0.3, c);
      return { slide: slide(sim), turned: course(sim) - before };
    };
    const [none, into, against] = [after(0), after(1), after(-1)];
    expect(into.slide).toBeGreaterThan(none.slide + 4);
    expect(against.slide).toBeLessThan(none.slide - 4);
    expect(into.turned).toBeGreaterThan(none.turned * 1.08);
    expect(against.turned).toBeLessThan(none.turned * 0.92);
  });

  it('the throttle up closes it and turns the car tighter while it does', () => {
    const after = (foot: number) => {
      const { sim, c } = sliding(70);
      const before = course(sim);
      let way = 0;
      c.throttle = foot;
      run(sim, 0.6, c, () => void (way += speed(sim) / 120));
      return { slide: slide(sim), tighter: (course(sim) - before) / way };
    };
    expect(after(0).slide).toBeLessThan(after(1).slide - 10);
    expect(after(0).tighter).toBeGreaterThan(after(1).tighter);
  });

  it('is comfortable to about 60 degrees; a key held on and on opens it further, and it still holds', () => {
    for (const kmh of [65, 95]) {
      const { sim, c } = sliding(kmh);
      c.steer = 1;
      run(sim, 1.2, c);
      expect(slide(sim)).toBeGreaterThan(50);
      expect(slide(sim)).toBeLessThan(64);
      let most = 0;
      run(sim, 5, c, () => void (most = Math.max(most, slide(sim))));
      expect(most).toBeGreaterThan(66);
      expect(most).toBeLessThan(76);
    }
  });

  it('goes round when the handbrake is kept on with the steering over', () => {
    const { sim, c } = sliding(80);
    c.steer = c.handbrake = 1;
    expect(run(sim, 4, c, () => Math.abs(slide(sim)) > 85)).toBeLessThan(3);
  });

  it('goes over to the other side with the other key and a short lift', () => {
    for (const kmh of [50, 70, 100]) {
      const { sim, c } = sliding(kmh);
      c.steer = -1;
      const time = run(sim, 2, c, (t) => {
        c.throttle = t < 0.25 ? 0 : 1;
        return slide(sim) < -20;
      });
      expect(time, `${kmh} km/h`).toBeGreaterThan(0.4);
      expect(time, `${kmh} km/h`).toBeLessThan(1);
      c.steer = 0;
      run(sim, 2, c);
      expect(slide(sim), `${kmh} km/h`).toBeLessThan(-28);
    }
  });

  it('bends its way by the grip there is', () => {
    const arc = (grip: number) => {
      const { sim } = sliding(60, 1, 2, { grip });
      return speed(sim) / yawRate(sim);
    };
    expect(arc(0.55)).toBeGreaterThan(arc(0.75) * 1.25);
    expect(arc(1)).toBeLessThan(arc(0.75) * 0.85);
  });

  it('does nothing in the air', () => {
    const { sim, c } = sliding(70, 1, 1.5, { track: straight({ grip: WET, bump: (s) => (s > 35 ? 0 : 1.2) }) });
    let checked = 0;
    run(sim, 2, c, () => {
      if (sim.state.wheels.some((w) => w.grounded)) return;
      checked++;
      expect(Math.hypot(sim.state.localAcceleration[0], sim.state.localAcceleration[2])).toBeLessThan(6);
    });
    expect(checked).toBeGreaterThan(5);
  });
});

describe('on a stick, the same car by degrees', () => {
  /** What the car gets when the thumb is this far over: the game bends a stick's signal, at first like this. */
  const thumb = (way: number) => applyCurve(DEFAULT_PAD_SETTINGS.steeringCurve, way);

  it('knows where the thumb is', () => {
    for (let way = -1; way <= 1; way += 0.05) expect(wayOf(thumb(way))).toBeCloseTo(way, 4);
  });

  /** Into a slide with a tap of the handbrake, then the stick kept in one place. */
  const held = (kmh: number, stick: number, seconds = 2.5) => {
    const { sim, c } = car(kmh);
    c.analog = true;
    c.throttle = 1;
    c.steer = thumb(0.7);
    run(sim, 0.9, c, (t) => void (c.handbrake = t > 0.15 && t < 0.35 ? 1 : 0));
    c.steer = thumb(stick);
    run(sim, seconds, c);
    return { sim, c };
  };

  it.each([45, 70, 100])('the place of the stick is the angle, from one end to the other, at %i km/h', (kmh) => {
    const angles = [-0.4, -0.2, 0, 0.3, 0.6, 1].map((u) => slide(held(kmh, u).sim));
    for (let i = 1; i < angles.length; i++) expect(angles[i]).toBeGreaterThan(angles[i - 1]! + 5);
    expect(angles[0]).toBeGreaterThan(9);
    expect(angles[5]).toBeGreaterThan(55);
  });

  it('gives what the keys give where the keys can be: nothing pressed, and the key into the bend', () => {
    for (const kmh of [50, 80]) {
      const { sim, c } = sliding(kmh, 1, 2.5);
      expect(slide(held(kmh, 0).sim)).toBeCloseTo(slide(sim), -0.5);
      c.steer = 1;
      run(sim, 1.4, c);
      const full = held(kmh, 1, 1.4).sim;
      expect(Math.abs(slide(full) - slide(sim))).toBeLessThan(5);
      expect(speed(full) / speed(sim)).toBeGreaterThan(0.85);
    }
  });

  it.each([45, 70])('starts with the stick over and the trigger down, sooner than the keys do, at %i km/h', (kmh) => {
    const time = (analog: boolean) => {
      const { sim, c } = car(kmh);
      Object.assign(c, { analog, throttle: 1, steer: 1 });
      return run(sim, 3, c, () => slide(sim) > 15);
    };
    expect(time(true)).toBeLessThan(0.7);
    expect(time(true)).toBeLessThan(time(false));
  });

  it('a stick half over drives round a bend on its tyres', () => {
    const { sim, c } = car(60);
    Object.assign(c, { analog: true, throttle: 0.7, steer: thumb(0.55) });
    let most = 0;
    run(sim, 4, c, () => void (most = Math.max(most, Math.abs(slide(sim)))));
    expect(most).toBeLessThan(6);
  });

  it('held right over for as long as you like it stays at a big angle', () => {
    for (const kmh of [50, 90]) {
      const { sim } = held(kmh, 1, 7);
      expect(slide(sim)).toBeGreaterThan(50);
      expect(slide(sim)).toBeLessThan(66);
    }
  });

  it('thrown across it swings to the other side, with a lift and without', () => {
    for (const lift of [0, 0.25]) {
      const { sim, c } = held(70, 0.2, 0.8);
      c.steer = thumb(-0.95);
      const time = run(sim, 2, c, (t) => {
        c.throttle = t < lift ? 0 : 1;
        return slide(sim) < -30;
      });
      expect(time).toBeLessThan(1);
    }
  });

  it('a slide that is over stays over, though the stick is not quite back in the middle', () => {
    for (const rest of [0.5, 0.2, -0.2, -0.5]) {
      const { sim, c } = held(65, 0.2, 0.8);
      // Let go to end it, then on the trigger again with the thumb a little off the middle.
      c.steer = thumb(rest);
      c.throttle = 0;
      run(sim, 1.3, c);
      c.throttle = 1;
      let most = 0;
      run(sim, 3, c, (t) => void (t > 0.4 && (most = Math.max(most, Math.abs(slide(sim))))));
      expect(most, `stick at ${rest}`).toBeLessThan(9);
    }
  });
});

describe('swinging from one slide into the other', () => {
  const way = (x: number) => applyCurve(DEFAULT_PAD_SETTINGS.steeringCurve, x);
  /** In a slide round a right-hand bend, thumb a little into it, or keys and nothing pressed. */
  const ready = (kmh: number, stick: boolean) => {
    const { sim, c } = car(kmh);
    Object.assign(c, { analog: stick, throttle: 1, steer: way(0.75) });
    run(sim, 2, c, (t) => {
      if (t > 0.7) c.steer = stick ? way(0.35) : 0;
      c.handbrake = t > 0.3 && t < 0.5 ? 1 : 0;
    });
    return { sim, c };
  };
  /** The thumb goes to `to` at the pace of a thumb, or the key is there at once; `trigger` over time. Then what the nose did. */
  const swing = (sim: VehicleSim, c: Controls, to: number, seconds = 2.5, trigger: (t: number) => number = () => 1) => {
    const nose: number[] = [];
    let at = c.analog ? wayOf(c.steer) : to;
    let jolt = 0;
    let was = sim.state.localAcceleration[0];
    run(sim, seconds, c, (t) => {
      at += Math.max(-8 / 120, Math.min(8 / 120, to - at));
      c.steer = c.analog ? way(at) : at;
      c.throttle = trigger(t);
      nose.push(slide(sim));
      jolt = Math.max(jolt, Math.abs(sim.state.localAcceleration[0] - was));
      was = sim.state.localAcceleration[0];
    });
    const rate = nose.map((a, i) => Math.abs(a - nose[Math.max(0, i - 6)]!) * 20);
    const near = rate.filter((_, i) => Math.abs(nose[i]!) < 10);
    return {
      end: slide(sim),
      far: Math.max(...nose.map((a) => a * Math.sign(to))),
      middle: nose.filter((a) => Math.abs(a) < 5).length / 120,
      /** The slowest the nose turns within 10 degrees of straight, as a share of the fastest it turns at all. */
      sag: Math.min(...near) / Math.max(...rate),
      jolt,
    };
  };

  it.each([60, 80, 100])('the thumb over on the other side, trigger down: one motion, nothing holds the car in the middle, at %i km/h', (kmh) => {
    let last = 40;
    for (const to of [0.6, 0.75, 0.9]) {
      const { sim, c } = ready(kmh, true);
      const s = swing(sim, c, -to);
      expect(s.middle, `thumb to ${to}`).toBeLessThan(0.15);
      expect(s.sag, `thumb to ${to}`).toBeGreaterThan(0.5);
      expect(s.jolt, `thumb to ${to}`).toBeLessThan(1.5);
      // There it rests at the angle this place of the thumb asks for, without going past it first.
      expect(-s.end, `thumb to ${to}`).toBeGreaterThan(last);
      expect(s.far, `thumb to ${to}`).toBeLessThan(-s.end + 2);
      last = -s.end;
    }
    expect(last).toBeLessThan(60);
  });

  it('with the trigger eased or lifted for a moment too, and by way of the middle', () => {
    for (const lift of [0.5, 0]) for (const time of [0.25, 0.45]) {
      const { sim, c } = ready(80, true);
      expect(swing(sim, c, -0.65, 2.5, (t) => (t < time ? lift : 1)).end, `trigger at ${lift} for ${time} s`).toBeLessThan(-40);
    }
    const { sim, c } = ready(80, true);
    swing(sim, c, 0, 0.3);
    const s = swing(sim, c, -0.65);
    expect(s.end).toBeLessThan(-40);
    expect(s.middle).toBeLessThan(0.15);
  });

  it.each([60, 80, 100])('the other key held, throttle down, at %i km/h', (kmh) => {
    const { sim, c } = ready(kmh, false);
    const s = swing(sim, c, -1);
    expect(s.end).toBeLessThan(-50);
    expect(s.middle).toBeLessThan(0.17);
    expect(s.sag).toBeGreaterThan(0.5);
    expect(s.jolt).toBeLessThan(1.5);
  });

  it('swing after swing, the same on both sides', () => {
    for (const stick of [true, false]) {
      const { sim, c } = ready(70, stick);
      const far: number[] = [];
      for (const side of [-1, 1, -1, 1]) {
        const s = swing(sim, c, stick ? 0.75 * side : side, 1.3);
        expect(s.middle).toBeLessThan(0.17);
        far.push(s.far);
      }
      expect(Math.min(...far)).toBeGreaterThan(34);
      // The first one starts from another place of the thumb.
      expect(Math.max(...far.slice(1)) - Math.min(...far.slice(1))).toBeLessThan(2);
      c.steer = 0;
      run(sim, 2, c);
      expect(slide(sim)).toBeGreaterThan(28);
      expect(slide(sim)).toBeLessThan(40);
    }
  });

  it.each([0.75, 1])('four in a row by a driver who eases the thumb ahead of the car, thumb to %f', (most) => {
    const { sim, c } = ready(80, true);
    let side = -1;
    let thumb = 0.35;
    let last = slide(sim);
    const far = [0, 0, 0, 0];
    let n = 0;
    run(sim, 7, c, () => {
      const nose = slide(sim);
      // He goes for 40 degrees and moves by where the car will be in a moment; from 30 on over again.
      const soon = nose + 0.15 * (nose - last) * 120;
      last = nose;
      far[n] = Math.max(far[n]!, nose * side);
      if (n < 3 && nose * side > 30) {
        side = -side;
        n++;
      }
      const want = side * most * Math.max(-0.3, Math.min(1, (40 - side * soon) / 30));
      thumb += Math.max(-8 / 120, Math.min(8 / 120, want - thumb));
      c.steer = way(thumb);
    });
    expect(Math.min(...far)).toBeGreaterThan(30);
  });

  it('let go before the next slide is there, the car runs straight: on its way to the middle, and past it', () => {
    for (const [stick, to] of [[true, -0.6], [true, -0.75], [false, -1]] as const) for (const at of [10, 0, -10, -16]) {
      const { sim, c } = ready(80, stick);
      let gone = false;
      let thumb = stick ? 0.35 : to;
      run(sim, 4, c, () => {
        gone ||= slide(sim) < at;
        thumb += Math.max(-8 / 120, Math.min(8 / 120, (gone ? 0 : to) - thumb));
        c.steer = stick ? way(thumb) : gone ? 0 : to;
      });
      expect(Math.abs(slide(sim)), `${stick ? `thumb at ${to}` : 'key'}, let go at ${at} degrees`).toBeLessThan(3);
    }
  });

  it('a thumb that runs past the middle on its way back asks for nothing', () => {
    for (const past of [-0.4, -0.2, 0.2, 0.4]) {
      const { sim, c } = ready(80, true);
      swing(sim, c, past, 0.6, () => 0);
      swing(sim, c, 0.05, 1, () => 0);
      const s = swing(sim, c, 0.05, 2);
      expect(Math.abs(s.end), `past it by ${past}`).toBeLessThan(2);
      expect(s.far, `past it by ${past}`).toBeLessThan(6);
    }
  });

  it('a tail that only leans out is no slide yet: steering against it does not throw the car over', () => {
    for (const stick of [true, false]) {
      const { sim, c } = car(45);
      Object.assign(c, { analog: stick, throttle: 1, steer: stick ? way(0.7) : 1 });
      run(sim, 3, c, () => slide(sim) > 7);
      let most = 0;
      c.steer = stick ? way(-0.6) : -1;
      run(sim, 0.4, c);
      c.steer = 0;
      run(sim, 2, c, () => void (most = Math.max(most, -slide(sim))));
      expect(most).toBeLessThan(15);
      expect(Math.abs(slide(sim))).toBeLessThan(3);
    }
  });
});

describe('ending', () => {
  it.each([50, 70, 100])('everything released: straight in about a second, no snap the other way, at %i km/h', (kmh) => {
    const { sim, c } = sliding(kmh);
    c.throttle = 0;
    let other = 0;
    let closed = 0;
    run(sim, 2.5, c, (t) => {
      other = Math.max(other, -slide(sim));
      if (Math.abs(slide(sim)) > 5) closed = t;
    });
    expect(closed).toBeGreaterThan(0.5);
    expect(closed).toBeLessThan(1.6);
    expect(other).toBeLessThan(4);
    const before = course(sim);
    run(sim, 1, c);
    expect(Math.abs(course(sim) - before)).toBeLessThan(4);
  });

  it('a swing to the other side that is let go in the middle ends straight', () => {
    const { sim, c } = sliding(65);
    c.steer = -1;
    c.throttle = 0;
    run(sim, 0.35, c);
    c.steer = 0;
    c.throttle = 1;
    let most = 0;
    run(sim, 2, c, () => void (most = Math.max(most, -slide(sim))));
    expect(most).toBeLessThan(16);
    expect(Math.abs(slide(sim))).toBeLessThan(3);
  });

  it('comes and goes without a step in the forces', () => {
    const { sim, c } = car(70);
    let last = 0;
    let most = 0;
    c.throttle = 1;
    run(sim, 5, c, (t) => {
      c.steer = t > 0.3 && t < 0.8 ? 1 : 0;
      c.handbrake = t > 0.45 && t < 0.65 ? 1 : 0;
      c.throttle = t < 3 ? 1 : 0;
      const a = sim.state.localAcceleration[0];
      if (t > 0.1) most = Math.max(most, Math.abs(a - last));
      last = a;
    });
    // A step from nothing to all the grip there is would be 7.5 m/s² in one of these.
    expect(most).toBeLessThan(1.5);
  });

  it('a wall ends it, and costs', () => {
    const { sim, c } = car(70, { track: straight({ grip: WET, wall: 6 }) });
    c.throttle = 1;
    let hit = 0;
    let before = 0;
    run(sim, 4, c, (t) => {
      c.steer = t < 0.5 ? 1 : 0;
      c.handbrake = t > 0.15 && t < 0.35 ? 1 : 0;
      if (events(sim).some((e) => e.type === 'impact')) hit = t;
      if (!hit) before = speed(sim);
      return hit > 0 && t > hit + 1;
    });
    expect(hit).toBeGreaterThan(0);
    expect(speed(sim)).toBeLessThan(before * 0.8);
  });
});

describe('what it leaves alone', () => {
  it('the road: the same keys give the same slide whatever the road says it does', () => {
    const plain = straight({ grip: WET });
    const bent: Track = { ...plain, frameAt: (s, out) => ({ ...plain.frameAt(s, out), curvature: 1 / 30, bank: 0.1 }) };
    const a = sliding(60, 1, 3, { track: plain }).sim;
    const b = sliding(60, 1, 3, { track: bent }).sim;
    expect(b.state).toEqual(a.state);
  });

  it('takes no notice of the old aids', () => {
    const end = (aids: Partial<Assists>) => structuredClone(sliding(60, 1, 3, { aids: { ...aids, drive: 'arcade' } }).sim.state);
    const none = end({ abs: false, tractionControl: false, steeringHelp: 0, driftAssist: false, stability: false });
    expect(end({ abs: true, tractionControl: true, steeringHelp: 1, driftAssist: true, stability: true })).toEqual(none);
  });

  it('the realistic car: a missing drive mode is the same car, and nothing of the slide is ever in it', () => {
    const drive = (aids: Partial<Assists>) => {
      const { sim, c } = car(80, { aids });
      const path: number[] = [];
      run(sim, 12, c, (t) => {
        c.steer = Math.sin(t * 2.1) > 0.3 ? 1 : Math.sin(t * 1.3) < -0.6 ? -1 : 0;
        c.throttle = Math.sin(t) > -0.5 ? 1 : 0;
        c.handbrake = t % 4 > 3.8 ? 1 : 0;
        path.push(...sim.state.position, sim.state.steeringWheelAngle, sim.state.engine.rpm);
        expect((sim as unknown as { sliding: number }).sliding).toBe(0);
      });
      return path;
    };
    expect(drive({ drive: 'realistic' })).toEqual(drive({}));
  });

  it('driving straight and stopping from 160 km/h', () => {
    const { sim, c } = car(160);
    c.throttle = 1;
    let most = 0;
    run(sim, 3, c, (t) => {
      c.steer = t > 0.4 && t < 0.6 ? 1 : 0;
      most = Math.max(most, Math.abs(slide(sim)));
    });
    expect(most).toBeLessThan(2);
    sim.reset({ s: 0, d: 0, speed: 160 / 3.6 });
    c.throttle = 0;
    c.brake = 1;
    run(sim, 10, c, () => sim.state.speed < 0.3);
    expect(Math.abs(sim.state.position[0])).toBeLessThan(0.5);
  });

  it('nothing of a slide after a reset, and none after the mode is changed in the middle of one', () => {
    const { sim, c } = sliding(70);
    sim.reset({ s: 0, d: 0, speed: 15 });
    const fresh = car(54);
    run(sim, 3, c);
    fresh.c.throttle = 1;
    run(fresh.sim, 3, fresh.c);
    expect(sim.state).toEqual(fresh.sim.state);

    const other = sliding(70).sim;
    other.setAssists({ drive: 'realistic' });
    run(other, 3, keys());
    expect(finite(other)).toBe(true);
    expect(Math.abs(slide(other))).toBeLessThan(5);
  });

  it('stays a car with any engine and any keys', () => {
    for (const hp of [80, 400]) {
      const { sim, c } = car(60, { hp });
      let i = 0;
      run(sim, 60, c, () => {
        if (i++ % 23 === 0) {
          const q = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
          c.steer = q < 0.4 ? 1 : q < 0.8 ? -1 : 0;
          c.throttle = (q * 7) % 1 < 0.8 ? 1 : 0;
          c.handbrake = (q * 13) % 1 < 0.15 ? 1 : 0;
          c.brake = (q * 17) % 1 < 0.1 ? 1 : 0;
        }
        if (!finite(sim)) throw new Error('not a number');
      });
      expect(speed(sim)).toBeLessThan(60);
    }
  });
});

describe('braking', () => {
  // Outside a slide the Arcade car has about a dry road's grip on the wet one. Twice the tyres was tried and driven:
  // a dab of brake between two slides killed the speed, and never sliding became far faster than sliding.
  it('stops shorter from 120 km/h in Arcade than in Realistic, but not twice as hard, while staying straight', () => {
    const stopFrom = (drive: 'arcade' | 'realistic') => {
      const { sim, c } = car(120, { aids: { drive } });
      c.brake = 1;
      const startZ = sim.state.position[2];
      run(sim, 10, c, () => sim.state.speed < 0.3);
      return { dist: Math.abs(sim.state.position[2] - startZ), x: Math.abs(sim.state.position[0]) };
    };
    const arcade = stopFrom('arcade');
    const realistic = stopFrom('realistic');
    expect(arcade.dist).toBeLessThan(realistic.dist * 0.8);
    expect(arcade.dist).toBeGreaterThan(realistic.dist * 0.65);
    expect(arcade.x).toBeLessThan(0.5);
  });

  it('trail-braking on keyboard slows down and turns a tighter arc in Arcade without kicking into a slide', () => {
    const trail = (drive: 'arcade' | 'realistic') => {
      const { sim, c } = car(100, { aids: { drive } });
      c.brake = 1;
      c.steer = 1;
      let mostSlide = 0;
      let dist = 0;
      let lastX = sim.state.position[0];
      let lastZ = sim.state.position[2];
      run(sim, 1, c, () => {
        dist += Math.hypot(sim.state.position[0] - lastX, sim.state.position[2] - lastZ);
        lastX = sim.state.position[0];
        lastZ = sim.state.position[2];
        mostSlide = Math.max(mostSlide, Math.abs(slide(sim)));
      });
      return { speed: speed(sim), degPerM: course(sim) / dist, mostSlide };
    };
    const arcade = trail('arcade');
    const realistic = trail('realistic');
    expect(arcade.speed).toBeLessThan(realistic.speed - 2);
    expect(arcade.degPerM).toBeGreaterThan(realistic.degPerM);
    expect(arcade.mostSlide).toBeLessThan(9);
  });
});

describe('non-slide steering', () => {
  const thumb = (way: number) => applyCurve(DEFAULT_PAD_SETTINGS.steeringCurve, way);

  it('turns sharper on keys at speed before a slide starts, but not twice as sharp, without kicking into a slide', () => {
    const turn = (drive: 'arcade' | 'realistic') => {
      const { sim, c } = car(90, { aids: { drive } });
      c.throttle = 0.5;
      c.steer = 1;
      let mostSlide = 0;
      let mostSliding = 0;
      run(sim, 1.2, c, () => {
        mostSlide = Math.max(mostSlide, Math.abs(slide(sim)));
        mostSliding = Math.max(mostSliding, (sim as unknown as { sliding: number }).sliding);
      });
      return { turned: course(sim), mostSlide, mostSliding };
    };
    const arcade = turn('arcade');
    const realistic = turn('realistic');
    expect(arcade.turned).toBeGreaterThan(realistic.turned * 1.4);
    expect(arcade.turned).toBeLessThan(realistic.turned * 1.8);
    expect(arcade.mostSlide).toBeLessThan(9);
    expect(arcade.mostSliding).toBe(0);
  });

  it('turns sharper on a half-over stick at speed before a slide starts', () => {
    const turn = (drive: 'arcade' | 'realistic') => {
      const { sim, c } = car(80, { aids: { drive } });
      c.analog = true;
      c.throttle = 0.7;
      c.steer = thumb(0.55);
      let mostSlide = 0;
      run(sim, 1.2, c, () => {
        mostSlide = Math.max(mostSlide, Math.abs(slide(sim)));
      });
      return { turned: course(sim), mostSlide };
    };
    const arcade = turn('arcade');
    const realistic = turn('realistic');
    expect(arcade.turned).toBeGreaterThan(realistic.turned * 1.2);
    expect(arcade.mostSlide).toBeLessThan(6);
  });
});
