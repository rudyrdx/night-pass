/**
 * Loads the files listed in public/assets/textures/manifest.json. Owner: textures.
 *
 *   await preloadAll({ renderer });            // once, at start-up
 *   const wall = await loadPBR('concrete_layers_02');                 // or only the maps in use: { maps: ['map'] }
 *   material.map = wall.map;                   // colour, sRGB
 *   material.normalMap = wall.normalMap;       // OpenGL style, +Y up
 *   material.aoMap = material.roughnessMap = material.metalnessMap = wall.armMap;  // R, G, B
 *
 * Every texture is created once and shared: the same id always gives the same objects. Do not change
 * repeat, wrap or filters on them; tile by scaling the uv in the material (`sizeM` is the real size of
 * one tile). After preloadAll() every load resolves from memory, with no request and no allocation of
 * image data.
 */
import {
  EquirectangularReflectionMapping,
  LinearFilter,
  LinearMipmapLinearFilter,
  NearestFilter,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
} from 'three/webgpu';
import type { DataTexture } from 'three/webgpu';
import { download } from '../core/net';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

export const TEXTURE_IDS = [
  'asphalt_02',
  'asphalt_04',
  'asphalt_06',
  'concrete_layers_02',
  'dark_rock_02',
  'rusty_metal_sheet',
  'rusty_metal_04',
  'gravel_stones',
  'concrete',
  'galvanised_steel',
] as const;
export const SKY_IDS = ['kloppenheim_07_puresky'] as const;
export const GENERATED_IDS = ['blue_noise', 'variation', 'wall_grime', 'droplets_normal', 'ripples_normal'] as const;

export type TextureId = (typeof TEXTURE_IDS)[number];
export type SkyId = (typeof SKY_IDS)[number];
export type GeneratedId = (typeof GENERATED_IDS)[number];
export type AssetId = TextureId | SkyId | GeneratedId;

export interface Credit {
  source: string;
  authors: string[];
  licence: string;
  licenceUrl?: string;
}
export interface ImageFile {
  /** Path below public/assets/textures/. */
  file: string;
  bytes: number;
  md5: string;
  width: number;
  height: number;
}
/** Measured from the colour map by tools/assets/albedo.mjs. Linear luminance, 0..1; surfaces as shipped, dry. */
export interface Albedo {
  mean: number;
  /** 5th and 95th percentile. */
  p05: number;
  p95: number;
  /** Mean per channel, linear. */
  rgb: [number, number, number];
  /** Range the mean should fall in for this material; null when nobody has set one. */
  plausible: [number, number] | null;
  flag: 'too bright' | 'too dark' | null;
}
export interface TextureEntry extends Credit {
  role: string;
  res: string;
  sizeM: [number, number];
  maps: { diff: ImageFile; nor_gl: ImageFile; arm: ImageFile };
  albedo: Albedo;
  note: string;
}
export interface SkyEntry extends Credit, ImageFile {
  role: string;
  res: string;
  note: string;
}
export interface GeneratedEntry extends Credit, ImageFile {
  kind: 'noise' | 'data' | 'normal';
  tileable: boolean;
  sizeM?: [number, number];
  channels: Record<string, string>;
  note: string;
}
export interface TextureManifest {
  version: 1;
  textures: Record<TextureId, TextureEntry>;
  skies: Record<SkyId, SkyEntry>;
  generated: Record<GeneratedId, GeneratedEntry>;
  /** Downloads that failed on the last run of tools/assets/fetch.mjs. Empty when all is well. */
  failures: { id: string; error: string }[];
}

export interface PBRTextures {
  readonly id: TextureId;
  /** Base colour. sRGB, decoded to linear by the GPU when sampled. */
  readonly map: Texture;
  /** Tangent-space normal, OpenGL style (green = +V). Linear. */
  readonly normalMap: Texture;
  /** R ambient occlusion, G roughness, B metalness. Linear. */
  readonly armMap: Texture;
  /** Real-world size of one tile, metres. uv in metres divided by this gives the right scale. */
  readonly sizeM: readonly [number, number];
}

/** The pictures of a set: what they are called in the manifest, and whether they hold colour. */
const MAPS = { map: ['diff', true], normalMap: ['nor_gl', false], armMap: ['arm', false] } as const;
export type MapName = keyof typeof MAPS;

export interface LoadOptions<M extends MapName = MapName> {
  /** Only these pictures of the set. A material that does not read one should not have it downloaded. Default: all. */
  maps?: readonly M[];
  /** Default 16 for the road sets, 8 for the rest. The renderer clamps nothing: keep it between 1 and 16. */
  anisotropy?: number;
}

export interface PreloadOptions {
  /** An initialised WebGPURenderer. With it, textures also go to the GPU now instead of at first sight. */
  renderer?: { initTexture(texture: Texture): void };
  /** Limit to the assets the game really uses. Default: everything in the manifest. */
  ids?: readonly AssetId[];
  onProgress?: (done: number, total: number) => void;
}

const BASE = `${import.meta.env.BASE_URL}assets/textures/`;

let manifest: Promise<TextureManifest> | undefined;
let sealed = false;
/** By id and map, `concrete:armMap`. */
const pbr = new Map<string, Promise<Texture>>();
const skies = new Map<SkyId, Promise<DataTexture>>();
const generated = new Map<GeneratedId, Promise<Texture>>();

