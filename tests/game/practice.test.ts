/** The practice yard's tools: the mark, the way back, and the numbers of slides and bends. */
import { describe, expect, it } from 'vitest';
import { SIM_DT, type Controls, type VehicleState } from '../../src/core/types';
import type { Game, GameEvent } from '../../src/game';
import { PracticeTools, type PracticeEvent, type SlideResult } from '../../src/game/practice';
import { createYardTrack } from '../../src/track-yard';
import { makeGame, makeSim, makeTrack, memoryStore, type Script } from './setup';

const DEG = Math.PI / 180;
const track = createYardTrack();
const { stations, bends } = track.yard;

function yardGame(script: Script = () => {}, store = memoryStore()) {
  const game = makeGame(script, { track, storage: store });
  const told: PracticeEvent[] = [];
  const events: GameEvent[] = [];
  game.onEvent((e) => {
    events.push(e);
    if (e.type === 'practice') told.push(e.event);
  });
  game.start();
  // Until the engine runs the controls are not the player's.
  while (game.ignition.state !== 'running') game.stepSim(1);
  return { game, told, events, store };
}

const place = (game: Game) => {
  const { position, orientation: q, velocity } = game.sim.state;
  return {
    x: position[0],
    z: position[2],
    heading: Math.atan2(2 * (q[0] * q[2] + q[3] * q[1]), 1 - 2 * (q[0] * q[0] + q[1] * q[1])),
    speed: Math.hypot(velocity[0], velocity[2]),
  };
};
const seconds = (n: number) => Math.round(n / SIM_DT);
const turnOf = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

describe('the mark', () => {
  it('brings the car back to the same place, way and speed, as often as asked', () => {
    const { game, told } = yardGame((_, c) => void (c.throttle = 1));
    game.stepSim(seconds(6));
    game.handleAction('respawn');
    const marked = place(game);
    expect(marked.speed).toBeGreaterThan(12);
    expect(told.at(-1)).toMatchObject({ type: 'mark', mark: { speed: expect.closeTo(marked.speed, 3) } });
    for (let i = 0; i < 4; i++) {
      game.stepSim(seconds(0.3 + i));
      game.handleAction('restartLap');
      const back = place(game);
      expect(Math.hypot(back.x - marked.x, back.z - marked.z)).toBeLessThan(0.01);
      expect(turnOf(back.heading, marked.heading)).toBeLessThan(0.01);
      expect(back.speed).toBeCloseTo(marked.speed, 2);
      expect(told.at(-1)).toEqual({ type: 'return', station: null });
    }
    expect(game.paused).toBe(false);
  });

  it('is not lost however fast the way back is pressed', () => {
    const { game } = yardGame((_, c) => void (c.throttle = 1));
    game.stepSim(seconds(5));
    game.handleAction('respawn');
    const marked = place(game);
    for (let i = 0; i < 6; i++) {
      game.handleAction('restartLap');
      game.stepSim(3);
    }
    game.handleAction('restartLap');
    expect(Math.hypot(place(game).x - marked.x, place(game).z - marked.z)).toBeLessThan(0.01);
  });

  it('keeps the way the car was going, not the way it pointed, when set in a slide', () => {
    const { game } = yardGame((i, c) => {
      c.throttle = 1;
      if (i > seconds(6)) c.steer = 1;
      if (i > seconds(6.4) && i < seconds(7)) c.handbrake = 1;
    });
    while (game.practice!.now.angle < 25 * DEG) game.stepSim(1);
    const [vx, , vz] = game.sim.state.velocity;
    game.handleAction('respawn');
    game.stepSim(seconds(1));
    game.handleAction('restartLap');
    expect(turnOf(place(game).heading, Math.atan2(-vx, -vz))).toBeLessThan(0.01);
    expect(game.practice!.now.angle).toBe(0);
  });

  it('is forgotten when pressed twice at once', () => {
    const { game, told } = yardGame();
    game.handleAction('respawn');
    expect(game.practice!.now.mark).not.toBeNull();
    game.stepSim(seconds(0.2));
    game.handleAction('respawn');
    expect(game.practice!.now.mark).toBeNull();
    expect(told.at(-1)).toEqual({ type: 'mark', mark: null });
    // Later presses set it again, each at its own place.
    game.handleAction('respawn');
    game.stepSim(seconds(2));
    game.handleAction('respawn');
    expect(game.practice!.now.mark).not.toBeNull();
  });
});

