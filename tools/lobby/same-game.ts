import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What decides where a car goes and what two games tell each other. How it looks and sounds is each driver's own. */
const PARTS = ['core', 'game', 'lobby', 'sim', 'track', 'track-city', 'track-yard'];

/** The same for every build of the same source, whenever and wherever it was made. */
export function sameGame(source = join(import.meta.dirname, '../../src')): string {
  const hash = createHash('sha256');
  for (const part of PARTS) {
    const files = readdirSync(join(source, part), { recursive: true, encoding: 'utf8' }).map(f => f.replaceAll('\\', '/'));
    for (const file of files.filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort()) {
      // A checkout may write its line ends either way.
      hash.update(part + '/' + file + '\n' + readFileSync(join(source, part, file), 'utf8').replaceAll('\r\n', '\n'));
    }
  }
  return hash.digest('hex').slice(0, 12);
}
