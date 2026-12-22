/** The road's edges and barriers, for plot.py. */
import { writeFileSync } from 'node:fs';
import { newMap, type MapName } from './trial';
import { newTrackFrame as newFrame } from '../../src/game/maths';
const track = newMap(process.argv[2] as MapName);
const f = newFrame();
const n = Math.floor(track.length);
const step = track.length / n;
const o = { step, x: [] as number[], z: [] as number[], psi: [] as number[], left: [] as number[][], right: [] as number[][], ll: [] as number[][], rl: [] as number[][] };
for (let i = 0; i < n; i++) {
  track.frameAt(i * step, f);
  const [x, , z] = f.position;
  o.x.push(x);
  o.z.push(z);
  o.psi.push(Math.atan2(f.tangent[0], -f.tangent[2]));
  const at = (d: number) => [x + f.right[0] * d, z + f.right[2] * d];
  o.left.push(at(-f.halfWidth));
  o.right.push(at(f.halfWidth));
  o.ll.push(at(f.leftLimit));
  o.rl.push(at(f.rightLimit));
}
writeFileSync(process.argv[3]!, JSON.stringify(o));