describe('without a mark', () => {
  it('a visit begins standing at the first station', () => {
    const { game } = yardGame();
    const at = place(game);
    expect(Math.hypot(at.x - stations[0]!.start.x, at.z - stations[0]!.start.z)).toBeLessThan(0.05);
    expect(at.speed).toBeLessThan(0.05);
  });

  it('goes to the nearest station, rolling, and on to the next when pressed again at once', () => {
    const { game, told } = yardGame();
    game.jumpTo(300);
    const from = place(game);
    const near = [...stations].sort((a, b) => Math.hypot(a.start.x - from.x, a.start.z - from.z) - Math.hypot(b.start.x - from.x, b.start.z - from.z))[0]!;
    game.handleAction('restartLap');
    const order = [told.at(-1)];
    expect(order[0]).toEqual({ type: 'return', station: near.name });
    expect(place(game).speed).toBeCloseTo(near.start.speed, 1);
    expect(turnOf(place(game).heading, near.start.heading)).toBeLessThan(0.01);
    const first = stations.indexOf(near);
    for (let i = 1; i <= stations.length; i++) {
      game.stepSim(seconds(0.5));
      game.handleAction('restartLap');
      expect(told.at(-1)).toEqual({ type: 'return', station: stations[(first + i) % stations.length]!.name });
    }
    // After a while it is the nearest again.
    game.stepSim(seconds(3));
    game.handleAction('restartLap');
    expect(told.at(-1)).toEqual({ type: 'return', station: near.name });
  });
});

describe('a practice map', () => {
  it('has no laps, no ghost, no targets, and saves none', () => {
    const { game, events, store } = yardGame((_, c) => void (c.throttle = 0.6));
    game.setAutopilot(true); // Round the edge and across, past every line of the loop.
    game.stepSim(seconds(150));
    expect(game.lap).toMatchObject({ phase: 'waiting', time: 0, delta: null });
    expect(events.some((e) => /^(lap|split)/.test(e.type))).toBe(false);
    expect(game.targets).toEqual([]);
    expect(game.ghost.visible).toBe(false);
    expect([...store.data.keys()].filter((k) => k.startsWith('night-pass.best'))).toEqual([]);
  });

  it('is only where the track brings a yard', () => {
    const game = makeGame(undefined, { track: makeTrack() });
    expect(game.practice).toBeNull();
  });
});

/** A car made of numbers: `angle` degrees of slide at `speed` m/s, heading north at the middle of a lane or anywhere. */
function puppet() {
  const car = structuredClone(makeSim(track).state) as VehicleState;
  car.orientation = [0, 0, 0, 1];
  car.position = [0, 0, 100];
  const tools = new PracticeTools(track.yard, null);
  tools.use('test');
  const run = (time: number, angle: (t: number) => number, speed: (t: number) => number, slot?: (t: number) => number) => {
    for (let i = 0; i < seconds(time); i++) {
      const t = i * SIM_DT;
      const b = angle(t) * DEG;
      const v = speed(t);
      car.localVelocity = [Math.sin(b) * v, 0, -Math.cos(b) * v];
      car.velocity = [...car.localVelocity];
      car.speed = Math.cos(b) * v;
      if (slot) car.slot = slot(t);
      tools.step(car, SIM_DT);
    }
    const slides = tools.events.filter((e) => e.type === 'slide').map((e) => (e as { result: SlideResult }).result);
    tools.events.length = 0;
    return slides;
  };
  return { car, tools, run };
}
/** Up to `top` degrees and back in `time` seconds, then straight. */
const hump = (top: number, time: number) => (t: number) => (t < time ? top * Math.sin((Math.PI * t) / time) : 0);

