import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { lanPreview } from './vite.config';

const dummy = {
  NP_LOBBY_HOST: '192.168.0.8',
  NP_LOBBY_CERT: '../dummy.crt',
  NP_LOBBY_KEY: '../dummy.key',
};
const canonical = (file: string) => resolve(file);

it('keeps local preview offline and requires all three settings for LAN', async () => {
  const dns = vi.fn(async () => '192.168.0.8');
  const path = vi.fn(canonical);
  expect(await lanPreview({}, dns, path)).toBeUndefined();
  for (const field of Object.keys(dummy)) {
    await expect(lanPreview({ ...dummy, [field]: undefined }, dns, path)).rejects.toThrow('together');
  }
  expect(dns).not.toHaveBeenCalled();
  expect(path).not.toHaveBeenCalled();
});

it('binds a trusted name to one private address with HTTPS and no CORS', async () => {
  const dns = vi.fn(async () => '172.31.0.8');
  const result = await lanPreview({ ...dummy, NP_LOBBY_HOST: 'game.home.arpa' }, dns, canonical);
  expect(dns).toHaveBeenCalledWith('game.home.arpa');
  expect(result).toEqual({
    host: '172.31.0.8', cors: false,
    https: { cert: resolve(dummy.NP_LOBBY_CERT), key: resolve(dummy.NP_LOBBY_KEY) },
  });
});

it('rejects wildcard and public addresses and project-local private material', async () => {
  const dns = async () => '203.0.113.1';
  for (const host of ['0.0.0.0', '::', '172.32.0.1', 'game.invalid']) {
    await expect(lanPreview({ ...dummy, NP_LOBBY_HOST: host }, dns, canonical)).rejects.toThrow('IPv4');
  }
  for (const field of ['NP_LOBBY_CERT', 'NP_LOBBY_KEY']) {
    await expect(lanPreview({ ...dummy, [field]: 'public/file' }, dns, canonical)).rejects.toThrow('outside');
  }
});
