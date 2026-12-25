/**
 * Hands the passes of a frame to the graphics card in two deliveries instead of one for each `render()`.
 *
 * three.js submits every render call by itself: some thirty times a frame, most of them for one full-screen triangle.
 * The browser and the driver do a fixed amount of work for each delivery, and the card may stop between them. While
 * `hold()` is on, finished passes wait here and go out together, in the order they were made.
 *
 * What must not change is what a pass reads. A write to a buffer or a texture takes effect ahead of everything that is
 * submitted later, so one that lands in something a waiting pass still reads has to come after that pass: then the
 * waiting ones go out first. What they read is known from what was drawn in them.
 */
import type { WebGPURenderer } from 'three/webgpu';

/** What is used of three.js 0.188 from here to the class: it has no types for its inside. */
interface Attribute {
  readonly array: unknown;
}
interface Picture {
  readonly renderTarget: unknown;
}
interface Binding {
  readonly isUniformBuffer?: boolean;
  readonly isStorageBuffer?: boolean;
  readonly texture?: Picture;
  readonly attribute?: Attribute;
}
interface BindGroup {
  readonly bindings: readonly Binding[];
  /** Ours: the delivery that the last pass to read it belongs to. */
  readFor?: number;
}
interface Drawn {
  getBindings(): readonly BindGroup[];
  getVertexBuffers(): readonly Attribute[];
  getIndex(): Attribute | null;
}
type Any = never[];
interface Backend {
  readonly device: GPUDevice;
  /** `buffer`: whatever stands for the buffer of a block, see ./uploads. */
  get(binding: Binding): { buffer?: object };
  draw(object: Drawn, info: unknown): void;
  createBindings(group: BindGroup, ...rest: Any): void;
  updateTexture(texture: Picture, ...rest: Any): void;
  updateAttribute(attribute: Attribute, ...rest: Any): void;
  destroyTexture(...args: Any): void;
  destroyAttribute(...args: Any): void;
  destroyUniformBuffer(...args: Any): void;
}

export class Submissions {
  /** Runs before every delivery: the last chance to write what its passes read. */
  beforeSubmit: () => void = () => {};
  private holding = false;
  private readonly waiting: GPUCommandBuffer[] = [];
  /** What was drawn in passes that are still waiting or still being written down. */
  private readonly drawn: Drawn[] = [];
  /** Number of the delivery those passes are for. A bind group they read carries it. */
  private delivery = 1;
  /** The bind group each uniform buffer belongs to. */
  private readonly groupOf = new WeakMap<object, BindGroup>();
  /** Passes being written down: one may be interrupted by another that it needs first. */
  private open = 0;
  /** The write under way lands in something that no waiting pass reads. */
  private harmless = false;
  private readonly submit: (list: GPUCommandBuffer[]) => void;

  /** Call it once for a renderer, after `init()` and before the first draw. */
  constructor(three: WebGPURenderer) {
    const backend = three.backend as unknown as Backend;
    const { device } = backend;
    const { queue } = device;

    this.submit = queue.submit.bind(queue);
    queue.submit = (list) => {
      for (const commands of list) {
        this.open--;
        this.waiting.push(commands);
      }
      if (!this.holding) this.flush();
      return undefined;
    };
    const begin = device.createCommandEncoder.bind(device);
    device.createCommandEncoder = (descriptor) => {
      this.open++;
      return begin(descriptor);
    };

    // Every write there is that did not announce itself, below or in `beforeWrite`.
    const writes = queue as unknown as Record<string, (...args: Any) => undefined>;
    for (const name of ['writeBuffer', 'writeTexture', 'copyExternalImageToTexture']) {
      const write = writes[name]!.bind(queue);
      writes[name] = (...args) => {
        if (!this.harmless) this.flush();
        return write(...args);
      };
    }
    const updateTexture = backend.updateTexture.bind(backend);
    backend.updateTexture = (texture, ...rest) =>
      this.write(texture.renderTarget === null && !this.reads(texture), () => updateTexture(texture, ...rest));
    const updateAttribute = backend.updateAttribute.bind(backend);
    backend.updateAttribute = (attribute, ...rest) =>
      this.write(!this.reads(undefined, attribute), () => updateAttribute(attribute, ...rest));

    // Nothing may be taken away from under a waiting pass.
    for (const name of ['destroyTexture', 'destroyAttribute', 'destroyUniformBuffer'] as const) {
      const destroy = backend[name].bind(backend);
      backend[name] = (...args) => {
        this.flush();
        destroy(...args);
      };
    }

    const createBindings = backend.createBindings.bind(backend);
    backend.createBindings = (group, ...rest) => {
      createBindings(group, ...rest);
      for (const binding of group.bindings) {
        const buffer = binding.isUniformBuffer === true ? backend.get(binding).buffer : undefined;
        if (buffer) this.groupOf.set(buffer, group);
      }
    };
    const draw = backend.draw.bind(backend);
    backend.draw = (object, info) => {
      if (this.holding) {
        this.drawn.push(object);
        const groups = object.getBindings();
        for (let i = 0; i < groups.length; i++) groups[i]!.readFor = this.delivery;
      }
      draw(object, info);
    };
  }

  /** Uniforms are about to change. `buffer`: what three.js keeps for that block. */
  beforeWrite(buffer: object): void {
    if (this.waiting.length > 0 && this.groupOf.get(buffer)?.readFor === this.delivery) this.flush();
  }

  /** From here on, passes wait. */
  hold(): void {
    this.holding = true;
  }

  /** Sends what waits, and from here on every pass at once again. */
  release(): void {
    this.holding = false;
    this.open = 0;
    this.flush();
  }

  /** Sends what waits. */
  flush(): void {
    if (this.waiting.length > 0) {
      this.write(true, this.beforeSubmit);
      this.submit(this.waiting);
      this.waiting.length = 0;
    }
    // A pass that is still being written down has read its share already: that stays on the list for later.
    if (this.open > 0) return;
    this.delivery++;
    this.drawn.length = 0;
  }

  private write(harmless: boolean, work: () => void): void {
    this.harmless = harmless;
    try {
      work();
    } finally {
      this.harmless = false;
    }
  }

  /** Whether anything drawn in a waiting pass reads this picture, or this attribute as vertices, index or storage. */
  private reads(texture?: Picture, attribute?: Attribute): boolean {
    if (this.waiting.length === 0) return false;
    const { drawn } = this;
    // Counted loops: this goes through some 500 bindings a few times a frame.
    for (let i = 0; i < drawn.length; i++) {
      const object = drawn[i]!;
      if (attribute && (object.getIndex() === attribute || object.getVertexBuffers().includes(attribute))) return true;
      const groups = object.getBindings();
      for (let g = 0; g < groups.length; g++) {
        const { bindings } = groups[g]!;
        for (let b = 0; b < bindings.length; b++) {
          const binding = bindings[b]!;
          if (texture ? binding.texture === texture : binding.isStorageBuffer === true && binding.attribute === attribute) return true;
        }
      }
    }
    return false;
  }
}
