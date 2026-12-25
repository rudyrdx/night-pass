/**
 * The small pictures that the wet glass reads, in two passes.
 *
 *   outside   what lies outside the car, from a quarter of the picture's size down to a thirty-second: the drops bend it
 *   sources   only lamps and signs, 256 x 128 down to 4 x 2: the glare spreads them over the pane
 *
 * Each is a chain of levels, every level half the size of the one before, a texel the mean of four. Such chains are
 * usually mip levels, and a card draws every mip level in a pass of its own. Changing from one picture to the next costs
 * it more than drawing these few texels, so here the first level of both chains lies side by side in one picture (near)
 * and all coarser ones in another (far), each of them worked out straight from the first.
 *
 * Levels are numbered as in a chain that starts at half the size of the picture for `outside` and at 512 x 256 for
 * `sources`. Nothing reads level 0, so it does not exist.
 */
import { HalfFloatType, LinearFilter, NodeMaterial, RenderTarget, Vector2, Vector4, type Node, type QuadMesh, type Texture, type TextureNode, type WebGPURenderer } from 'three/webgpu';
import { Fn, If, Loop, float, int, mix, renderGroup, screenCoordinate, texture, uniform, vec2, vec4 } from 'three/tsl';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V4 = Node<'vec4'>;

export const SOURCES: readonly [number, number] = [512, 256];
/** The coarsest level of each chain that anything reads. */
export const OUTSIDE_LAST = 4;
export const SOURCES_LAST = 7;
/** Keeps reads of the outside view off its border, as a share of the picture. */
const BORDER = 0.002;

interface Level {
  size: Vector2;
  origin: Vector2;
}

/** Where every level lies: `levels[n]`, n from 1. Sizes in texels. */
export interface Layout {
  near: [number, number];
  far: [number, number];
  outside: Level[];
  sources: Level[];
}

const level = (w: number, h: number, x: number, y: number): Level => ({ size: new Vector2(w, h), origin: new Vector2(x, y) });
const halved = ({ size }: Level): [number, number] => [Math.max(1, size.x >> 1), Math.max(1, size.y >> 1)];

/** `halfWidth`, `halfHeight`: half the size of the picture. */
export function layOut(halfWidth: number, halfHeight: number): Layout {
  const outside: Level[] = [];
  const sources: Level[] = [];
  outside[1] = level(Math.max(1, halfWidth >> 1), Math.max(1, halfHeight >> 1), 0, 0);
  sources[1] = level(SOURCES[0] >> 1, SOURCES[1] >> 1, outside[1].size.x, 0);
  // The second level on top, all smaller ones in a row below it.
  const stack = (chain: Level[], last: number, left: number): void => {
    const [w, h] = halved(chain[1]!);
    chain[2] = level(w, h, left, 0);
    let x = left;
    for (let n = 3; n <= last; n++) {
      chain[n] = level(...halved(chain[n - 1]!), x, h);
      x += chain[n]!.size.x;
    }
  };
  stack(outside, OUTSIDE_LAST, 0);
  const middle = outside[2]!.size.x + outside.slice(3).reduce((sum, l) => sum + l.size.x, 0);
  stack(sources, SOURCES_LAST, middle);
  const [a, b, c, d] = [outside[1], sources[1], outside[2]!, sources[2]!];
  return {
    near: [a.size.x + b.size.x, Math.max(a.size.y, b.size.y)],
    far: [middle + d.size.x, Math.max(c.size.y + outside[3]!.size.y, d.size.y + sources[3]!.size.y)],
    outside,
    sources,
  };
}

/** One level as the shaders see it. */
class Place {
  readonly size = uniform(new Vector2(1, 1)).setGroup(renderGroup) as unknown as V2 & { value: Vector2 };
  readonly origin = uniform(new Vector2()).setGroup(renderGroup) as unknown as V2 & { value: Vector2 };
  /** From a position in the level, 0..1, to one in the whole picture: xy scale, zw offset. */
  readonly fit = uniform(new Vector4(1, 1, 0, 0)).setGroup(renderGroup) as unknown as V4 & { value: Vector4 };
  /** Half a texel, as a share of the level: closer to its edge a read would take in the neighbour's. */
  readonly edge = uniform(new Vector2()).setGroup(renderGroup) as unknown as V2 & { value: Vector2 };

  constructor(private readonly border: number) {}

