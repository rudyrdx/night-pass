/**
 * Measures how bright each colour map really is and writes it into the manifest.
 *   node tools/assets/albedo.mjs     measure every surface, update the manifest, print the table
 * fetch.mjs and generate.mjs call measureAlbedo() too, so a new or refreshed map is never without it.
 *
 * Every pixel is decoded from sRGB to linear first and averaged after, as a lamp would see it. (Averaging
 * the encoded values, or shrinking the image first, gives a darker and wrong answer.) `mean`, `p05` and
 * `p95` are linear luminance, Rec. 709 weights; `rgb` is the mean per channel.
 * Owner: textures.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { PUBLIC, readManifest, writeManifest } from './manifest.mjs';

/** Plausible mean for each role, dry. A role that is not here is measured but not judged. */
export const PLAUSIBLE = {
  road: [0.04, 0.12],
  'concrete-wall': [0.2, 0.4],
  'tunnel-lining': [0.2, 0.4],
  'rock-face': [0.1, 0.3],
  gravel: [0.1, 0.3], // crushed rock
  'guard-rail': [0.4, 0.7], // zinc: here the colour is the reflectance of bare metal
};

/** sRGB byte -> linear 0..1 */
const LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
const round = (v) => +v.toFixed(4);

/** `image` is a file's bytes. */
export async function measureAlbedo(image, role) {
  const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error(`expected a colour image, got ${info.channels} channel(s)`);
  const n = info.width * info.height;
  const lum = new Float32Array(n);
  const sum = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const r = LINEAR[data[i * 3]];
    const g = LINEAR[data[i * 3 + 1]];
    const b = LINEAR[data[i * 3 + 2]];
    sum[0] += r;
    sum[1] += g;
    sum[2] += b;
    lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  lum.sort();
  const rgb = sum.map((s) => s / n);
  const mean = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const plausible = PLAUSIBLE[role] ?? null;
  return {
    mean: round(mean),
    p05: round(lum[Math.floor(0.05 * (n - 1))]),
    p95: round(lum[Math.floor(0.95 * (n - 1))]),
    rgb: rgb.map(round),
    plausible,
    flag: !plausible ? null : mean > plausible[1] ? 'too bright' : mean < plausible[0] ? 'too dark' : null,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = await readManifest();
  for (const e of Object.values(manifest.textures)) {
    e.albedo = await measureAlbedo(await readFile(path.join(PUBLIC, e.maps.diff.file)), e.role);
  }
  await writeManifest(manifest);
  const base = manifest.textures.asphalt_02.albedo;
  for (const [id, { role, albedo: a }] of Object.entries(manifest.textures)) {
    const range = a.plausible ? a.plausible.join('-') : 'no range';
    console.log(
      `${id.padEnd(20)} mean ${a.mean.toFixed(4)}  p05 ${a.p05.toFixed(4)}  p95 ${a.p95.toFixed(4)}` +
        `  rgb ${a.rgb.map((v) => v.toFixed(4)).join(' ')}  ${range}  ${a.flag ?? (a.plausible ? 'ok' : 'not judged')}`,
    );
    if (role === 'road' && a !== base) {
      console.log(
        `${''.padEnd(20)} to asphalt_02: x ${(base.mean / a.mean).toFixed(4)}` +
          `, or per channel x ${a.rgb.map((v, k) => (base.rgb[k] / v).toFixed(4)).join(' ')}`,
      );
    }
  }
}
