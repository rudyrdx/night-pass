/** The shared texture sets this module uses. A set that fails to load is replaced by a flat one, so the city always draws. */
import { DataTexture, NoColorSpace, RepeatWrapping, RGBAFormat, SRGBColorSpace, UnsignedByteType, type Texture } from 'three/webgpu';
import { loadGenerated, loadPBR, type TextureId } from '../assets';

/** For the assembler's preloadAll({ ids }). */
export const WORLD_TEXTURE_IDS = ['concrete_layers_02', 'concrete', 'galvanised_steel', 'wall_grime'] as const;

/** A surface that takes only its colour from a photograph. */
export interface ColourSet {
  diff: Texture;
  /** Average linear colour of `diff`: a material divides by it to set the albedo itself. */
  mean: [number, number, number];
  /** Edge length of one tile, metres. */
  size: number;
}

export interface PbrSet extends ColourSet {
  nor: Texture;
  /** R ambient occlusion, G roughness, B metal. */
  arm: Texture;
  meanRough: number;
}

export interface CityTextures {
  /** R drip streaks, G cloudy grime, B speckle; 4 m tile, V up. */
  grime: Texture;
  concrete: PbrSet;
  lining: ColourSet;
  steel: ColourSet;
  missing: string[];
  dispose(): void;
}

const toLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

function average(image: CanvasImageSource, linearise: boolean): [number, number, number] {
  const n = 32;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [0.2, 0.2, 0.2];
  ctx.drawImage(image, 0, 0, n, n);
  const d = ctx.getImageData(0, 0, n, n).data;
  const sum: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k]! += linearise ? toLinear(d[i + k]! / 255) : d[i + k]! / 255;
  return [sum[0] / (n * n), sum[1] / (n * n), sum[2] / (n * n)];
}

function flat(rgb: [number, number, number], srgb: boolean): DataTexture {
  const t = new DataTexture(new Uint8Array([...rgb, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

export async function loadCityTextures(): Promise<CityTextures> {
  const missing: string[] = [];
  const own: Texture[] = [];
  const keep = (t: DataTexture): DataTexture => {
    own.push(t);
    return t;
  };
  const colour = async (id: TextureId): Promise<ColourSet> => {
    const t = await loadPBR(id, { maps: ['map'] });
    return { diff: t.map, mean: average(t.map.image as CanvasImageSource, true), size: t.sizeM[0] };
  };
  const whole = async (id: TextureId): Promise<PbrSet> => {
    const [set, t] = await Promise.all([colour(id), loadPBR(id, { maps: ['normalMap', 'armMap'] })]);
    return { ...set, nor: t.normalMap, arm: t.armMap, meanRough: average(t.armMap.image as CanvasImageSource, false)[1] };
  };
  const set = async <S>(id: TextureId, load: (id: TextureId) => Promise<S>): Promise<S | PbrSet> => {
    try {
      return await load(id);
    } catch (error) {
      console.warn(`world-city: "${id}" replaced by a flat surface`, error);
      missing.push(id);
      return { diff: keep(flat([128, 126, 122], true)), nor: keep(flat([128, 128, 255], false)), arm: keep(flat([255, 180, 0], false)), mean: [0.216, 0.209, 0.195], meanRough: 0.7, size: 2 };
    }
  };
  const grime = async (): Promise<Texture> => {
    try {
      return await loadGenerated('wall_grime');
    } catch (error) {
      console.warn('world-city: "wall_grime" missing', error);
      missing.push('wall_grime');
      return keep(flat([90, 110, 60], false));
    }
  };
  const [concrete, lining, steel, streaks] = await Promise.all([set('concrete_layers_02', whole), set('concrete', colour), set('galvanised_steel', colour), grime()]);
  return { concrete, lining, steel, grime: streaks, missing, dispose: () => own.forEach((t) => t.dispose()) };
}
