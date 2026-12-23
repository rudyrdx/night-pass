/**
 * `set=name:value,name:value` on the command line of any script here changes numbers of the slide for that run, those of
 * the stick as `stick.name:value`. Angles in radians.
 */
import { SLIDE, STICK } from '../../../src/sim/arcade.ts';

for (const a of process.argv) {
  if (!a.startsWith('set=')) continue;
  for (const [k, v] of a.slice(4).split(',').map((p) => p.split(':'))) {
    const [group, name] = k!.startsWith('stick.') ? [STICK, k!.slice(6)] : [SLIDE, k!];
    if (!(name in group)) throw new Error(`No such number: ${k}`);
    const list = v!.split('/').map(Number);
    (group as unknown as Record<string, number | number[]>)[name] = list.length > 1 ? list : list[0]!;
  }
}
