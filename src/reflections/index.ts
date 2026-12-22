/**
 * Road reflections: what a wet road mirrors besides lamps. Lit signs, walls, building fronts, the sky's glow.
 *
 * One shared instance, `roadReflections`, joins the two modules that need it:
 * - src/road hands over its meshes (`addSurface`) and reads the result inside its own material (`mirror`);
 * - src/render tells it where the last frame is (`attach`), how good it may be (`setLevel`) and calls `render()`
 *   once per frame, before it draws the scene.
 * With the level 'off' nothing is drawn, and the road skips every texture read.
 *
 * Order inside one frame: soft copy of the last picture -> trace on the road's meshes -> smooth -> (scene).
 */
import {
  HalfFloatType, Matrix4, Mesh, NodeMaterial, QuadMesh, RenderTarget, RGFormat, Scene, Vector2, Color,
  type PerspectiveCamera, type Texture, type TextureNode, type WebGPURenderer,
} from 'three/webgpu';
import { Fn, If, cameraViewMatrix, float, mix, normalViewGeometry, positionView, smoothstep, texture, uniform, vec2, vec4 } from 'three/tsl';
import { DEFAULT_TUNING, LEVELS, type ReflectionLevel, type ReflectionTuning } from './settings';
import { createSmooth, createSoft } from './smooth';
import { createTraceMaterial, traceUniforms, type N } from './trace';

export type { ReflectionLevel, ReflectionTuning } from './settings';

/** How the surface mirrors at this pixel. Alphas are GGX; `sharpness` is the share of the sharp lobe. */
export interface MirrorLobes {
  alphaSharp: N;
  alphaWide: N;
  sharpness: N;
}

export interface ReflectionStats {
  level: ReflectionLevel;
  /** Draw calls of the last frame. */
  draws: number;
  width: number;
  height: number;
  /** Most depth reads one road pixel can cost. */
  depthReads: number;
}

interface Attached {
  color: TextureNode;
  depth: TextureNode;
}

export class RoadReflections {
  /** Live settings; plain numbers, read every frame. */
  readonly tuning: ReflectionTuning = { ...DEFAULT_TUNING };

  private level: ReflectionLevel = 'off';
  private source: Attached | null = null;
  private readonly scene = new Scene();
  private readonly surfaces = new Map<Mesh, Mesh>();
  private readonly placeholder = new NodeMaterial();

  // Where the road reads. These textures stay the same objects for the life of the page.
  private readonly result = target('Road reflections', 3);
  private readonly mirrorMap = texture(this.result.textures[0]!);
  private readonly smearMap = texture(this.result.textures[1]!);
  private readonly streakMap = texture(this.result.textures[2]!);
  private readonly on = uniform(0);
  private readonly bend = uniform(1);
  private readonly streak = uniform(0);
  private readonly projection = uniform(new Vector2(1, 1));

  private readonly soft = target('Road reflections: soft copy', 1);
  private now = traceTarget('A');
  private before = traceTarget('B');
  private readonly nowMaps = maps(this.now);
  private readonly beforeMaps = maps(this.before);
  private readonly u = traceUniforms();
  private readonly colorTexel = uniform(new Vector2(1, 1));

  private softQuad: QuadMesh | null = null;
  private smooth: ReturnType<typeof createSmooth> | null = null;
  private readonly materials = new Map<ReflectionLevel, NodeMaterial>();

  private readonly lastView = new Matrix4();
  private readonly matrix = new Matrix4();
  private readonly clear = new Color();
  private frame = 0;
  private hasLast = false;
  private hasHistory = false;
  private draws = 0;

  constructor() {
    this.scene.matrixWorldAutoUpdate = false;
  }

  /** The road calls this for every mesh that can be wet. Geometry is shared, not copied. */
  addSurface(mesh: Mesh): () => void {
    const twin = new Mesh(mesh.geometry, this.placeholder);
    twin.name = `${mesh.name} (reflections)`;
    twin.matrixAutoUpdate = false;
    this.surfaces.set(mesh, twin);
    this.scene.add(twin);
    return () => {
      this.scene.remove(twin);
      this.surfaces.delete(mesh);
    };
  }

  /** The renderer calls this once: the finished colour of the last frame (linear cd/m²) and its reversed depth. */
  attach(source: Attached): void {
    this.source = source;
    this.disposePasses();
  }

  setLevel(level: ReflectionLevel): void {
    if (level === this.level) return;
    this.level = level;
    this.hasHistory = false;
    if (level === 'off') this.on.value = 0;
  }

