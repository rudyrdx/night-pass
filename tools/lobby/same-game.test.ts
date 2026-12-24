import { cpSync, mkdtempSync, rmSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sameGame } from './same-game';

it('tells two versions of the driving apart, and not two checkouts of one', () => {
  const folder = mkdtempSync(join(tmpdir(), 'np-same-game-'));
  try {
    cpSync('src', folder, { recursive: true, filter: from => !/\.(png|jpg|json|glb)$/.test(from) });
    const here = sameGame();
    expect(here).toMatch(/^[0-9a-f]{12}$/);
    expect(sameGame(folder)).toBe(here);
    const file = join(folder, 'sim/params.ts');
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'));
    writeFileSync(join(folder, 'sim/another.test.ts'), '// a test');
    writeFileSync(join(folder, 'ui/another.ts'), '// the interface');
    expect(sameGame(folder)).toBe(here);
    appendFileSync(file, '// changed');
    expect(sameGame(folder)).not.toBe(here);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
