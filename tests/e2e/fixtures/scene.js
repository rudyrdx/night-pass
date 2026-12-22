// The smallest honest WebGPU page: a triangle that moves, drawn every frame.
const WGSL = `
@group(0) @binding(0) var<uniform> t: f32;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let a = t + f32(i) * 2.0944;
  return vec4f(cos(a) * 0.5, sin(a) * 0.8, 0, 1);
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return vec4f(p.x / 1920, p.y / 1080, 0.4, 1);
}`;

export async function drawForever({ blank = false } = {}) {
  const canvas = document.querySelector('canvas');
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format });
  const module = device.createShaderModule({ code: WGSL });
  const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format }] } });
  const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }] });
  const time = new Float32Array(4);
  const frame = (ms) => {
    time[0] = ms / 1000;
    device.queue.writeBuffer(uniform, 0, time);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    if (!blank) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return { device, canvas };
}
