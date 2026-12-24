// Serialized into an isolated benchmark page. Keep the running game and its build untouched.
export function prepare(solo) {
  let seed = 61;
  window.seedRoute = () => { seed = 71352139; };
  Math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Hold the in-game dashboard time constant. Date.now() must still advance for room leases.
  const RealDate = Date;
  window.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super('2026-12-23T12:00:00Z'); }
  };
  if (!solo) return;
  let times;
  Object.defineProperty(window, '__bootTimes', {
    get: () => times,
    set(value) {
      times = value;
      queueMicrotask(() => window.__boot.game.stop());
    },
  });
}

// Generate once, on the reference. No autopilot decisions or live controls in a timed run.
export async function record() {
  const g = window.__boot.game;
  window.seedRoute();
  g.stop();
  g.setAutopilot(true);
  g.jumpTo(180, 18);
  g.stop();
  for (let i = 0; i < 45; i++) {
    g.stepSim(120);
    await new Promise(requestAnimationFrame);
  }
  const tape = g.getReplay('current');
  const end = g.stats();
  if (tape?.steps !== 5400 || tape.ops.length || tape.trackId !== 'city' || tape.endHash !== end.hash ||
      end.droppedTime || end.impacts || end.respawns) throw Error('Could not record the clean City route.');
  return tape;
}

export async function warmSolo(tape) {
  const g = window.__boot.game;
  window.seedRoute();
  g.playReplay(tape);
  g.stop();
  g.stepSim(720);
  for (let i = 0; i < 24; i++) {
    g.step(2);
    await new Promise(requestAnimationFrame);
  }
  const s = g.stats();
  if (s.simSteps !== 768 || s.frames !== 24 || s.droppedTime) throw Error('Inconsistent replay warm-up.');
}

// Wall clock brackets only the synchronous render call and Vehicle.step for all cars.
// GPU time comes from the game's existing asynchronous total timer. No extra queries or readbacks.
export function capture({ tape, solo, counters, guestStart }) {
  return new Promise((resolve, reject) => {
    const { sim, input, renderer, game } = window.__boot;
    const frames = [], gpu = [];
    const controls = tape.runs.flatMap(([n, steer, throttle, brake, handbrake, flags]) =>
      Array(n).fill({ steer, throttle, brake, handbrake, shiftUp: !!(flags & 1), shiftDown: !!(flags & 2), analog: !!(flags & 4) }));
    let hidden = document.hidden, ticks = 0, issued = 0, simMs = 0, remoteSteps = 0;
    let finishing = false, exact = false, lastHash, camera, changedCamera = false;
    const start = game.stats();
    const network = () => {
      if (solo) return null;
      const { code, ...stats } = window.__ui.stats();
      return stats;
    };
    const before = network();
    // Both cars start with the same pose and controls. The remote vehicle leads by
    // half a second. The WebRTC channel still delivers every one of its inputs.
    const lead = 60;
    const preRoll = solo ? 0 : guestStart ? guestStart - before.tick - 1 + lead : 180;
    if (guestStart && preRoll < lead) return reject(Error('Missed scheduled guest start.'));
    ticks = -preRoll;
    let submitted = false, draws = 0, maxError = 0, checkpoints = 0;
    const path = [];
    if (guestStart) {
      const body = renderer.scene.getObjectByName('lobby opponent').children[0];
      const render = body.onBeforeRender;
      body.onBeforeRender = function (...args) {
        if (args[2] === renderer.camera) submitted = true;
        render.apply(this, args);
      };
    }
    let firstDrop, lastDrop;
    const droppedTime = () => solo ? game.stats().droppedTime : window.__ui.stats().dropped;
    const timeout = setTimeout(() => reject(Error('Drive exceeded the time limit.')), 70000);
    document.addEventListener('visibilitychange', () => { hidden ||= document.hidden; });

    window.seedRoute();
    if (solo) {
      game.playReplay(tape);
      game.onEvent(e => { if (e.type === 'replayEnd') exact = e.exact; });
    } else {
      // Use the live lobby clocks, prediction, traffic and graphics. Replace only the test
      // driver's sampled controls, starting at the exact same pose as in the solo replay.
      const sample = input.sample;
      input.sample = function () {
        const real = sample.call(this);
        if (ticks < 0) return real;
        if (!issued) sim.reset(tape.start);
        return controls[issued++] ?? real;
      };
    }

    const vehicle = Object.getPrototypeOf(sim);
    const step = vehicle.step;
    vehicle.step = function (command) {
      if (guestStart && this !== sim && ticks === 1 - lead) this.reset(tape.start);
      const begin = counters ? performance.now() : 0;
      step.call(this, command);
      if (counters) simMs += performance.now() - begin;
      if (this !== sim) {
        remoteSteps++;
        const index = ticks + lead;
        if (index > 0 && index <= tape.steps && index % 120 === 0) path[index / 120] = [...this.state.position];
      } else {
        ticks++;
        if (guestStart && ticks > 0 && ticks % 120 === 0 && path[ticks / 120]) {
          maxError = Math.max(maxError, Math.hypot(...this.state.position.map((p, i) => p - path[ticks / 120][i])));
          checkpoints++;
        }
        if (ticks === tape.steps) lastHash = game.stats().hash;
      }
    };

    const timer = renderer.gpu?.timers?.total;
    if (counters && timer) {
      const end = timer.end;
      timer.end = function () {
        const at = ticks / 120;
        const promise = end.call(this);
        if (at >= 4 && at <= 44) promise.then(result => {
          if (result?.delta > 0 && result.delta < 1000) gpu.push([at, result.delta]);
        }, () => {});
        return promise;
      };
    }

    const draw = renderer.render;
    renderer.render = function (frame) {
      const timestamp = document.timeline.currentTime;
      const at = ticks / 120;
      submitted = false;
      const begin = counters ? performance.now() : 0;
      const result = draw.call(this, frame);
      const cpu = counters ? performance.now() - begin : 0;
      if (at >= 4 && at <= 44) {
        if (submitted) draws++;
        firstDrop ??= droppedTime();
        camera ??= frame.camera.mount;
        changedCamera ||= camera !== frame.camera.mount;
        frames.push([at, timestamp, cpu, simMs]);
      }
      if (at > 44) lastDrop ??= droppedTime();
      simMs = 0;
      if (!finishing && ticks >= tape.steps) {
        finishing = true;
        clearTimeout(timeout);
        if (solo) game.stop();
        const end = game.stats(), after = network();
        const dropped = solo ? end.droppedTime - start.droppedTime : after.dropped - before.dropped;
        resolve({ frames, gpu, before, after, ticks, remoteSteps, issued, lastHash, exact,
          preRoll, draws, checkpoints, maxError,
          hidden, camera, changedCamera, dropped, windowDropped: lastDrop - firstDrop, render: end.render,
          impacts: end.impacts, respawns: end.respawns,
          modulesReal: Object.values(__boot.report).every(v => v.status === 'real') });
      }
      return result;
    };
    if (solo) game.run();
  });
}