  /**
   * Once per frame, before the scene is drawn, with the camera already in place and NOT yet jittered.
   * `fresh`: the picture of the last frame is of no use (first frame, new size, a cut).
   */
  render(three: WebGPURenderer, camera: PerspectiveCamera, internalWidth: number, internalHeight: number, fresh: boolean): void {
    this.draws = 0;
    const { source, level } = this;
    const px = camera.projectionMatrix.elements[0]!;
    const py = camera.projectionMatrix.elements[5]!;
    if (level === 'off' || source === null || this.surfaces.size === 0) {
      this.on.value = 0;
      this.hasLast = false;
      return;
    }
    const drawsBefore = three.info.render.drawCalls;
    this.projection.value.set(px, py);
    this.bend.value = this.tuning.bend;
    this.streak.value = this.tuning.streak;

    const alpha = three.getClearAlpha();
    three.getClearColor(this.clear as never);
    three.setClearColor(0x000000, 0);

    if (fresh || !this.hasLast) {
      // One frame without reflections; the average starts again with the next.
      this.on.value = 0;
      this.hasHistory = false;
    } else {
      this.resize(internalWidth, internalHeight, level);
      this.prepare(level);
      const u = this.u;
      u.lastFromNow.value.multiplyMatrices(this.lastView, camera.matrixWorld);
      u.frame.value = this.frame % 1024;
      u.history.value = this.hasHistory ? 1 : 0;
      u.smearAlpha.value = this.tuning.smearAlpha;
      u.limit.value = this.tuning.limit;
      u.thickness.value = this.tuning.thickness;
      u.inverseDistance.value.set(1 / camera.near - 1 / camera.far, 1 / camera.far);
      const depthImage = source.depth.value.image as { width: number; height: number };
      u.depthSize.value.set(depthImage.width, depthImage.height);

      three.setRenderTarget(this.soft);
      this.softQuad!.render(three);

      this.swap();
      const material = this.materials.get(level)!;
      for (const [mesh, twin] of this.surfaces) {
        twin.material = material;
        twin.visible = mesh.visible;
        twin.matrixWorld.copy(mesh.matrixWorld);
      }
      three.setRenderTarget(this.now);
      three.render(this.scene, camera);

      three.setRenderTarget(this.result);
      this.smooth!.mesh.render(three);
      three.setRenderTarget(null);
      this.on.value = this.tuning.strength;
      this.hasHistory = true;
    }
    three.setClearColor(this.clear, alpha);
    this.lastView.copy(camera.matrixWorldInverse);
    this.u.lastProjection.value.set(px, py);
    this.hasLast = true;
    this.frame++;
    this.draws = three.info.render.drawCalls - drawsBefore;
  }

  /**
   * For the road's material. `direction`: world direction the mirror looks along, ripples included.
   * Returns rgb = what is seen there, cd/m², a = how sure that is. Not weighted by Fresnel or wetness.
   */
  readonly mirror = (direction: N, _roughness: N, lobes: MirrorLobes): N => Fn(() => {
    const out = vec4(0).toVar();
    If((this.on as N).greaterThan(0), () => {
      const p = (positionView as N).toConst();
      const view = p.normalize().toConst();
      // The mirror image was made for a flat road. A ripple looks elsewhere in it: where the flat road would
      // have looked in that same direction. Things are taken to be twice as far behind the surface as it is.
      const seen = direction.transformDirection(cameraViewMatrix).reflect((normalViewGeometry as N).normalize());
      const shift = seen.sub(view).mul(this.bend).toConst();
      // Rings and swell bend the image; single stones would only shred it into dots, so the bend is kept small.
      const bent = view.add(shift.mul(float(0.05).div(shift.length().max(0.05)))).toConst();
      const project = (q: N): N => {
        const ndc = q.xy.mul(this.projection).div(q.z.negate().max(0.05)).toConst();
        return vec2(ndc.x.mul(0.5).add(0.5), ndc.y.mul(-0.5).add(0.5));
      };
      const flat = project(p).toConst();
      const away = project(p.add(bent.mul(p.z.negate().mul(2)))).toConst();
      const spread = (this.smearMap as N).sample(mix(flat, away, 0.15)).level(0).toConst();
      // Rays that ended on the roof lining or a pillar know nothing. The rest speak for the whole lobe, unless few.
      const sureness = smoothstep(0, 0.6, spread.a).toConst();
      const wide = vec4(spread.rgb.div(spread.a.max(1e-3)).mul(sureness), sureness).toConst();
      const drawn = (this.streakMap as N).sample(mix(flat, away, 0.3)).level(0).toConst();
      const image = (this.mirrorMap as N).sample(away).level(0).toConst();
      // Where the mirror found nothing the smear may still know something.
      const sharp = image.add(wide.mul(float(1).sub(image.a.clamp()))).toConst();
      const film = drawn.add(wide.mul(float(1).sub(drawn.a.clamp()))).toConst();
      const fromWater = mix(mix(sharp, film, smoothstep(0.02, 0.06, lobes.alphaSharp)), wide, smoothstep(0.07, 0.2, lobes.alphaSharp));
      const fromStone = (mix(wide, film, this.streak) as N).mul(float(1).sub(smoothstep(0.35, 0.7, lobes.alphaWide)));
      // The road weights the sum by mix(0.35, 1, sharpness), because stone sends back about a third of what a film
      // does at these angles. Undo the part of that which belongs to one lobe only.
      const share = lobes.sharpness.div(mix(0.35, 1, lobes.sharpness));
      const both = (mix(fromStone, fromWater, share) as N).toConst();
      out.assign(vec4(both.rgb.div(both.a.max(1e-3)), both.a.clamp().mul(this.on)));
    });
    return out;
  })();