  set({ size, origin }: Level, [w, h]: [number, number]): void {
    this.size.value.copy(size);
    this.origin.value.copy(origin);
    this.fit.value.set(size.x / w, size.y / h, origin.x / w, origin.y / h);
    this.edge.value.set(Math.max(this.border, 0.5 / size.x), Math.max(this.border, 0.5 / size.y));
  }
}

const target = (name: string): RenderTarget => {
  const t = new RenderTarget(1, 1, { depthBuffer: false, type: HalfFloatType });
  t.texture.name = name;
  t.texture.generateMipmaps = false;
  t.texture.minFilter = LinearFilter;
  t.texture.magFilter = LinearFilter;
  return t;
};

/** What the first level of each chain shows. Called inside an Fn. */
export interface Subjects {
  /** Light, and how much of the place is outside the car. `place`: position in the picture in half-size pixels, less a half. */
  outside(place: V2, half: V2): V4;
  /** `at`: position in the picture, 0..1. */
  sources(at: V2): V4;
  /** 1 = the camera is outside the car: no glass, so no glare. */
  outsideCar: F;
}

export class GlassViews {
  private readonly near = target('views from the glass');
  private readonly far = target('views from the glass, coarser');
  private readonly nearMaterial = new NodeMaterial();
  private readonly farMaterial = new NodeMaterial();
  private readonly half = uniform(new Vector2(1, 1)).setGroup(renderGroup);
  private readonly outsideAt = Array.from({ length: OUTSIDE_LAST + 1 }, () => new Place(BORDER));
  private readonly sourcesAt = Array.from({ length: SOURCES_LAST + 1 }, () => new Place(0));
  /** Both pictures hold something, and what draws them has been compiled. */
  drawn = false;
  private reads: readonly [TextureNode, TextureNode] = [texture(this.near.texture), texture(this.far.texture)];

  /** The pass that owns this wraps the two pictures, so that whoever reads `outside()` has it run first. */
  readThrough(wrap: (picture: Texture) => TextureNode): void {
    this.reads = [wrap(this.near.texture), wrap(this.far.texture)];
  }

  /** Call before drawing. */
  resize(width: number, height: number): void {
    const w = Math.max(2, width >> 1);
    const h = Math.max(2, height >> 1);
    if (this.half.value.x === w && this.half.value.y === h) return;
    this.half.value.set(w, h);
    const l = layOut(w, h);
    this.near.setSize(...l.near);
    this.far.setSize(...l.far);
    for (let n = 1; n <= OUTSIDE_LAST; n++) this.outsideAt[n]!.set(l.outside[n]!, n === 1 ? l.near : l.far);
    for (let n = 1; n <= SOURCES_LAST; n++) this.sourcesAt[n]!.set(l.sources[n]!, n === 1 ? l.near : l.far);
    this.drawn = false;
  }

