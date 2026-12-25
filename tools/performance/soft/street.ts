// @ts-nocheck
/**
 * A made-up night drive: sky without geometry, wet ground, walls, lamps far above white, coloured signs, a cabin in front.
 * Written into the scene's three pictures as the game's scene pass would: linear light, motion in NDC, reversed depth.
 */
const NEAR = 0.05, FAR = 6000;
export function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const depthOf = (z) => Math.fround(((NEAR * FAR) / z - NEAR) / (FAR - NEAR));

export function makeScene(seed, { cabin = true, speed = 25, brightness = 1 } = {}) {
  const rnd = mulberry(seed);
  // Things stand in a street along -z: x sideways, y up, z distance ahead.
  const lamps = Array.from({ length: 34 }, () => ({ x: (rnd() < 0.5 ? -1 : 1) * (3 + rnd() * 9), y: 0.3 + rnd() * 6, z: 4 + rnd() * 120, r: 0.04 + rnd() * 0.22, l: 10 ** (1 + rnd() * 3.3), c: [[1, 0.62, 0.28], [1, 0.92, 0.85], [0.7, 0.85, 1], [1, 0.1, 0.06]][Math.floor(rnd() * 4)] }));
  const signs = Array.from({ length: 12 }, () => ({ x: (rnd() < 0.5 ? -1 : 1) * (5 + rnd() * 5), y: 2 + rnd() * 5, z: 8 + rnd() * 80, w: 0.4 + rnd() * 1.6, h: 0.3 + rnd() * 1.2, l: 4 + rnd() * 60, c: [[1, 0.05, 0.1], [0.05, 0.9, 0.3], [0.1, 0.2, 1], [1, 0.8, 0.1], [0.9, 0.1, 0.8]][Math.floor(rnd() * 5)] }));
  const hash = (x, y) => { let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  /** t: seconds; view: { tan, aspect, yaw, pitch, dt, yawRate, pitchRate }. */
  return function paint(color, velocity, depth, t, view) {
    const w = color.w, h = color.h, C = color.data, V = velocity.data, D = depth.data;
    const { tan, aspect, dt } = view;
    const gone = speed * t;
    const jx = view.jx ?? 0, jy = view.jy ?? 0;
    const flowOf = (X, Y, Z) => { // NDC now minus NDC a frame ago, for a thing standing in the street
      const z0 = Z + speed * dt;
      const nx = X / (Z * tan * aspect), ny = Y / (Z * tan);
      const turn = view.yawRate * dt / (tan * aspect), nod = view.pitchRate * dt / tan;
      return [nx - X / (z0 * tan * aspect) + turn, ny - Y / (z0 * tan) + nod, speed * dt];
    };
    const Lamps = lamps.map((s) => ({ ...s, Z: (((s.z - gone) % 124) + 124) % 124 + 2 })), Signs = signs.map((s) => ({ ...s, Z: (((s.z - gone) % 88) + 88) % 88 + 3 }));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const u = (x + 0.5 + jx) / w, v = (y + 0.5 + jy) / h;
      const nx = u * 2 - 1, ny = 1 - v * 2;
      const dx = nx * tan * aspect + view.yaw, dy = ny * tan + view.pitch;
      let Z = 0, r = 0.004, g = 0.0045, b = 0.007, X = 0, Y = 0;
      // walls on both sides, the road, then the sky
      const wall = Math.abs(dx) > 1e-4 ? 9 / Math.abs(dx) : 1e9, ground = dy < -1e-4 ? 1.2 / -dy : 1e9;
      const near = Math.min(wall, ground);
      const top = near === wall ? dy * wall : -9;
      const block = near === wall ? Math.floor((wall + gone) / 7) : 0;
      if (near < 400 && (near === ground || top < 3 + 9 * hash(block, dx > 0 ? 1 : 2))) {
        Z = near; X = dx * Z; Y = dy * Z;
        const cell = near === ground ? hash(Math.floor((Z + gone) * 2), Math.floor(X * 3)) : hash(Math.floor((Z + gone) * 1.5), Math.floor(Y * 2) + 77);
        const lit = near === wall && hash(Math.floor((Z + gone) / 1.6), Math.floor(Y / 1.5) + (dx > 0 ? 9 : 13)) > 0.82 ? 1.8 : 0;
        const pool = near === ground ? 6 * Math.exp(-((X * X) / 14 + Z / 16)) : 0;
        const base = (0.012 + 0.05 * cell + 0.5 * Math.exp(-Z / 22) * cell + pool * (0.4 + cell) + lit) * brightness;
        r = base * 1.0; g = base * (lit ? 0.75 : 0.86); b = base * (lit ? 0.4 : 0.7);
      }
      for (const s of Signs) { const px = (s.x / s.Z - dx) * s.Z, py = (s.y / s.Z - dy) * s.Z; if (Math.abs(px) < s.w && Math.abs(py) < s.h && (Z === 0 || s.Z < Z)) { Z = s.Z; X = s.x; Y = s.y; const k = s.l * brightness * (hash(Math.floor(px * 6) + 50, Math.floor(py * 6)) > 0.4 ? 1 : 0.15); r = s.c[0] * k; g = s.c[1] * k; b = s.c[2] * k; } }
      for (const s of Lamps) { const px = (s.x / s.Z - dx) * s.Z, py = (s.y / s.Z - dy) * s.Z; if (px * px + py * py < s.r * s.r && (Z === 0 || s.Z < Z)) { Z = s.Z; X = s.x; Y = s.y; const k = s.l * brightness; r = s.c[0] * k; g = s.c[1] * k; b = s.c[2] * k; } }
      let f = Z > 0 ? flowOf(X, Y, Z) : null;
      if (cabin) {
        // dashboard, two pillars, a wheel, the roof edge: rigid with the camera but for the shake
        const sx = nx + view.shakeX, sy = ny + view.shakeY;
        const dash = sy < -0.42 + 0.06 * Math.cos(sx * 2.2), roof = sy > 0.86, pillar = Math.abs(sx + 0.78 + sy * 0.12) < 0.07 || Math.abs(sx - 0.93 - sy * 0.05) < 0.08;
        const q = Math.hypot((sx + 0.35) * aspect, sy + 0.78), wheel = q > 0.5 && q < 0.57;
        if (dash || roof || pillar || wheel) {
          Z = wheel ? 0.55 : dash ? 0.7 + 0.5 * Math.max(0, sy + 1) : 0.9 + 0.3 * Math.abs(sx);
          const k = 0.0015 + 0.004 * hash(Math.floor(sx * 90) + 400, Math.floor(sy * 90)) + (dash && Math.abs(sx + 0.35) < 0.16 && Math.abs(sy + 0.6) < 0.09 ? 0.6 * hash(Math.floor(sx * 70), Math.floor(sy * 70) + 9) : 0);
          r = k; g = k * 1.02; b = k * 1.1; f = [view.shakeVX, view.shakeVY, 0.0002];
        }
      }
      C[i] = r; C[i + 1] = g; C[i + 2] = b; C[i + 3] = 1;
      if (Z > 0) { V[i] = f[0]; V[i + 1] = f[1]; V[i + 2] = f[2]; V[i + 3] = 1; D[i] = depthOf(Z); } else { V[i] = V[i + 1] = V[i + 2] = V[i + 3] = 0; D[i] = 0; }
      D[i + 3] = 1;
    }
  };
}