  /** For demos and tests. */
  get textures(): { mirror: TextureNode; smear: TextureNode; streak: TextureNode } {
    return { mirror: this.mirrorMap, smear: this.smearMap, streak: this.streakMap };
  }

  stats(): ReflectionStats {
    const s = this.level === 'off' ? null : LEVELS[this.level];
    return {
      level: this.level, draws: this.draws, width: s ? this.now.width : 0, height: s ? this.now.height : 0,
      depthReads: s ? 5 + s.mirrorSteps + s.mirrorHalvings + 1 + s.smearRays * (s.smearSteps + 2) : 0,
    };
  }

  // -------------------------------------------------------------------------

  private resize(width: number, height: number, level: Exclude<ReflectionLevel, 'off'>): void {
    const k = LEVELS[level].scale;
    const w = Math.max(1, Math.round(width * k));
    const h = Math.max(1, Math.round(height * k));
    if (this.now.width !== w || this.now.height !== h) {
      this.now.setSize(w, h);
      this.before.setSize(w, h);
      this.result.setSize(w, h);
      this.hasHistory = false;
    }
    const image = this.source!.color.value.image as { width: number; height: number };
    this.soft.setSize(Math.max(1, image.width >> 2), Math.max(1, image.height >> 2));
    this.colorTexel.value.set(1 / image.width, 1 / image.height);
  }

  private prepare(level: Exclude<ReflectionLevel, 'off'>): void {
    const { color, depth } = this.source!;
    this.softQuad ??= createSoft(color, this.colorTexel, this.u.limit);
    this.smooth ??= createSmooth(this.nowMaps[0]!, this.nowMaps[1]!, this.nowMaps[2]!);
    this.smooth.texel.value.set(1 / this.now.width, 1 / this.now.height);
    if (!this.materials.has(level)) {
      const [lastMirror, lastSmear, lastInfo] = this.beforeMaps as [TextureNode, TextureNode, TextureNode];
      this.materials.set(level, createTraceMaterial(LEVELS[level], { color, depth, soft: texture(this.soft.texture), lastMirror, lastSmear, lastInfo }, this.u));
    }
  }

  private swap(): void {
    [this.now, this.before] = [this.before, this.now];
    this.nowMaps.forEach((m, i) => { m.value = this.now.textures[i] as Texture; });
    this.beforeMaps.forEach((m, i) => { m.value = this.before.textures[i] as Texture; });
  }

  private disposePasses(): void {
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
    (this.softQuad?.material as NodeMaterial | undefined)?.dispose();
    (this.smooth?.mesh.material as NodeMaterial | undefined)?.dispose();
    this.softQuad = null;
    this.smooth = null;
    this.hasLast = false;
    this.hasHistory = false;
  }

  dispose(): void {
    this.disposePasses();
    this.source = null;
    this.on.value = 0;
    for (const t of [this.now, this.before, this.result, this.soft]) t.dispose();
  }
}

/** The one the game uses. */
export const roadReflections = new RoadReflections();

function target(name: string, count: number): RenderTarget {
  const t = new RenderTarget(1, 1, { count, type: HalfFloatType, depthBuffer: false });
  t.textures.forEach((x, i) => { x.name = `${name} ${i}`; });
  return t;
}

function traceTarget(name: string): RenderTarget {
  // Its own depth buffer: beyond a crest the road hides itself.
  const t = new RenderTarget(1, 1, { count: 3, type: HalfFloatType, depthBuffer: true });
  t.textures.forEach((x, i) => { x.name = `Road trace ${name} ${i}`; });
  t.textures[2]!.format = RGFormat;
  return t;
}

function maps(t: RenderTarget): TextureNode[] {
  return t.textures.map((x) => texture(x));
}
