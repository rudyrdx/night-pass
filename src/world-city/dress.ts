/**
 * Signs the scenery hangs on the track's buildings by itself, on top of the
 * ones the track places: names on roofs, boards on tower walls beside the
 * expressway, blades on the upper floors, and a few see-through panels. None of
 * them is a lamp of the lighting module; the light they throw on the walls
 * round them is baked with that of the other small signs.
 */
import type { Vec3 } from '../core/types';
import { packSign, type Building, type CityProp } from '../track-city';
import { rng } from './noise';

/** Indices into the track's SIGN_COLOURS. */
const MAGENTA = 0, CYAN = 1, BLUE = 2, VIOLET = 3, RED = 4, ORANGE = 5, GREEN = 6, WARM = 7, COLD = 8;

/** Which colours rule a stretch (city-map.md section 3), told by what stands there. */
const NEAR_DECK = [CYAN, BLUE, CYAN, COLD, VIOLET, MAGENTA] as const;
const IN_STREET = [MAGENTA, CYAN, MAGENTA, CYAN, RED, WARM, ORANGE, GREEN, VIOLET] as const;
const ON_ROOF = [RED, COLD, CYAN, MAGENTA, BLUE, WARM, VIOLET] as const;

export function dressBuildings(buildings: readonly Building[], roadHeight: (s: number) => number, seed = 61): CityProp[] {
  const r = rng(seed);
  const out: CityProp[] = [];
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  /** `lx`, `y` and `off` are in the building's own frame: along its front, above its foot, out from its wall. */
  const hang = (b: Building, kind: string, lx: number, y: number, off: number, size: Vec3, turn: number, cells: number, colours: readonly number[]): void => {
    const c = Math.cos(b.yaw);
    const s = Math.sin(b.yaw);
    const d = b.depth / 2 + off;
    out.push({
      kind,
      position: [b.x + lx * c + d * s, b.y + y, b.z - lx * s + d * c],
      yaw: b.yaw + turn,
      scale: 1,
      s: b.s,
      d: b.side * 10,
      size,
      variant: packSign(Math.floor(r() * cells), pick(colours), false),
    });
  };
  let sincePanel = 2;
  for (const b of buildings) {
    if (b.role === 'screen') continue;
    const road = roadHeight(b.s) - b.y;
    const onDeck = road > 5;
    // The end of the front that the driver reaches first.
    const toDriver = b.side < 0 ? 1 : -1;

    // Names along the roof edge, read across half the city.
    if (b.height > 22 && b.height < 130 && r() < (b.front ? 0.3 : 0.42)) {
      const h = Math.min(4.6, 1.6 + b.height * 0.03);
      const w = Math.min(b.width * 0.86, h * 4);
      hang(b, 'sign_roof', 0, b.height + 0.4, -0.6, [w, w / 4, 0.3], 0, 4, ON_ROOF);
    }
    if (!b.front) continue;
    if (onDeck) {
      if (!b.tower && b.height < road + 4) continue;
      const room = b.height - road - 6;
      if (++sincePanel >= 6 && b.tower && room > 26) {
        sincePanel = 0;
        hang(b, 'panel', toDriver * b.width * 0.12, road + 7, 1.6, [Math.min(10, b.width * 0.5), 15, 0.1], toDriver * 0.5, 1, [CYAN, MAGENTA, VIOLET]);
      } else if (room > 9 && r() < 0.7) {
        if (r() < 0.6) {
          // A tall board standing out from the corner, one side to each direction of traffic.
          const h = Math.min(room, 9 + 9 * r());
          const w = h / 5;
          hang(b, 'sign_blade', toDriver * (b.width / 2 - 0.5), road + 3 + 6 * r(), w / 2 + 0.3, [w, h, 0.5], (toDriver * Math.PI) / 2, 16, NEAR_DECK);
        } else {
          const h = Math.min(room, 8 + 5 * r());
          hang(b, 'sign_tube', toDriver * b.width * 0.2, road + 3 + 8 * r() * Math.min(1, room / 40), 0.2, [h / 2, h, 0.2], 0, 8, NEAR_DECK);
        }
      }
      continue;
    }
    // Streets: one or two blades above the first floor, now and then a big tube sign on the wall.
    if (b.height < 11) continue;
    const n = b.height > 18 ? 2 : 1;
    for (let k = 0; k < n; k++) {
      if (r() > 0.72) continue;
      const h = 3.4 + 2.6 * r();
      const y = 6.4 + r() * Math.max(0.5, Math.min(b.height, 24) - h - 7);
      if (y + h > b.height - 0.3) continue;
      const lx = (k === 0 ? toDriver : -toDriver) * b.width * (0.12 + 0.32 * r());
      if (r() < 0.66) hang(b, 'sign_blade', lx, y, h / 10 + 0.28, [h / 5, h, 0.28], (toDriver * Math.PI) / 2, 16, IN_STREET);
      else hang(b, 'sign_tube', lx, y, 0.14, [h * 0.55, h * 1.1, 0.15], 0, 8, IN_STREET);
    }
  }
  return out;
}
