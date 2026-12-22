// One way to talk to the game, whichever shape `window.__game` has today: the
// Game object of src/game/api.ts, or a small hook with that object in `.game`.
//
// What the harness needs from it (first name found wins):
//   start()                              leave the title screen, start the engine
//   setAutopilot(on) | autopilot(on)
//   jumpTo(s, speed) | jump(s, speed)    put the car s metres around the lap, speed in m/s
//   stepFrames(n, dt) with stop()        draw n frames of dt seconds by hand
//     or step(n, dt) on a hook that has .game; or Game.step(n), which is n
//     simulation steps of 1/120 s and one frame, with pause()
//   run() | play(), and resume()         back to real time
//   stats()                              numbers, any nesting; see STAT_NAMES
//   track, sim.state                     src/core/types.ts
//   ignition.state                       optional; 'running' once the engine has caught
import { sleep } from './cli.mjs';

/** Runs in the page. Installs window.__np; returns what is missing. */
function installAdapter() {
  const hook = window.__game;
  if (!hook) return { found: false, missing: ['window.__game'] };
  const objects = [hook, hook.game].filter(Boolean);
  const fn = (...names) => {
    for (const o of objects) for (const n of names) if (typeof o[n] === 'function') return o[n].bind(o);
    return null;
  };
  const value = (n) => objects.map((o) => o[n]).find((v) => v !== undefined);
  const stop = fn('stop');
  const pause = fn('pause');
  const run = fn('run', 'play');
  const resume = fn('resume');
  const stepFrames = fn('stepFrames');
  const step = fn('step');
  const np = {
    start: fn('start'),
    autopilot: fn('setAutopilot', 'autopilot'),
    jump: fn('jumpTo', 'jump'),
    step: null,
    play: run || resume ? () => { run?.(); resume?.(); } : null,
    stats: fn('stats'),
    get track() { return value('track'); },
    get state() { return value('sim')?.state; },
    get engineRunning() { const i = value('ignition'); return !i || i.state === 'running'; },
  };
  if (stepFrames) np.step = (n, dt) => { stop?.(); stepFrames(n, dt); };
  else if (step && hook.game) np.step = step;
  else if (step) np.step = (n, dt) => { pause?.(); for (let i = 0; i < n; i++) step(Math.max(1, Math.round(dt * 120))); };
  /** Draw n frames, one per screen refresh, so each really reaches the screen. */
  np.frames = async (n, dt) => {
    for (let i = 0; i < n; i++) {
      np.step(1, dt);
      await new Promise(requestAnimationFrame);
    }
  };
  /** Turn the key and wait, by hand, until the engine has caught (5 s at most). */
  np.begin = async (dt) => {
    np.start();
    for (let i = 0; i < 5 / dt && !np.engineRunning; i++) await np.frames(1, dt);
  };
  const STAT_NAMES = {
    gpuMs: /^gpu(ms|time|timems)$/i,
    cpuMs: /^cpu(ms|time|timems)$/i,
    simMs: /^sim(ms|time|timems)$/i,
    drawCalls: /^(drawcalls|draws)$/i,
    triangles: /^(triangles|tris)$/i,
    textureBytes: /^(texturebytes|texturessize|texturememory)$/i,
    materials: /^materials$/i,
    scale: /^scale$/i,
  };
  /** The numbers the harness knows, wherever stats() keeps them. */
  np.numbers = () => {
    const raw = np.stats?.() ?? {};
    const out = {};
    const visit = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 3 || ArrayBuffer.isView(o)) return;
      for (const [k, v] of Object.entries(o)) {
        for (const [name, re] of Object.entries(STAT_NAMES)) if (out[name] === undefined && re.test(k) && (typeof v === 'number' || v === null)) out[name] = v;
        if (v && typeof v === 'object') visit(v, depth + 1);
      }
    };
    visit(raw, 0);
    return out;
  };
  window.__np = np;
  const need = { start: np.start, autopilot: np.autopilot, jump: np.jump, step: np.step, play: np.play, stats: np.stats, track: np.track, 'sim.state': np.state };
  return { found: true, missing: Object.keys(need).filter((k) => !need[k]) };
}

/** Waits up to `ms` for window.__game, then installs the adapter. */
export async function connectGame(page, ms = 0) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms && !(await page.evaluate(() => !!window.__game))) await sleep(200);
  return page.evaluate(installAdapter);
}

/**
 * The places every visual review looks at, taken from the track's own
 * landmarks, so they stay on the same corners when the track is adjusted.
 * Runs in the page. Speeds are gentle, so the autopilot has no trouble.
 */
export function resolveViews() {
  const t = window.__np.track;
  const L = t.length;
  const f = { position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0] };
  const at = (s) => t.frameAt(((s % L) + L) % L, f);
  const samples = [];
  for (let s = 0; s < L; s += 5) {
    const a = at(s);
    samples.push({ s, k: a.curvature, g: a.grade });
  }
  // Average over 25 m: a single spike in the data is not a corner.
  const n = samples.length;
  const mean = (i, key) => { let sum = 0; for (let j = -2; j <= 2; j++) sum += samples[(i + j + n) % n][key]; return sum / 5; };
  const k = samples.map((_, i) => mean(i, 'k'));
  const g = samples.map((_, i) => mean(i, 'g'));
  const extreme = (list, sign) => samples[list.reduce((b, v, i) => (v * sign > list[b] * sign ? i : b), 0)].s;
  let straight = { s: 0, len: 0 };
  for (let i = 0; i < n; i++) {
    let len = 0;
    while (len < n && Math.abs(k[(i + len) % n]) < 0.002) len++;
    if (len > straight.len) straight = { s: samples[i].s + len * 2.5, len };
  }
  const views = [{ name: 'grid', s: t.gridS, still: true }, { name: 'start-line', s: t.startS - 15 }];
  (t.zones ?? []).forEach((z, i) => {
    const id = `${z.kind}-${i + 1}`;
    views.push({ name: `${id}-approach`, s: z.startS - 45 }, { name: `${id}-inside`, s: (z.startS + z.endS) / 2 }, { name: `${id}-exit`, s: z.endS - 20 });
  });
  views.push({ name: 'tightest-right', s: extreme(k, 1) - 8 }, { name: 'tightest-left', s: extreme(k, -1) - 8 });
  views.push({ name: 'steepest-climb', s: extreme(g, 1) }, { name: 'steepest-descent', s: extreme(g, -1) }, { name: 'longest-straight', s: straight.s });
  for (const p of [10, 25, 40, 55, 70, 85]) views.push({ name: `lap-${p}pct`, s: (L * p) / 100 });
  // A speed the car can hold from a little before the view to a little after it.
  for (const v of views) {
    let worst = 0;
    for (let d = -80; d <= 40; d += 5) worst = Math.max(worst, Math.abs(at(v.s + d).curvature));
    v.speed = v.still ? 0 : Math.min(25, Math.max(8, Math.sqrt(3.5 / Math.max(worst, 1e-4))));
    v.s = ((v.s % L) + L) % L;
  }
  return views;
}
