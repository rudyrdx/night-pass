/** What stands on the yard: cones, boards, light masts, and the light of the masts. */
import type { LightInstance, PropInstance, SurfaceSample, Vec3 } from '../core/types';
import { DEG } from '../track/math';
import { LANE_IN, type Bend, type LaneFrame } from './bend';
import { CIRCLES, EDGE_MASTS, EDGE_MAST_RADIUS, EIGHT, LANE_HALF, MAST_HEIGHT, type BendPlan } from './plan';

/** Every kind this map uses. `board_<n>` carries the number of a station, `mark_<text>` one word or figure. */
export const YARD_PROP_KINDS = ['cone', 'board', 'mark', 'mast'] as const;

export interface YardProp extends PropInstance {
  /** What is printed on a board: its number, name and second line. On a mark: the word. */
  print?: { number?: number; title: string; note?: string };
}

type Sample = (x: number, z: number, out: SurfaceSample) => SurfaceSample;

/** Cones along a lane are this far apart on the ground, metres. */
const LANE_GAP = 11;
/** Boards stand this far outside the cones. */
const BESIDE = 1.6;

export function furnish(bends: readonly Bend[], sample: Sample): { props: YardProp[]; lights: LightInstance[] } {
  const props: YardProp[] = [];
  const lights: LightInstance[] = [];
  const g: SurfaceSample = {
    height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true,
  };
  /** `heading`: compass angle of the traffic that has it in view. */
  const put = (kind: string, x: number, z: number, heading = 0, print?: YardProp['print']): void => {
    sample(x, z, g);
    const position: Vec3 = [x, g.height, z];
    props.push({ kind, position, yaw: Math.atan2(-Math.sin(heading * DEG), Math.cos(heading * DEG)), scale: 1, s: g.s, d: g.d, ...(print ? { print } : {}) });
  };

  const ring = (x: number, z: number, radius: number, count: number): void => {
    for (let i = 0; i < count; i++) {
      const a = ((i + 0.5) / count) * 2 * Math.PI;
      put('cone', x + Math.sin(a) * radius, z - Math.cos(a) * radius);
    }
  };
  put('mast', 0, 0);
  ring(0, 0, CIRCLES[0].cones, 20);
  ring(0, 0, CIRCLES[1].cones, 9);
  for (const end of [-1, 1]) ring(EIGHT.x, EIGHT.z + (end * EIGHT.apart) / 2, EIGHT.cones, 13);
  // Station boards stand to the left: there the driver looks through swept glass, not past the mirror.
  put('board', 24.4, 52, 0, { number: 1, title: 'Circle', note: '30 M   15 M' });
  put('board', EIGHT.x + EIGHT.radius - 5.6, 62, 0, { number: 2, title: 'Eight', note: 'Radius 22 M' });

  const f: LaneFrame = { x: 0, z: 0, tx: 0, tz: 0, curvature: 0 };
  bends.forEach((bend, i) => {
    const plan: BendPlan = bend.plan;
    bend.frameAt(bend.length / 2, f);
    const turn = Math.sign(f.curvature);
    const at = (kind: string, u: number, d: number, print?: YardProp['print']): void => {
      bend.frameAt(u, f);
      put(kind, f.x - f.tz * d, f.z + f.tx * d, Math.atan2(f.tx, -f.tz) / DEG, print);
    };
    for (const side of [-1, 1]) {
      let x = Infinity;
      let z = Infinity;
      for (let u = -LANE_IN + 14; u <= bend.to; u += 0.5) {
        bend.frameAt(u, f);
        const cx = f.x - f.tz * side * LANE_HALF;
        const cz = f.z + f.tx * side * LANE_HALF;
        // On the inside of a tight bend the row folds into a few cones.
        if (Math.hypot(cx - x, cz - z) < LANE_GAP) continue;
        if (Math.abs(f.curvature) > 0.01 && Math.sign(f.curvature) === side && Math.hypot(cx - x, cz - z) < LANE_GAP * 1.2) continue;
        x = cx;
        z = cz;
        put('cone', cx, cz);
      }
    }
    // On the outside of the bend, where the eye goes on the way in.
    const outside = -turn * (LANE_HALF + BESIDE);
    at('board', -LANE_IN + 46, -(LANE_HALF + BESIDE + 1), { number: i + 3, title: plan.name, note: plan.note });
    at('mark', -100, outside, { title: '100' });
    at('mark', -50, outside, { title: '50' });
    at('mark', 0, outside, { title: 'Turn' });
  });

  const lamp = (x: number, z: number, height: number, candela: number): void => {
    sample(x, z, g);
    lights.push({ kind: 'flood_sodium', position: [x, g.height + height, z], color: [2.027, 0.791, 0.043], intensity: candela, s: g.s });
  };
  lamp(0, 0, MAST_HEIGHT, 60000);
  for (const a of EDGE_MASTS) {
    const x = Math.sin(a * DEG) * EDGE_MAST_RADIUS;
    const z = -Math.cos(a * DEG) * EDGE_MAST_RADIUS;
    put('mast', x, z, a);
    lamp(x, z, MAST_HEIGHT, 240000);
  }
  return { props, lights };
}
