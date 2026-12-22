/** The manifest, the ids in the code and the files on disk must agree. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { GENERATED_IDS, SKY_IDS, TEXTURE_IDS } from './index';
import type { ImageFile, TextureManifest } from './index';

const dir = path.resolve(import.meta.dirname, '../../public/assets/textures');
const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as TextureManifest;

/** sRGB byte -> linear 0..1. */
const LINEAR = Array.from({ length: 256 }, (_, i) => (i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
/** Surfaces made by tools/assets/generate.mjs. */
const OWN = new Set(['galvanised_steel']);

const read = (f: ImageFile): Buffer => {
  const data = readFileSync(path.join(dir, f.file));
  expect(data.length, f.file).toBe(f.bytes);
  expect(createHash('md5').update(data).digest('hex'), f.file).toBe(f.md5);
  return data;
};

/** A tiling normal map has no overall tilt, and every normal points out of the surface. */
function expectLevel(data: Buffer, file: string): void {
  let x = 0;
  let y = 0;
  let minZ = 255;
  for (let i = 0; i < data.length; i += 3) {
    x += data[i]!;
    y += data[i + 1]!;
    minZ = Math.min(minZ, data[i + 2]!);
  }
  const n = data.length / 3;
  expect(Math.abs(x / n - 127.5), file).toBeLessThan(2);
  expect(Math.abs(y / n - 127.5), file).toBeLessThan(2);
  expect(minZ, file).toBeGreaterThan(128);
}

describe('texture manifest', () => {
  it('lists exactly the ids the code knows, and no failed downloads', () => {
    expect(Object.keys(manifest.textures).sort()).toEqual([...TEXTURE_IDS].sort());
    expect(Object.keys(manifest.skies).sort()).toEqual([...SKY_IDS].sort());
    expect(Object.keys(manifest.generated).sort()).toEqual([...GENERATED_IDS].sort());
    expect(manifest.failures).toEqual([]);
  });

  it('credits every asset', () => {
    for (const [id, e] of Object.entries({ ...manifest.textures, ...manifest.skies, ...manifest.generated })) {
      expect(e.source, id).toBeTruthy();
      expect(e.authors.length, id).toBeGreaterThan(0);
      expect(e.licence, id).toBeTruthy();
    }
  });

  it('matches the surface files on disk', async () => {
    for (const [id, e] of Object.entries(manifest.textures)) {
      const size = e.res === '2k' ? 2048 : 1024;
      expect(e.sizeM.every((m) => m > 0.2 && m < 30), id).toBe(true);
      for (const [suffix, f] of Object.entries(e.maps)) {
        const name = `${id}_${suffix}_${e.res}`;
        expect(f.file).toBe(OWN.has(id) ? `generated/${name}.png` : `${id}/${name}.jpg`);
        const meta = await sharp(read(f)).metadata();
        expect([meta.width, meta.height], f.file).toEqual([size, size]);
      }
    }
  });

  it('matches the skies and generated files on disk', async () => {
    for (const e of Object.values(manifest.skies)) {
      expect(read(e).subarray(0, 10).toString('latin1')).toBe('#?RADIANCE');
    }
    for (const e of Object.values(manifest.generated)) {
      const { data, info } = await sharp(read(e)).raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height, info.channels], e.file).toEqual([e.width, e.height, 3]);
      if (e.kind === 'normal') expectLevel(data, e.file);
    }
  });

  it('states the measured albedo of every colour map', async () => {
    for (const [id, e] of Object.entries(manifest.textures)) {
      const data = await sharp(read(e.maps.diff)).raw().toBuffer();
      const sum = [0, 0, 0];
      for (let i = 0; i < data.length; i++) sum[i % 3]! += LINEAR[data[i]!]!;
      const [r, g, b] = sum.map((s) => (s * 3) / data.length) as [number, number, number];
      const a = e.albedo;
      expect(a.mean, id).toBeCloseTo(0.2126 * r + 0.7152 * g + 0.0722 * b, 3);
      [r, g, b].forEach((v, k) => expect(a.rgb[k], id).toBeCloseTo(v, 3));
      expect(a.p05 < a.mean && a.mean < a.p95, id).toBe(true);
      if (!a.plausible) expect(a.flag, id).toBeNull();
      else expect(a.flag, id).toBe(a.mean > a.plausible[1] ? 'too bright' : a.mean < a.plausible[0] ? 'too dark' : null);
    }
  }, 30_000);

  it('has a galvanised set that is level, all metal and as bright as zinc', async () => {
    const { maps, albedo } = manifest.textures.galvanised_steel;
    expectLevel(await sharp(read(maps.nor_gl)).raw().toBuffer(), maps.nor_gl.file);
    const arm = await sharp(read(maps.arm)).raw().toBuffer();
    let rough = 0;
    let minMetal = 255;
    for (let i = 0; i < arm.length; i += 3) {
      rough += arm[i + 1]! / 255;
      minMetal = Math.min(minMetal, arm[i + 2]!);
    }
    expect(minMetal).toBe(255);
    expect((rough * 3) / arm.length).toBeCloseTo(0.45, 2);
    expect(albedo.mean).toBeCloseTo(0.55, 2);
  });
});
