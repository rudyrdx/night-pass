// The playtester's four start-straight findings, reproduced without a browser.
//   pnpm exec tsx tools/handling/t7.ts
// 1 W only from the grid   2 gearbox while steering   3 what a short steer tap does   4 lifting off at speed
// Prints PASS / FAIL per check against the lead's acceptance. Owner: handling (T4b).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import type { TrackFrame } from '../../src/core/types';
import { DEG, DT, KMH, controls, groundSpeed, heading, wrap } from './util';

const track = createTrack();
const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 } as TrackFrame;
const rel = (sim: ReturnType<typeof createVehicleSim>): number => {
  track.frameAt(sim.state.s, fr);
  return wrap(heading(sim.state) - Math.atan2(-fr.tangent[0], -fr.tangent[2])) / DEG;
};
// where the start straight ends: first place after the grid where the road bends
let straightEnd = track.gridS;
for (let s = track.gridS; s < track.length; s += 2) {
  track.frameAt(s, fr);
  if (Math.abs(fr.curvature) > 0.0015) break;
  straightEnd = s;
}
const results: string[] = [];
const verdict = (ok: boolean, text: string): void => {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${text}`);
};

// ---- 1. W only -------------------------------------------------------------
{
  const sim = createVehicleSim(track);
  sim.reset({ s: track.gridS, d: 0 });
  const c = controls();
  c.throttle = 1;
  let t100 = NaN;
  let worst = 0;
  let hit = '';
  let vEnd = 0;
  const ev: { type: string; speed?: number; barrier?: string }[] = [];
  for (let i = 0; i < Math.round(30 / DT) && sim.state.s < straightEnd; i++) {
    sim.step(c);
    const v = groundSpeed(sim.state);
    if (Number.isNaN(t100) && v > 100 * KMH) t100 = sim.state.time;
    // the last 60 m already lead into the bend: a car going dead straight leaves the centre there by itself
    if (sim.state.s < straightEnd - 60) worst = Math.max(worst, Math.abs(sim.state.d));
    vEnd = v;
    ev.length = 0;
    sim.drainEvents(ev as never);
    for (const e of ev) if (e.type === 'impact' && !hit) hit = `${e.barrier} at s=${sim.state.s.toFixed(0)}`;
  }
  verdict(!hit && worst < 1.0 && !Number.isNaN(t100), `1 W only, grid to the end of the start straight (s=${track.gridS.toFixed(0)} to ${straightEnd.toFixed(0)}): farthest from the lane centre up to 60 m before the bend ${worst.toFixed(2)} m (limit 1.0), ${Math.abs(sim.state.d).toFixed(2)} m at the bend, 100 km/h at ${Number.isNaN(t100) ? 'never' : t100.toFixed(1) + ' s'}, ${(vEnd / KMH).toFixed(0)} km/h at the end, barrier: ${hit || 'none'}`);
}

// ---- 2. gearbox while steering ------------------------------------------------
for (const tapMs of [180, 90]) {
  const sim = createVehicleSim(track);
  sim.reset({ s: track.gridS, d: 0 });
  const c = controls();
  c.throttle = 1;
  let firstGearTime = 0;
  let onLimiter = 0;
  let maxGear = 1;
  let vMax = 0;
  let hits = 0;
  let spins = 0;
  let wasSpun = false;
  const shifts: string[] = [];
  let lastGear = 1;
  const ev: { type: string; speed?: number }[] = [];
  const period = Math.round(0.5 / DT);
  const tapSteps = Math.round(tapMs / 1000 / DT);
  for (let i = 0; i < Math.round(12 / DT); i++) {
    const k = i % (2 * period);
    // small alternating corrections, as a player keeping the car in lane makes
    c.steer = i > 120 && k < tapSteps ? 1 : i > 120 && k >= period && k < period + tapSteps ? -1 : 0;
    sim.step(c);
    const st = sim.state;
    const v = groundSpeed(st);
    vMax = Math.max(vMax, v);
    if (st.gear === 1 && v > 3) firstGearTime += DT;
    if (st.engine.limiter) onLimiter += DT;
    maxGear = Math.max(maxGear, st.gear);
    if (st.gear !== lastGear) {
      shifts.push(`${lastGear}>${st.gear} at ${st.time.toFixed(1)} s (${(v / KMH).toFixed(0)} km/h, ${st.engine.rpm.toFixed(0)} rpm)`);
      lastGear = st.gear;
    }
    const spun = v > 4 && Math.abs(rel(sim)) > 60;
    if (spun && !wasSpun) spins++;
    wasSpun = spun;
    ev.length = 0;
    sim.drainEvents(ev as never);
    for (const e of ev) if (e.type === 'impact' && (e.speed ?? 0) > 1) hits++;
  }
  verdict(maxGear >= 3 && onLimiter < 0.5 && spins === 0, `2 W held with ${tapMs} ms steer taps left and right every half second, 12 s: top gear ${maxGear}, ${firstGearTime.toFixed(1)} s in first, ${onLimiter.toFixed(1)} s on the limiter, top speed ${(vMax / KMH).toFixed(0)} km/h, spins ${spins}, barrier hits ${hits}; shifts: ${shifts.join(', ') || 'none'}`);
}

// ---- 3. what a tap does ----------------------------------------------------------
{
  const rows: string[] = [];
  let ok = true;
  for (const kmh of [45, 60, 90, 130]) {
    for (const tapMs of [60, 100, 180, 300, 1000]) {
      const sim = createVehicleSim(track);
      sim.reset({ s: track.gridS + 20, d: 0, speed: kmh * KMH });
      const c = controls();
      c.throttle = 1;
      for (let i = 0; i < 60; i++) sim.step(c);
      const h0 = rel(sim);
      const d0 = sim.state.d;
      let peakIn = 0;
      let peakWheel = 0;
      const tapSteps = Math.round(tapMs / 1000 / DT);
      let hTurn = 0;
      for (let i = 0; i < Math.round(1.5 / DT); i++) {
        c.steer = i < tapSteps ? 1 : 0;
        sim.step(c);
        peakIn = Math.max(peakIn, Math.abs(sim.state.steerInput));
        peakWheel = Math.max(peakWheel, Math.abs(sim.state.wheels[0].steerAngle + sim.state.wheels[1].steerAngle) / 2);
        hTurn = Math.max(hTurn, Math.abs(rel(sim) - h0));
      }
      const hEnd = Math.abs(rel(sim) - h0);
      const side = Math.abs(sim.state.d - d0);
      rows.push(`      ${String(kmh).padStart(3)} km/h, ${String(tapMs).padStart(4)} ms: steering reaches ${(peakIn * 100).toFixed(0).padStart(3)}% of the limit (road wheels ${(peakWheel / DEG).toFixed(1)} deg), car turns ${hTurn.toFixed(1)} deg (${hEnd.toFixed(1)} deg left over after 1.5 s), moves ${side.toFixed(2)} m sideways`);
      // acceptance: a 180 ms tap is a small correction, about 2 to 3 degrees, nowhere near the limit
      if (tapMs === 180 && kmh <= 90 && (hTurn > 4 || peakIn > 0.6)) ok = false;
      if (tapMs === 60 && hTurn > 2) ok = false;
      // and a held key must still reach the limit
      if (tapMs === 1000 && peakIn < 0.95) ok = false;
    }
  }
  verdict(ok, `3 one steer tap at full throttle (want: 180 ms turns the car at most 4 deg and uses under 60% of the limit up to 90 km/h; 60 ms at most 2 deg; a held key still reaches the limit):`);
  results.push(...rows);
}

// ---- 4. lifting off -----------------------------------------------------------------
{
  const rows: string[] = [];
  let ok = true;
  for (const kmh of [70, 109, 140]) {
    const sim = createVehicleSim(track);
    sim.reset({ s: track.gridS, d: 0, speed: 12 });
    const c = controls();
    c.throttle = 1;
    let guard = 0;
    while (groundSpeed(sim.state) < kmh * KMH && guard++ < 40 / DT && sim.state.s < straightEnd - 60) sim.step(c);
    for (let i = 0; i < 30 && sim.state.shifting; i++) sim.step(c);
    const g0 = sim.state.gear;
    const rpm0 = sim.state.engine.rpm;
    const v0 = groundSpeed(sim.state);
    c.throttle = 0;
    let gMax = g0;
    let when = NaN;
    for (let i = 0; i < Math.round(2 / DT); i++) {
      sim.step(c);
      if (sim.state.gear > gMax) {
        gMax = sim.state.gear;
        if (Number.isNaN(when)) when = i * DT;
      }
    }
    const up = gMax > g0;
    if (up) ok = false;
    rows.push(`      lift at ${(v0 / KMH).toFixed(0)} km/h in gear ${g0} (${rpm0.toFixed(0)} rpm): ${up ? `shifts UP to ${gMax} after ${when.toFixed(2)} s` : 'holds the gear'}; ${(groundSpeed(sim.state) / KMH).toFixed(0)} km/h and ${sim.state.engine.rpm.toFixed(0)} rpm two seconds later`);
  }
  verdict(ok, `4 lifting off at speed must not shift up:`);
  results.push(...rows);
}

console.log(`track ${track.length.toFixed(0)} m, start straight ends at s=${straightEnd.toFixed(0)}`);
for (const r of results) console.log(r);