describe('the numbers of a slide, against slides made by hand', () => {
  it('gives its length, largest angle and speed at both ends', () => {
    const { run } = puppet();
    const [slide, ...more] = run(4, hump(40, 2), (t) => 20 - 3 * t);
    expect(more).toEqual([]);
    // Over 10 degrees from asin(1/4) of the hump, under 6 from asin(0.15) before its end.
    const from = (2 / Math.PI) * Math.asin(10 / 40);
    const to = 2 - (2 / Math.PI) * Math.asin(6 / 40);
    expect(slide!.time).toBeCloseTo(to - from, 1);
    expect(slide!.angle / DEG).toBeCloseTo(40, 1);
    expect(slide!.speedIn).toBeCloseTo(20 - 3 * from, 1);
    expect(slide!.speedOut).toBeCloseTo(20 - 3 * to, 1);
    expect(slide).toMatchObject({ spun: false, slot: null });
  });

  it('counts a change of direction as one slide, and two with a pause between them as two', () => {
    const { run } = puppet();
    const [one, none] = run(5, (t) => (t < 3 ? 30 * Math.sin((Math.PI * t) / 1.5) : 0), () => 15);
    expect(none).toBeUndefined();
    expect(one!.time).toBeGreaterThan(2.7);
    const two = run(6, (t) => hump(30, 1.5)(t) + hump(-30, 1.5)(t - 3) * (t > 3 ? 1 : 0), () => 15);
    expect(two).toHaveLength(2);
  });

  it('leaves out tidy cornering, crawling and a mere twitch', () => {
    const { run } = puppet();
    expect(run(3, () => 9, () => 25)).toEqual([]);
    expect(run(3, () => 40, () => 2)).toEqual([]);
    expect(run(3, hump(20, 0.3), () => 20)).toEqual([]);
  });

  it('says when the car went round', () => {
    const { run } = puppet();
    const slides = run(4, (t) => Math.min(180, t * 90), (t) => 15 - 3 * t);
    expect(slides).toHaveLength(1);
    expect(slides[0]!.spun).toBe(true);
    expect(slides[0]!.time).toBeCloseTo(8 / 9, 1);
  });

  it('tells the share spent in the slot, and nothing at all until there was any', () => {
    const { run } = puppet();
    const slide = hump(40, 2);
    expect(run(4, slide, () => 15)[0]!.slot).toBeNull();
    // The field exists but stays 0: a build with the rule switched off.
    expect(run(4, slide, () => 15, () => 0)[0]!.slot).toBeNull();
    const [half] = run(4, slide, () => 15, (t) => (t > 0.5 && t < 1.25 ? 0.3 : 0));
    expect(half!.slot).toBeCloseTo(0.75 / half!.time, 2);
    // From then on a slide without any is worth saying.
    expect(run(4, slide, () => 15, () => 0)[0]!.slot).toBe(0);
  });

  it('agrees with a slide of the real car', () => {
    // Flat out, then the wheel over and a pull of the handbrake, then everything let go.
    const script: Script = (i, c: Controls) => {
      const t = i * SIM_DT;
      c.throttle = t < 7.6 ? 1 : 0;
      c.steer = t > 7 && t < 7.8 ? 1 : 0;
      c.handbrake = t > 7.2 && t < 7.55 ? 1 : 0;
    };
    const { game, told } = yardGame(script);
    let top = 0;
    let from = NaN;
    let into = 0;
    let last = 0;
    let out = 0;
    for (let i = 0; i < seconds(14) && !told.some((e) => e.type === 'slide'); i++) {
      game.stepSim(1);
      const [x, , z] = game.sim.state.localVelocity;
      const speed = Math.hypot(x, z);
      const angle = Math.abs(Math.atan2(x, -z)) / DEG;
      if (Number.isNaN(from) && angle > 10 && speed > 3) [from, into] = [i, speed];
      if (Number.isNaN(from)) continue;
      top = Math.max(top, angle);
      if (angle > 6 && speed > 3) [last, out] = [i, speed];
    }
    const { result } = told.find((e) => e.type === 'slide') as { result: SlideResult };
    expect(result.angle / DEG).toBeCloseTo(top, 6);
    expect(top).toBeGreaterThan(15);
    expect(result.speedIn).toBeCloseTo(into, 6);
    expect(result.speedOut).toBeCloseTo(out, 6);
    expect(result.time).toBeCloseTo((last - from + 1) * SIM_DT, 6);
  });
});

