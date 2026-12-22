// A keyboard driver that behaves like a careful person: it looks at where the car
// is and where the road goes, and holds or taps the same keys a player has.
// It never calls into the game; it only reads state and presses keys.

/**
 * @param st state() from lib.mjs
 * @param opt { aLat: comfortable cornering m/s^2, brake: m/s^2 it plans to brake with, vmax: m/s }
 * @returns list of key codes to hold right now
 */
export function decide(st, opt = {}) {
  const aLat = opt.aLat ?? 4.0;
  const brakeDecel = opt.brake ?? 4.5;
  const vmax = opt.vmax ?? 45;
  const v = Math.max(0, st.speed);
  const keys = [];

  // --- speed: the slowest corner ahead decides, allowing for braking distance ---
  let target = vmax;
  for (let i = 0; i < st.ahead.length; i++) {
    const k = Math.abs(st.ahead[i]);
    if (k < 1e-4) continue;
    const corner = Math.sqrt(aLat / k);
    const x = i * 10;
    const now = Math.sqrt(corner * corner + 2 * brakeDecel * Math.max(0, x - 5));
    if (now < target) target = now;
  }
  if (v < target - 1.0) keys.push('KeyW');
  else if (v > target + 1.5) keys.push('KeyS');

  // --- steering: lane position, heading and the bend just ahead ---
  const lookIndex = Math.min(st.ahead.length - 1, Math.max(1, Math.round((v * 0.6) / 10)));
  const kAhead = st.ahead[lookIndex];
  const target_d = opt.lane ?? 0;
  const u = -0.22 * (st.d - target_d) - 2.4 * st.head + 38 * kAhead + (opt.bias ?? 0);
  // A person taps: hold the key only while the wanted correction is clearly there.
  const dead = v > 25 ? 0.16 : 0.22;
  if (u > dead) keys.push('KeyD');
  else if (u < -dead) keys.push('KeyA');
  return { keys, target, u };
}
