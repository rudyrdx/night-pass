/**
 * The scenery hangs signs, pipes, posts and plants on what the course gives it. Nothing of that has a body the car
 * could touch, so nothing of it may stand where the car drives: a post in the road is a black flash in the picture.
 */
import { BoxGeometry, BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { Track, TrackGeometry, Vec3 } from '../../src/core/types';
import { createTrack } from '../../src/track';
import { createCityTrack, type CityProp } from '../../src/track-city';
import { buildParts } from '../../src/world-city';
import { GLOW } from '../../src/world-city/glow';
import { buildLamps, GlowBuilder } from '../../src/world/lamps';
import { buildProps } from '../../src/world/props';
import { dressTunnels } from '../../src/world/tunnels';
import { buildVerge } from '../../src/world/verge';
import { createCorridor, tell, type Hit, type Point } from './corridor';

/** Stands in for materials nobody draws with here. */
const NOTHING = new Proxy({}, { get: () => ({}) }) as never;

const meshOf = (positions: ArrayLike<number>, indices: ArrayLike<number>): BufferGeometry => {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(Float32Array.from(positions), 3));
  g.setIndex(Array.from(indices));
  return g;
};

/** An empty list of finds means something only if a post in the road is found. */
function findsAPost(track: Track, margin: number): void {
  const road = createCorridor(track, margin);
  const p: Vec3 = [0, 0, 0];
  for (const s of [5, track.length * 0.37, track.length * 0.8]) {
    track.toWorld(s, 1.6, p);
    const hits: Hit[] = [];
    road.look('post', new BoxGeometry(0.12, 6.4, 0.12), new Matrix4().makeTranslation(new Vector3(p[0], p[1] + 3.3, p[2])), hits);
    expect(hits.length, `a post at s ${s}`).toBe(1);
    expect(Math.abs(hits[0]!.d - 1.6)).toBeLessThan(0.2);
  }
}

describe('nothing the scenery makes stands in the road', () => {
  it('in the city', () => {
    const track = createCityTrack();
    // Reflectors are screwed to the barrier's face and stand out from it by the width of a hand.
    const margin = 0.1;
    findsAPost(track, margin);
    const geometry = track.buildGeometry() as TrackGeometry;
    // Signs that the course itself puts on brackets, and shop fronts that are the wall. Not made up by the scenery.
    const placed = geometry.props.filter((p) => /^(chevron|brakeBoard|shop_window)/.test(p.kind));
    const ofTheCourse = ({ x, z }: Point): boolean => placed.some((p) => Math.hypot(p.position[0] - x, p.position[2] - z) < (p as CityProp).size[0] / 2 + 0.3);

    const { glow, parts, casts, props } = buildParts(track, geometry);
    const road = createCorridor(track, margin);
    const hits: Hit[] = [];
    for (const b of parts) if (b.vertexCount) road.look('metal', b.build(), null, hits, ofTheCourse);
    for (const b of casts) {
      const piece = b.piece(0);
      if (piece) road.look('concrete', meshOf(piece.position, piece.index), null, hits, ofTheCourse);
    }
    for (const mesh of props.meshes(NOTHING, NOTHING)) road.lookAt('sign', mesh, hits, ofTheCourse);
    // See-through panels. Points of light and steam have no surface.
    const g = glow.build();
    const corner = g.getAttribute('aCorner');
    const panels = Array.from(g.index!.array).filter((v) => corner.getW(v) === GLOW.panel);
    expect(panels.length).toBeGreaterThan(0);
    road.look('see-through panel', meshOf(g.getAttribute('position').array, panels), null, hits);
    expect(tell(hits)).toEqual([]);
  }, 120_000);

  it('on the mountain, as far as it is solid', () => {
    const track = createTrack();
    // Signs on brackets, emergency phones and the duct along the tunnel wall reach in by up to 0.4 m. The side of the
    // car can touch them, the driver's eye cannot: it is never nearer to a barrier than this.
    const margin = 0.45;
    findsAPost(track, margin);
    const geometry = track.buildGeometry();
    const road = createCorridor(track, margin);
    const hits: Hit[] = [];
    const glow = new GlowBuilder();
    // Bushes, grass and leaves are painted on cards that are mostly holes, and may lean over the shoulder.
    for (const o of buildProps(geometry.props, track, NOTHING, glow).objects) if (!/scrub/.test(o.name)) road.lookAt('prop', o, hits);
    const { concrete, trays } = dressTunnels(track, geometry);
    for (const m of concrete) road.look('tunnel dressing', meshOf(m.positions, m.indices), null, hits);
    for (const g of trays) road.look('cable tray', g, null, hits);
    const mast = geometry.props.find((p) => p.kind === 'mast')?.position ?? null;
    for (const g of buildLamps(geometry.lights, track, glow, mast)) road.look('lamp fitting', g, null, hits);
    let trunks = 0;
    for (const g of buildVerge(track, geometry)) {
      const tone = g.getAttribute('iTone');
      const solid = Array.from(g.index!.array).filter((v) => tone.getW(v) > 0.5);
      trunks += solid.length;
      // Stones lie on the shoulder; the largest are ankle-high.
      road.look('trunk or stone', meshOf(g.getAttribute('position').array, solid), null, hits, ({ high }) => high < 0.35);
    }
    expect(trunks).toBeGreaterThan(0);
    expect(tell(hits)).toEqual([]);
  }, 120_000);
});