/**
 * The dev server answers a missing file with index.html and status 200, so the content type is
 * checked as well as the status.
 */
async function request(file: string, type: RegExp): Promise<Response> {
  const response = await download(BASE + file);
  const got = response.headers.get('content-type') ?? '';
  if (!response.ok || !type.test(got)) {
    throw new Error(`textures: cannot load ${BASE + file} (status ${response.status}, type "${got}")`);
  }
  return response;
}

/** Sources, authors and licences are in here too, for the credits screen. */
export function loadManifest(): Promise<TextureManifest> {
  manifest ??= request('manifest.json', /json/).then((r) => r.json() as Promise<TextureManifest>);
  return manifest;
}

/** Decoded off the main thread, with no colour conversion or alpha multiplication by the browser. */
async function image(file: string): Promise<ImageBitmap> {
  const blob = await (await request(file, /^image\//)).blob();
  return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

async function texture(file: string, name: string, colour: boolean, anisotropy: number): Promise<Texture> {
  const t = new Texture(await image(file));
  t.name = name;
  t.colorSpace = colour ? SRGBColorSpace : NoColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

function entry<K extends string, E>(section: Record<K, E>, id: K, what: string): E {
  const e = section[id];
  if (!e) throw new Error(`textures: no ${what} "${id}" in the manifest. Known: ${Object.keys(section).join(', ')}`);
  return e;
}

/** Shares one promise per id, and forgets it when the load fails so that a retry is possible. */
function once<K, V>(cache: Map<K, Promise<V>>, id: K, load: () => Promise<V>): Promise<V> {
  let p = cache.get(id);
  if (!p) {
    if (sealed) console.warn(`textures: "${String(id)}" was not preloaded and is being loaded after start-up`);
    p = load();
    cache.set(id, p);
    p.catch(() => cache.delete(id));
  }
  return p;
}

/** A tiling surface. `anisotropy` only counts on the first call for a map of an id, because the textures are shared. */
export async function loadPBR<M extends MapName = MapName>(id: TextureId, opts: LoadOptions<M> = {}): Promise<Pick<PBRTextures, M | 'id' | 'sizeM'>> {
  const e = entry((await loadManifest()).textures, id, 'texture');
  const anisotropy = opts.anisotropy ?? (e.role === 'road' ? 16 : 8);
  const maps = opts.maps ?? (Object.keys(MAPS) as M[]);
  const loaded = await Promise.all(
    maps.map(async (m) => {
      const [name, colour] = MAPS[m];
      return [m, await once(pbr, `${id}:${m}`, () => texture(e.maps[name].file, `${id}:${name}`, colour, anisotropy))];
    }),
  );
  return { id, sizeM: e.sizeM, ...Object.fromEntries(loaded) };
}

/** Masks, noise and normal maps made by tools/assets/generate.mjs. The manifest says what each channel holds. */
export function loadGenerated(id: GeneratedId): Promise<Texture> {
  return once(generated, id, async () => {
    const e = entry((await loadManifest()).generated, id, 'generated texture');
    const t = await texture(e.file, `generated:${id}`, false, e.kind === 'noise' ? 1 : 8);
    if (e.kind === 'noise') {
      // Filtering or shrinking blue noise turns it into grey.
      t.magFilter = NearestFilter;
      t.minFilter = NearestFilter;
      t.generateMipmaps = false;
    }
    return t;
  });
}

/**
 * Equirectangular HDR sky, linear, half float. Assign it to `scene.environment` (three filters it for
 * rough reflections by itself) and turn it down with `scene.environmentIntensity`.
 */
export function loadSky(id: SkyId): Promise<DataTexture> {
  return once(skies, id, async () => {
    const e = entry((await loadManifest()).skies, id, 'sky');
    const t = await new HDRLoader().loadAsync(BASE + e.file);
    t.name = `sky:${id}`;
    t.mapping = EquirectangularReflectionMapping;
    return t;
  });
}

const includes = <T extends string>(list: readonly T[], id: string): id is T => (list as readonly string[]).includes(id);

/** Loads, decodes and (given a renderer) uploads everything. Rejects if any file is missing. */
export async function preloadAll(opts: PreloadOptions = {}): Promise<void> {
  const ids = opts.ids ?? [...TEXTURE_IDS, ...SKY_IDS, ...GENERATED_IDS];
  let done = 0;
  const all = await Promise.all(
    ids.map(async (id): Promise<Texture[]> => {
      let list: Texture[];
      if (includes(TEXTURE_IDS, id)) {
        const p = await loadPBR(id);
        list = [p.map, p.normalMap, p.armMap];
      } else if (includes(SKY_IDS, id)) {
        list = [await loadSky(id)];
      } else {
        list = [await loadGenerated(id)];
      }
      opts.onProgress?.(++done, ids.length);
      return list;
    }),
  );
  if (opts.renderer) for (const list of all) for (const t of list) opts.renderer.initTexture(t);
  sealed = true;
}

/** Frees every texture. For tests, demos and hot reload. */
export async function disposeAll(): Promise<void> {
  sealed = false;
  const loads: Promise<Texture>[] = [...pbr.values(), ...skies.values(), ...generated.values()];
  pbr.clear();
  skies.clear();
  generated.clear();
  for (const r of await Promise.allSettled(loads)) {
    if (r.status !== 'fulfilled') continue;
    r.value.dispose();
    if (r.value.image instanceof ImageBitmap) r.value.image.close();
  }
}
