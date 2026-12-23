/**
 * The texture sets this module uses, from the shared loader in src/assets.
 * Any set that fails to load is replaced by a generated grey surface, so the
 * world always draws. Shared textures are never changed or disposed here.
 */
import type { Texture } from 'three/webgpu';
import { loadGenerated, loadPBR, type TextureId } from '../assets';
import { createFallbackSet, createNoiseTexture, type FallbackSet } from './noise';

/** A surface that makes its own roughness. */
export interface ReliefSet {
  id: string;
  diff: Texture;
  nor: Texture;
  /** Average linear colour of `diff`, so a material can steer the albedo exactly. */
  mean: [number, number, number];
  /** Edge length of one tile, metres. */
  size: number;
}

export interface PbrSet extends ReliefSet {
  /** R ambient occlusion, G roughness, B metal. */
  arm: Texture;
  /** Average of the roughness channel. */
  meanRough: number;
}

export interface WorldTextures {
  noise: Texture;
  /** R drip streaks, G cloudy grime, B speckle; 4 m tile, V up. */
  grime: Texture;
  concrete: PbrSet;
  tunnel: PbrSet;
  rock: PbrSet;
  metal: PbrSet;
  ground: ReliefSet;
  /** Ids that had to be replaced by a generated surface. */
  missing: string[];
  dispose(): void;
}

/** Shared sets and generated images this module loads, for `preloadAll({ renderer, ids })`. */
const SETS = {
  concrete: 'concrete_layers_02',
  tunnel: 'concrete',
  rock: 'dark_rock_02',
  metal: 'galvanised_steel',
  ground: 'gravel_stones',
} as const satisfies Record<string, TextureId>;
export const WORLD_TEXTURE_IDS: readonly string[] = [...Object.values(SETS), 'wall_grime'];

const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

/** Mean of an image, read back from a small canvas. */
function average(image: CanvasImageSource, linearise: boolean): [number, number, number] {
  const n = 32;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [0.2, 0.2, 0.2];
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, n, n);
  const d = ctx.getImageData(0, 0, n, n).data;
  const sum: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) {
    for (let k = 0; k < 3; k++) {
      const v = d[i + k]! / 255;
      sum[k]! += linearise ? toLinear(v) : v;
    }
  }
  return [sum[0] / (n * n), sum[1] / (n * n), sum[2] / (n * n)];
}

export async function loadWorldTextures(): Promise<WorldTextures> {
  const missing: string[] = [];
  const noise = createNoiseTexture();
  let spare: FallbackSet | null = null;
  const fallback = (): FallbackSet => (spare ??= createFallbackSet());

  const relief = async (id: TextureId): Promise<ReliefSet> => {
    const t = await loadPBR(id, { maps: ['map', 'normalMap'] });
    return { id, diff: t.map, nor: t.normalMap, mean: average(t.map.image as CanvasImageSource, true), size: t.sizeM[0] };
  };
  const whole = async (id: TextureId): Promise<PbrSet> => {
    const [set, { armMap }] = await Promise.all([relief(id), loadPBR(id, { maps: ['armMap'] })]);
    return { ...set, arm: armMap, meanRough: average(armMap.image as CanvasImageSource, false)[1] };
  };
  const set = async <S>(id: TextureId, load: (id: TextureId) => Promise<S>): Promise<S | PbrSet> => {
    try {
      return await load(id);
    } catch (error) {
      console.warn(`world: "${id}" replaced by a generated surface`, error);
      missing.push(id);
      return { id: 'generated', ...fallback(), mean: [0.141, 0.137, 0.127], meanRough: 0.76, size: 2 };
    }
  };

  const grimeOrNoise = async (): Promise<Texture> => {
    try {
      return await loadGenerated('wall_grime');
    } catch (error) {
      console.warn('world: "wall_grime" replaced by noise', error);
      missing.push('wall_grime');
      return noise;
    }
  };

  const [concrete, tunnel, rock, metal, ground, grime] = await Promise.all([
    set(SETS.concrete, whole),
    set(SETS.tunnel, whole),
    set(SETS.rock, whole),
    set(SETS.metal, whole),
    set(SETS.ground, relief),
    grimeOrNoise(),
  ]);
  return {
    noise,
    grime,
    concrete,
    tunnel,
    rock,
    metal,
    ground,
    missing,
    dispose() {
      noise.dispose();
      if (spare) for (const t of [spare.diff, spare.nor, spare.arm]) t.dispose();
    },
  };
}
