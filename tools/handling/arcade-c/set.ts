/** `set=name:value,name:value` on the command line of any script here changes numbers of the slide for that run. Angles in radians. */
import { SLIDE } from '../../../src/sim/arcade.ts';

for (const a of process.argv) {
  if (!a.startsWith('set=')) continue;
  for (const [k, v] of a.slice(4).split(',').map((p) => p.split(':'))) {
    if (!(k! in SLIDE)) throw new Error(`No such number: ${k}`);
    const list = v!.split('/').map(Number);
    (SLIDE as unknown as Record<string, number | number[]>)[k!] = list.length > 1 ? list : list[0]!;
  }
}