  /** `shared` is the context of the pass that reads the result. */
  setup(shared: unknown, subjects: Subjects): void {
    for (const [m, name] of [[this.nearMaterial, 'views from the glass'], [this.farMaterial, 'views from the glass, coarser']] as const) {
      (m as unknown as { contextNode: unknown }).contextNode = shared;
      m.name = name;
      m.fog = false;
      m.needsUpdate = true;
    }
    this.drawn = false;
    const indoors = subjects.outsideCar.lessThan(0.5);
    const pixel = screenCoordinate.xy as unknown as V2;
    /** Runs `body` with the position in the level, in texels, for the pixels that belong to it. */
    const within = (p: Place, body: (texel: V2) => void): void => {
      const q = pixel.sub(p.origin).toVar();
      If(q.x.greaterThan(0).and(q.y.greaterThan(0)).and(q.x.lessThan(p.size.x)).and(q.y.lessThan(p.size.y)), () => body(q as unknown as V2));
    };

    this.nearMaterial.fragmentNode = Fn(() => {
      const out = vec4(0).toVar();
      const first = this.outsideAt[1]!;
      within(first, (q) => {
        out.assign(subjects.outside(q.div(first.size).mul(this.half).sub(0.5) as unknown as V2, this.half as unknown as V2));
      });
      If(indoors, () => {
        const second = this.sourcesAt[1]!;
        within(second, (q) => {
          out.assign(subjects.sources(q.div(second.size) as unknown as V2));
        });
      });
      return out;
    })() as unknown as V4;

    const fine = texture(this.near.texture);
    /** A read of the first level, between texels as the card does it. */
    const read = (p: Place, at: V2): V4 => fine.sample(at.mul(p.fit.xy).add(p.fit.zw)).level(float(0)) as unknown as V4;

    this.farMaterial.fragmentNode = Fn(() => {
      const out = vec4(0).toVar();
      /**
       * Level `n` at a position 0..1, the way a card blends it from the four texels round it, each of them made the
       * same way from the level before. At even sizes these are plain means of four; at odd ones the weights shift.
       */
      const outside = (n: number, at: V2): V4 => {
        if (n === 1) return read(this.outsideAt[1]!, at);
        const { size } = this.outsideAt[n]!;
        const place = at.mul(size).sub(0.5).toVar();
        const first = place.floor().toVar();
        const share = place.sub(first).toVar();
        const sum = vec4(0).toVar();
        for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
          const corner = first.add(vec2(i, j)).clamp(vec2(0), size.sub(1)).add(0.5).div(size).toVar();
          sum.addAssign(outside(n - 1, corner as unknown as V2).mul((i ? share.x : share.x.oneMinus()).mul(j ? share.y : share.y.oneMinus())));
        }
        return sum as unknown as V4;
      };
      for (let n = 2; n <= OUTSIDE_LAST; n++) {
        const p = this.outsideAt[n]!;
        within(p, (q) => {
          out.assign(outside(n - 1, q.div(p.size) as unknown as V2));
        });
      }
      If(indoors, () => {
        // Powers of two: the plain mean of a block of the first level, one read for every four texels.
        const reads = int(0).toVar();
        const corner = vec2(0).toVar();
        for (let n = 2; n <= SOURCES_LAST; n++) {
          within(this.sourcesAt[n]!, (q) => {
            reads.assign(2 ** (n - 2));
            corner.assign(q.floor().mul(2 ** (n - 1)));
          });
        }
        If(reads.greaterThan(0), () => {
          const p = this.sourcesAt[1]!;
          const sum = vec4(0).toVar();
          Loop({ start: 0, end: reads.mul(reads), type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
            const nth = vec2(float(i.mod(reads)), float(i.div(reads)));
            sum.addAssign(read(p, corner.add(nth.mul(2)).add(1).div(p.size) as unknown as V2));
          });
          out.assign(sum.div(float(reads.mul(reads))));
        });
      });
      return out;
    })() as unknown as V4;
  }

  /** Expects renderer state to be saved and restored by the caller. */
  render(renderer: WebGPURenderer, quad: QuadMesh): void {
    renderer.autoClear = true;
    for (const [to, material] of [[this.near, this.nearMaterial], [this.far, this.farMaterial]] as const) {
      renderer.setRenderTarget(to);
      quad.material = material;
      quad.name = material.name;
      quad.render(renderer as never);
    }
    this.drawn = true;
  }

  /** Reads a chain at a position 0..1 and a level that need not be a whole number, as a card reads mip levels. */
  private sampled([near, far]: readonly [TextureNode, TextureNode], chain: readonly Place[], at: V2, wanted: number): V4 {
    const tap = (n: number): V4 => {
      const p = chain[n]!;
      return (n === 1 ? near : far).sample(at.clamp(p.edge, p.edge.oneMinus()).mul(p.fit.xy).add(p.fit.zw)).level(float(0)) as unknown as V4;
    };
    const n = Math.floor(wanted + 1e-6);
    const between = wanted - n;
    if (n < 1 || n + (between > 1e-6 ? 1 : 0) >= chain.length) throw new Error(`the glass keeps no level ${wanted}`);
    return between > 1e-6 ? (mix(tap(n), tap(n + 1), between) as unknown as V4) : tap(n);
  }

  /** TSL: light outside the car, a = how much of it is outside. */
  outside(at: V2, wanted: number): V4 {
    return this.sampled(this.reads, this.outsideAt, at, wanted);
  }

  /** TSL: light of lamps and signs, cd/m2. For a pass that is drawn after render(), not for the one that owns this. */
  sources(at: V2, wanted: number): Node<'vec3'> {
    return this.sampled([texture(this.near.texture), texture(this.far.texture)], this.sourcesAt, at, wanted).rgb as unknown as Node<'vec3'>;
  }

  dispose(): void {
    this.near.dispose();
    this.far.dispose();
    this.nearMaterial.dispose();
    this.farMaterial.dispose();
  }
}
