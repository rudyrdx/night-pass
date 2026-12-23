// A copy of the game to record or to test: the committed code, built for the address it is published under.
// Everything lands in one temporary folder; nothing in the repository is touched.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmdirSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { ROOT } from '../harness/lib/cli.mjs';

export const TEMP = join(os.tmpdir(), 'np-demo-video');
export const FOLDER = 'night-pass';

/** `overlay`: files of the working copy, relative to the repository, to use instead of the committed ones. */
export function buildSite({ name = 'committed', overlay = [], env = {} } = {}) {
  const work = join(TEMP, name);
  dropBuild(name);
  const src = join(work, 'src');
  mkdirSync(src, { recursive: true });
  const tar = execFileSync('git', ['-C', ROOT, 'archive', '--format=tar', 'HEAD'], { maxBuffer: 2 ** 30 });
  const unpacked = spawnSync('tar', ['-x', '-f', '-'], { cwd: src, input: tar });
  if (unpacked.status !== 0) throw new Error(`tar: ${unpacked.stderr}`);
  for (const path of overlay) cpSync(join(ROOT, path), join(src, path), { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(src, 'node_modules'), 'junction');
  const site = join(work, 'site');
  const vite = join(src, 'node_modules', 'vite', 'bin', 'vite.js');
  execFileSync(process.execPath, [vite, 'build', '--outDir', join(site, FOLDER), '--emptyOutDir'], {
    cwd: src, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, NP_BASE: FOLDER, NP_CACHE: join(work, 'cache'), ...env },
  });
  return site;
}

/** Deletes a build. The junction goes first, on its own, so that nothing can follow it into the real node_modules. */
export function dropBuild(name) {
  const work = join(TEMP, name);
  const link = join(work, 'src', 'node_modules');
  if (existsSync(link)) rmdirSync(link);
  if (existsSync(link)) throw new Error(`${link} is still there: not deleting`);
  rmSync(work, { recursive: true, force: true });
}
