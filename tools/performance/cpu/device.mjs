// A graphics device that draws nothing, for timing the main thread in Node. Every call returns an
// empty object and is counted: the count tells how much the real device would be asked to do, the
// time that is left is the game's and three.js's own. It checks nothing and records nothing.

/** Calls since `reset`, by name, and the bytes handed to writeBuffer. */
export const calls = Object.create(null);
export const reset = () => { for (const k in calls) calls[k] = 0; };
const count = (name, by = 1) => { calls[name] = (calls[name] ?? 0) + by; };

const FEATURES = new Set(['core-features-and-limits', 'depth32float-stencil8', 'texture-compression-bc', 'timestamp-query',
  'rg11b10ufloat-renderable', 'bgra8unorm-storage', 'float32-filterable', 'float32-blendable', 'indirect-first-instance', 'shader-f16']);
const LIMITS = {
  maxTextureDimension1D: 8192, maxTextureDimension2D: 8192, maxTextureDimension3D: 2048, maxTextureArrayLayers: 256, maxBindGroups: 4,
  maxDynamicUniformBuffersPerPipelineLayout: 8, maxDynamicStorageBuffersPerPipelineLayout: 4, maxSampledTexturesPerShaderStage: 16,
  maxSamplersPerShaderStage: 16, maxStorageBuffersPerShaderStage: 8, maxStorageTexturesPerShaderStage: 4, maxUniformBuffersPerShaderStage: 12,
  maxUniformBufferBindingSize: 65536, maxStorageBufferBindingSize: 134217728, maxVertexBuffers: 8, maxBufferSize: 268435456,
  maxVertexAttributes: 16, maxVertexBufferArrayStride: 2048, minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 256,
  maxComputeWorkgroupSizeX: 256, maxComputeInvocationsPerWorkgroup: 256, maxComputeWorkgroupSizeY: 256, maxComputeWorkgroupSizeZ: 64,
  maxComputeWorkgroupsPerDimension: 65535, maxInterStageShaderVariables: 16, maxColorAttachments: 8,
};

class Buffer {
  constructor(d) { this.size = d.size; this.label = d.label; this.usage = d.usage; this.data = null; this.mapState = d.mappedAtCreation ? 'mapped' : 'unmapped'; }
  getMappedRange(offset = 0, size = this.size - offset) { this.data ??= new ArrayBuffer(this.size); return offset || size !== this.size ? this.data.slice(offset, offset + size) : this.data; }
  mapAsync() { count('mapAsync'); this.mapState = 'mapped'; this.data ??= new ArrayBuffer(this.size); return Promise.resolve(); }
  unmap() { this.mapState = 'unmapped'; this.data = null; }
  destroy() { count('destroyBuffer'); }
}
class Texture {
  constructor(d) {
    const { size } = d;
    this.width = size.width ?? size[0]; this.height = size.height ?? size[1] ?? 1; this.depthOrArrayLayers = size.depthOrArrayLayers ?? size[2] ?? 1;
    this.format = d.format; this.usage = d.usage; this.mipLevelCount = d.mipLevelCount ?? 1; this.sampleCount = d.sampleCount ?? 1;
    this.dimension = d.dimension ?? '2d'; this.label = d.label;
  }
  createView() { count('createView'); return {}; }
  destroy() { count('destroyTexture'); }
}
class Pass {
  setPipeline() { count('setPipeline'); }
  setBindGroup() { count('setBindGroup'); }
  setVertexBuffer() { count('setVertexBuffer'); }
  setIndexBuffer() { count('setIndexBuffer'); }
  setViewport() { count('setViewport'); }
  setScissorRect() { count('setScissorRect'); }
  setBlendConstant() { count('setBlendConstant'); }
  setStencilReference() { count('setStencilReference'); }
  draw() { count('draw'); }
  drawIndexed() { count('drawIndexed'); }
  drawIndirect() { count('drawIndirect'); }
  drawIndexedIndirect() { count('drawIndexedIndirect'); }
  executeBundles() { count('executeBundles'); }
  beginOcclusionQuery() { count('occlusionQuery'); }
  endOcclusionQuery() {}
  dispatchWorkgroups() { count('dispatch'); }
  end() {}
  finish() { count('finishBundle'); return {}; }
}
export class BundleEncoder extends Pass {}
class Encoder {
  beginRenderPass() { count('beginRenderPass'); return new Pass(); }
  beginComputePass() { count('beginComputePass'); return new Pass(); }
  copyBufferToBuffer() { count('copy'); }
  copyBufferToTexture() { count('copy'); }
  copyTextureToBuffer() { count('copy'); }
  copyTextureToTexture() { count('copy'); }
  resolveQuerySet() { count('resolveQuerySet'); }
  finish() { return {}; }
}
const queue = {
  submit() { count('submit'); },
  writeBuffer(_buffer, _at, data, from = 0, size) { count('writeBuffer'); count('bytes', (size ?? (data.length ?? data.byteLength) - from) * (data.BYTES_PER_ELEMENT ?? 1)); },
  writeTexture() { count('writeTexture'); },
  copyExternalImageToTexture() { count('copyImage'); },
  onSubmittedWorkDone: () => Promise.resolve(),
};

class Device {
  features = FEATURES;
  limits = LIMITS;
  queue = queue;
  lost = new Promise(() => {});
  adapterInfo = { vendor: 'none', architecture: 'none' };
  createBuffer(d) { count('createBuffer'); return new Buffer(d); }
  createTexture(d) { count('createTexture'); return new Texture(d); }
  createSampler() { count('createSampler'); return {}; }
  createBindGroup() { count('createBindGroup'); return {}; }
  createBindGroupLayout() { count('createBindGroupLayout'); return {}; }
  createPipelineLayout() { return {}; }
  createShaderModule(d) { count('createShaderModule'); return { getCompilationInfo: async () => ({ messages: [] }), size: d.code.length }; }
  createRenderPipeline() { count('createRenderPipeline'); return { getBindGroupLayout: () => ({}) }; }
  createRenderPipelineAsync() { count('createRenderPipelineAsync'); return Promise.resolve({ getBindGroupLayout: () => ({}) }); }
  createComputePipeline() { count('createComputePipeline'); return { getBindGroupLayout: () => ({}) }; }
  createComputePipelineAsync() { count('createComputePipeline'); return Promise.resolve({ getBindGroupLayout: () => ({}) }); }
  createCommandEncoder() { count('createCommandEncoder'); return new Encoder(); }
  createRenderBundleEncoder() { return new BundleEncoder(); }
  createQuerySet(d) { return { count: d.count, destroy() {} }; }
  pushErrorScope() {}
  popErrorScope() { return Promise.resolve(null); }
  addEventListener() {}
  removeEventListener() {}
  destroy() {}
}

export const gpu = {
  getPreferredCanvasFormat: () => 'bgra8unorm',
  wgslLanguageFeatures: new Set(),
  requestAdapter: async () => ({ features: FEATURES, limits: LIMITS, info: { vendor: 'none', architecture: 'none' }, isFallbackAdapter: false, requestDevice: async () => new Device() }),
};

/** What a canvas gives for getContext('webgpu'). */
export function canvasContext(canvas) {
  let current = null;
  return {
    canvas,
    configure() {},
    unconfigure() {},
    getConfiguration: () => null,
    getCurrentTexture() {
      count('getCurrentTexture');
      if (!current || current.width !== canvas.width || current.height !== canvas.height) current = new Texture({ size: [canvas.width, canvas.height], format: 'bgra8unorm' });
      return current;
    },
  };
}