describe('the marked bends', () => {
  const hairpin = bends[0]!;
  /** Moves the puppet along the lane, `d` metres beside its middle. */
  function follow(p: ReturnType<typeof puppet>, speed: number, d: (u: number) => number, from = hairpin.from, to = hairpin.to) {
    const f = { x: 0, z: 0, tx: 0, tz: 0, curvature: 0 };
    p.tools.placed();
    for (let u = from; u < to; u += speed * SIM_DT) {
      hairpin.frameAt(u, f);
      const heading = Math.atan2(-f.tx, -f.tz);
      p.car.position = [f.x - f.tz * d(u), 0, f.z + f.tx * d(u)];
      p.car.orientation = [0, Math.sin(heading / 2), 0, Math.cos(heading / 2)];
      p.car.localVelocity = [0, 0, -speed];
      p.car.velocity = [f.tx * speed, 0, f.tz * speed];
      p.car.speed = speed;
      p.tools.step(p.car, SIM_DT);
    }
    const out = p.tools.events.filter((e) => e.type === 'bend').map((e) => (e as Extract<PracticeEvent, { type: 'bend' }>).result);
    p.tools.events.length = 0;
    return out;
  }
  const way = hairpin.clock.to - hairpin.clock.from;

  it('are timed between their lines, to a few thousandths', () => {
    const p = puppet();
    const [run] = follow(p, 15, () => 0);
    expect(run).toMatchObject({ id: 'hairpin', best: null, isBest: true, wide: 0 });
    expect(Math.abs(run!.time - way / 15)).toBeLessThan(0.005);
  });

  it('keep the best time, and only of runs that would have missed the walls', () => {
    const p = puppet();
    follow(p, 15, () => 0);
    const [slower] = follow(p, 12, () => 0);
    expect(slower).toMatchObject({ isBest: false, best: expect.closeTo(way / 15, 2) });
    // Quicker, but 1.2 m past the painted wall on the way out.
    const over = (u: number) => (u > hairpin.length ? -(hairpin.wall(-1, u) - 0.82 + 1.2) : 0);
    const [wide] = follow(p, 20, over);
    expect(wide!.wide).toBeGreaterThan(1);
    expect(wide!.wide).toBeLessThan(1.5);
    expect(wide!.isBest).toBe(false);
    expect(p.tools.bends[0]!.best).toBeCloseTo(way / 15, 2);
    // Close to the wall is not over it.
    expect(follow(p, 18, (u) => (u > hairpin.length ? -(hairpin.wall(-1, u) - 1) : 0))[0]).toMatchObject({ wide: 0, isBest: true });
  });

  it('give no time to who joins late, leaves the lane or is put back', () => {
    const p = puppet();
    expect(follow(p, 15, () => 0, -50)).toEqual([]);
    expect(follow(p, 15, (u) => (u > -20 && u < 0 ? 17 : 0))).toEqual([]);
    expect(follow(p, 15, () => 0, hairpin.from, 10)).toEqual([]);
    expect(p.tools.now.bendTime).not.toBeNull();
    p.tools.placed();
    expect(p.tools.now.bendTime).toBeNull();
  });

  it('are remembered between visits, for each car by itself', () => {
    const store = memoryStore();
    const tools = (kind: string) => {
      const t = new PracticeTools(track.yard, store);
      t.use(kind);
      return t;
    };
    const p = puppet();
    follow({ ...p, tools: tools('a 130hp') }, 15, () => 0);
    expect(tools('a 130hp').bends[0]!.best).toBeCloseTo(way / 15, 2);
    expect(tools('a 200hp').bends[0]!.best).toBeNull();
    store.setItem('night-pass.practice', 'not json');
    expect(tools('a 130hp').bends[0]!.best).toBeNull();
  });
});
