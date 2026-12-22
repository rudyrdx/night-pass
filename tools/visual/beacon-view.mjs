// Where around the lap is the summit beacon inside what the windscreen shows?
// Geometry only (road frames from the track): it does not know about hills in the way.
//   pnpm exec tsx tools/visual/beacon-view.mjs [s s s ...]
import('../../src/track/index.ts').then((m) => {
  const track = m.createTrack();
  const geometry = track.buildGeometry();
  const beacon = geometry.lights.find((l) => /beacon/.test(l.kind)).position;
  const frame = { s: 0, position: new Array(3).fill(0), tangent: new Array(3).fill(0), right: new Array(3).fill(0), up: new Array(3).fill(0) };
  const inTunnel = (s) => track.zones.some((z) => s > z.startS && s < z.endS);
  const rows = [];
  for (let s = 0; s < track.length; s += 20) {
    track.frameAt(s, frame);
    const p = frame.position, t = frame.tangent, r = frame.right;
    const vx = beacon.at(0) - p.at(0), vy = beacon.at(1) - (p.at(1) + 1.15), vz = beacon.at(2) - p.at(2);
    const ahead = vx * t.at(0) + vz * t.at(2), side = vx * r.at(0) + vz * r.at(2);
    const az = (Math.atan2(side, ahead) * 180) / Math.PI, d = Math.hypot(ahead, side), el = (Math.atan2(vy, d) * 180) / Math.PI;
    rows.push({ s, az: Math.round(az), el: Math.round(el), d: Math.round(d), tunnel: inTunnel(s), ok: !inTunnel(s) && Math.abs(az) < 35 && el > -2 && el < 16 });
  }
  const seen = rows.filter((r) => r.ok).length;
  console.log(`beacon at ${beacon.map((x) => Math.round(x)).join(', ')}; inside the windscreen's view on ${seen} of ${rows.length} points (${Math.round((100 * seen) / rows.length)}% of the lap), before any hill hides it`);
  const runs = [];
  let run = null;
  for (const r of rows) {
    if (r.ok) { run = run ?? { a: r.s, b: r.s, d: r.d, el: r.el }; run.b = r.s; }
    else if (run) { runs.push(run); run = null; }
  }
  if (run) runs.push(run);
  console.log('in view on: ' + runs.map((r) => `${r.a}..${r.b} m (${r.d} m away, ${r.el} deg up at its start)`).join('; '));
  for (const s of process.argv.slice(2).map(Number)) {
    const r = rows.find((x) => x.s >= s);
    console.log(`  at ${s} m: azimuth ${r.az} deg, elevation ${r.el} deg, ${r.d} m away${r.tunnel ? ' (tunnel)' : ''}${r.ok ? '  <- should be visible' : ''}`);
  }
});
