// See fake-game.html. A ring road drawn by one full-screen triangle; colour depends on where the car is.
const q = new URLSearchParams(location.search);
const LENGTH = 3000, HITCH = Number(q.get('hitch') ?? 0), LOAD = Number(q.get('load') ?? 1);
const canvas = document.querySelector('canvas');
canvas.width = innerWidth;
canvas.height = innerHeight;
const device = await (await navigator.gpu.requestAdapter()).requestDevice();
const context = canvas.getContext('webgpu');
const format = navigator.gpu.getPreferredCanvasFormat();
context.configure({ device, format });
const module = device.createShaderModule({ code: `
@group(0) @binding(0) var<uniform> u: vec4f; // s, speed, inside a tunnel
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1, 0, 1);
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let q = (p.xy - vec2f(960, 540)) / 540;
  let z = 1 / max(abs(q.y), 0.02);
  let dash = step(0.5, fract((z * 3 + u.x) / 6)) * step(abs(q.x * z), 0.06) * step(0, q.y);
  let road = step(abs(q.x * z), 1.5) * step(0, q.y) * 0.25 / z;
  return vec4f(mix(vec3f(0.02, 0.03, 0.08), vec3f(0.5, 0.25, 0.05), u.z) + road + dash, 1);
}` });
const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format }] } });
const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }] });

const track = {
  length: LENGTH, closed: true, gridS: 20, startS: 60, finishS: 60, sectorS: [1000, 2000],
  zones: [{ kind: 'tunnel', startS: 700, endS: 850 }],
  frameAt(s, out) {
    const a = (s / LENGTH) * 2 * Math.PI;
    out.s = s;
    out.curvature = s > 1200 && s < 1300 ? 0.03 : s > 2100 && s < 2200 ? -0.025 : 0.0005;
    out.grade = Math.sin(a) * 0.08;
    return out;
  },
};
const state = { s: 20, d: 0, speed: 0, onRoad: true };
let auto = false, running = true, started = false, paused = false, frames = 0;
const advance = (dt) => {
  if (started && auto && !q.has('idle')) state.speed = Math.min(25, state.speed + 6 * dt);
  state.s = (state.s + state.speed * dt) % LENGTH;
};
const draw = () => {
  frames++;
  device.queue.writeBuffer(uniform, 0, new Float32Array([state.s, state.speed, +track.zones.some((z) => state.s > z.startS && state.s < z.endS), 0]));
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  for (let i = 0; i < LOAD; i++) pass.draw(3);
  pass.end();
  device.queue.submit([encoder.finish()]);
};
let last = 0, lastHitch = performance.now();
const loop = (t) => {
  if (!running) return;
  requestAnimationFrame(loop);
  if (paused || t - last < 1000 / 72 - 2) return; // 72 frames a second, like the game
  advance(Math.min(0.1, (t - last) / 1000));
  last = t;
  draw();
  if (started && HITCH && performance.now() - lastHitch > 2000) {
    lastHitch = performance.now();
    while (performance.now() - lastHitch < HITCH);
  }
};
requestAnimationFrame(loop);
const stats = () => ({ phase: started ? 'driving' : 'title', paused, frames, fps: 72, simMs: 0.1, render: { drawCalls: LOAD, triangles: LOAD, gpuMs: 1.5, cpuMs: 0.2, textureBytes: 0 } });
const byHand = (n, dt = 1 / 60) => { running = false; for (let i = 0; i < n; i++) { advance(dt); draw(); } return stats(); };
window.__game = {
  game: { track, sim: { state } },
  start: () => {
    started = true;
    if (q.has('pause')) setTimeout(() => (paused = true), Number(q.get('pause')) * 1000);
  },
  autopilot: (on) => (auto = on),
  jump: (s, speed = 0) => { state.s = s; state.speed = speed; return stats(); },
  step: byHand,
  play: () => { if (!running) { running = true; requestAnimationFrame(loop); } },
  stats,
};
