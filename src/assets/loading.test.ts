import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { disposeAll, loadPBR } from './index';

const FOLDER = '/assets/textures/';
const asked: string[] = [];

afterEach(async () => {
  await disposeAll();
  vi.unstubAllGlobals();
  asked.length = 0;
});

it('downloads only the pictures of a set that are asked for, and each of them once', async () => {
  vi.stubGlobal('ImageBitmap', class {});
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1 }));
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url.slice(FOLDER.length));
    return url.endsWith('.json')
      ? new Response(readFileSync(`public${url}`), { headers: { 'content-type': 'application/json' } })
      : new Response('picture', { headers: { 'content-type': 'image/jpeg' } });
  });
  const colour = await loadPBR('concrete', { maps: ['map'] });
  expect(asked).toEqual(['manifest.json', 'concrete/concrete_diff_1k.jpg']);
  expect(Object.keys(colour).sort()).toEqual(['id', 'map', 'sizeM']);

  const whole = await loadPBR('concrete');
  expect(whole.map).toBe(colour.map);
  expect(whole.normalMap.name).toBe('concrete:nor_gl');
  expect(whole.armMap.name).toBe('concrete:arm');
  expect(asked.slice(2)).toEqual(['concrete/concrete_nor_gl_1k.jpg', 'concrete/concrete_arm_1k.jpg']);
});
