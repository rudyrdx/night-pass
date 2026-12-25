import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, PerspectiveCamera, PlaneGeometry, Vector3, type NodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { LightInstance, TrackFrame, VehicleInfo } from '../core/types';
import { computeHeadlights, createHeadlightState } from '../core/headlights';
import { neutralFrame } from '../render/neutralFrame';
import { createTrack } from '../track';
import { carLamps, createLampSelector, createLighting } from './index';
import { blinkLevel, buildLampField, buildLamps, CELL_LAMPS, GRID, MAX_LAMPS, shapeOf } from './lamps';
import { cutoffHeight, highBeamCandela, lowBeamCandela, sideSpillCandela } from './pattern';
import { inBlocks } from './haze';
import { reflected, RigLight, seenHeadlights, takesLight } from './rig-light';
import { applyHeadlights, headlights } from './shared';

const info = { bodyHalfExtents: [0.82, 0.5, 2.2] } as unknown as VehicleInfo;

const tan = (deg: number) => Math.tan((deg * Math.PI) / 180);
/** Angles from the horizontal, as in the visual spec; the lamp frame is dipped by 0.6 degrees. */
const low = (h: number, v: number) => lowBeamCandela(tan(h), tan(v + 0.6));
const high = (h: number, v: number) => highBeamCandela(tan(h), tan(v + 0.6));

describe('low beam', () => {
  it('meets the check points of the visual spec', () => {
    expect(low(1.15, -0.57)).toBeGreaterThan(7500);
    expect(low(0, -0.86)).toBeGreaterThan(3750);
    expect(low(-3.43, -0.86)).toBeLessThan(9375);
    expect(low(-9, -1.72)).toBeGreaterThan(1250);
    expect(low(-3.43, 0.57)).toBeLessThan(250);
  });
  it('has a sharp flat edge on the left and climbs on the right', () => {
    expect(low(-4, -1.1) / low(-4, 0)).toBeGreaterThan(20);
    expect(cutoffHeight(-5)).toBeLessThan(0.05);
    expect(cutoffHeight(3)).toBeGreaterThan(0.7);
  });
});

describe('edges of the pattern', () => {
  it('leaves the wall beside the driver and the ground under the bumper dark', () => {
    for (const beam of [low, high]) {
      for (const h of [-36, 36]) for (let v = -20; v < 6; v++) expect(beam(h, v)).toBeLessThan(300);
      for (const h of [-46, 46, 60]) for (let v = -20; v < 6; v++) expect(beam(h, v)).toBe(0);
      expect(beam(0, -25)).toBe(0);
    }
  });
  it('joins both lamps into one pool with the hot spot right of centre at 10 m', () => {
    const lux = (x: number) => [-0.62, 0.62].reduce((sum, lamp) => sum + low((Math.atan2(x - lamp, 10) * 180) / Math.PI, (-Math.atan2(0.64, 10) * 180) / Math.PI), 0);
    const across = Array.from({ length: 81 }, (_, i) => lux((i - 40) / 10));
    const peak = across.indexOf(Math.max(...across));
    expect((peak - 40) / 10).toBeGreaterThan(-0.4);
    expect(across[40]! / across[peak]!).toBeGreaterThan(0.7);
    const wide = across.filter((e) => e > 0.12 * across[peak]!).length / 10;
    expect(wide).toBeGreaterThan(6);
  });
});

describe('weak light beside the beam', () => {
  const spill = (h: number, v: number) => sideSpillCandela(tan(h), tan(v + 0.6));
  it('reaches trunks and rock beside the road, above the cutoff', () => {
    for (const h of [-15, 15]) for (const v of [0, 4, 8]) expect(spill(h, v)).toBeGreaterThan(400);
  });
  it('leaves the road ahead, the oncoming lane and the side windows alone', () => {
    for (let v = -20; v < 25; v++) {
      expect(spill(0, v)).toBe(0);
      expect(spill(-3.43, v)).toBe(0);
      for (const h of [-36, 36]) expect(spill(h, v) + low(h, v)).toBeLessThan(420);
      for (const h of [-46, 46]) expect(spill(h, v)).toBe(0);
    }
    expect(spill(12, 26)).toBe(0);
    expect(spill(12, -10)).toBeLessThan(0.05 * spill(12, 0));
  });
});

describe('high beam', () => {
  it('lights the air above the low-beam cutoff, where the driver looks', () => {
    expect(high(0, 0) / low(0, 0.5)).toBeGreaterThan(50);
  });
});

describe('lamp grid', () => {
  const geometry = createTrack().buildGeometry();
  const lamps = buildLamps(geometry.lights);
  const field = buildLampField(lamps);
  it('drops no lamp on the real course', () => {
    expect(lamps.length).toBeGreaterThan(10);
    expect(field.droppedFromCells).toBe(0);
  });
  it('holds slopes instead of edges, so that the shader need not divide', () => {
    lamps.forEach(({ profile }, i) => {
      expect(field.data[i * 4 + 3]! * profile.range ** 2).toBeCloseTo(1, 5);
      const [cut0, slope, down, ceiling] = field.data.slice((MAX_LAMPS * 2 + i) * 4, (MAX_LAMPS * 2 + i) * 4 + 4);
      expect(cut0! + 1 / slope!).toBeCloseTo(profile.cut[1], 5);
      expect([cut0, down]).toEqual([Math.fround(profile.cut[0]), Math.fround(profile.down)]);
      expect(2 / ceiling! / profile.ceiling).toBeCloseTo(1, 5);
    });
  });
  it('lists every lamp that reaches a point', () => {
    let checked = 0;
    for (let i = 0; i < 4000; i++) {
      const lamp = lamps[i % lamps.length]!;
      const a = i * 2.399;
      const r = lamp.profile.range * ((i * 0.618) % 1);
      const x = lamp.position[0] + Math.cos(a) * r;
      const z = lamp.position[2] + Math.sin(a) * r;
      const cx = Math.floor((x - field.originX) / field.cell);
      const cz = Math.floor((z - field.originZ) / field.cell);
      const o = (cz * GRID + cx) * CELL_LAMPS;
      expect([...field.grid.slice(o, o + CELL_LAMPS)]).toContain((i % lamps.length) + 1);
      checked++;
    }
    expect(checked).toBe(4000);
  });
});

describe('lights nobody told us about', () => {
  const at = (kind: string, color: [number, number, number], intensity: number, x = 0, z = 0): LightInstance => ({ kind, position: [x, 5, z], color, intensity, s: -z });
  it('are lit from their own colour and intensity', () => {
    const [cyan, blue, amber] = buildLamps([at('holo_koi', [0.07, 1.23, 1.45], 1800), at('zorp', [0, 0, 1], 400), at('noodles', [1, 0.7, 0.05], 900)]);
    expect([cyan!.shape, blue!.shape, amber!.shape]).toEqual(['open', 'open', 'open']);
    expect(cyan!.rgb[2] / cyan!.rgb[1]).toBeCloseTo(1.45 / 1.23, 5);
    expect(amber!.rgb[1] / amber!.rgb[0]).toBeCloseTo(0.7, 5);
    expect(blue!.rgb[2]).toBeGreaterThan(0);
    expect(cyan!.profile.range).toBeGreaterThan(blue!.profile.range);
    expect(['bridge_sodium', 'street_led', 'portal_sodium', 'tunnel_sodium', 'screen_wall', 'signal_flash'].map(shapeOf)).toEqual(['pole', 'pole', 'pole', 'tunnel', 'open', 'open']);
    // The colour of a sodium lamp, but it is a sign: it stays one.
    const [sign] = buildLamps([at('sign_noodles', [2.03, 0.79, 0.04], 900)]);
    expect(sign!.shape).toBe('open');
    expect(sign!.rgb[2] / sign!.rgb[0]).toBeCloseTo(0.04 / 2.03, 6);
  });
  it('blink as signals do: 1 Hz, half on, neighbours alternating', () => {
    const lamps = buildLamps([1, 2, 3, 4].map((i) => at('signal_flash', [3.2, 0.42, 0.05], 300, 0, -i)));
    expect(lamps.map((l) => l.blink)).toEqual([1, 2, 1, 2]);
    let on = 0;
    for (let i = 0; i < 1000; i++) {
      const t = i / 1000;
      on += blinkLevel(t, 1);
      expect(blinkLevel(t + 7, 1)).toBeCloseTo(blinkLevel(t, 1), 9);
      expect(blinkLevel(t + 0.5, 2)).toBeCloseTo(blinkLevel(t, 1), 9);
    }
    expect(Math.abs(on / 1000 - 0.5)).toBeLessThan(0.05);
    expect(blinkLevel(0.9, 0)).toBe(1);
  });
  it('are seen past the barrier they stand behind', () => {
    const track = createTrack();
    const f: TrackFrame = {
      s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4, leftLimit: -5, rightLimit: 5,
      leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
    };
    track.frameAt(300, f);
    const d = f.leftLimit - 4; // behind the concrete wall
    const [sign] = buildLamps([{
      kind: 'sign_cyan', position: [f.position[0] + f.right[0] * d, f.position[1] + 1.5, f.position[2] + f.right[2] * d], color: [0.07, 1.23, 1.45], intensity: 1800, s: 300,
    }], track);
    expect(Math.min(...sign!.sight.slice(0, 8))).toBeGreaterThan(0.9);
  });
  it('fit however crowded the street is, by shortening the weakest', () => {
    // 90 signs of all colours within 60 m: far more than any one spot can list.
    const signs = Array.from({ length: 90 }, (_, i) => at('sign', [i % 3 ? 0.2 : 3, 0.9, i % 2 ? 3 : 0.1], 300 + 60 * (i % 30), (i % 2) * 20, -(i / 90) * 60));
    const field = buildLampField(buildLamps(signs));
    expect(field.droppedFromCells).toBe(0);
    expect(field.maxPerCell).toBeLessThanOrEqual(CELL_LAMPS);
    expect(field.shortened).toBeGreaterThan(0);
    expect(Math.min(...field.lamps.map((l) => l.profile.range))).toBeGreaterThan(4);
  });
  it('keep the strongest when a map has more than the table holds', () => {
    const many = Array.from({ length: 1500 }, (_, i) => at('sign', [1, 1, 1], 100 + i, (i % 40) * 30, -Math.floor(i / 40) * 30));
    const lamps = buildLamps(many);
    expect(lamps.length).toBe(1024);
    expect(Math.min(...lamps.map((l) => l.rgb[1]))).toBeGreaterThan(500);
  });
});

describe('dead tunnel lamp', () => {
  const lamp = (kind: string, s: number): LightInstance => ({ kind, position: [0, 5, -s], color: [1, 0.39, 0.02], intensity: 2000, s });
  it('a dead one gives no light, whatever intensity it carries', () => {
    const lamps = buildLamps([lamp('tunnel_sodium', 0), lamp('tunnel_sodium_dead', 10), lamp('tunnel_sodium', 20)]);
    expect(lamps.map((l) => l.s)).toEqual([0, 20]);
    expect(lamps.every((l) => l.tunnel)).toBe(true);
  });
});

describe('mirror-image lamps', () => {
  it('fade in and out without a jump', () => {
    const lights: LightInstance[] = Array.from({ length: 60 }, (_, i) => ({ kind: 'street', position: [0, 8, -i * 11], color: [1, 0.4, 0], intensity: 4000, s: i * 11 }));
    const lamps = buildLamps(lights);
    const selector = createLampSelector(lamps, 8);
    const slots = { array: Array.from({ length: 8 }, () => ({ x: 0, y: 0, z: 0, w: 0, set(x: number, y: number) { this.x = x; this.y = y; } })) };
    let before = new Float64Array(lamps.length);
    let worst = 0;
    let most = 0;
    for (let s = 0; s < 600; s += 0.25) {
      const now = new Float64Array(lamps.length);
      const used = selector.select(s, 660, 14, 240, 1 / 72, slots as never, null);
      for (let i = 0; i < used; i++) now[slots.array[i]!.x]! += slots.array[i]!.y;
      if (s > 0) for (let i = 0; i < now.length; i++) worst = Math.max(worst, Math.abs(now[i]! - before[i]!));
      before = now;
      most = Math.max(most, now.reduce((a, b) => a + b, 0));
    }
    expect(most).toBeGreaterThan(6); // the slots are really used
    // 0.25 m a frame is 65 km/h.
    expect(worst).toBeLessThan(0.05);
  });
  it('are handed to the shader by number as well, so that none is counted twice', async () => {
    const lights: LightInstance[] = Array.from({ length: 5 }, (_, i) => ({ kind: 'street', position: [3, 8, -i * 30], color: [1, 0.4, 0], intensity: 2200, s: i * 30 }));
    const lighting = await createLighting({ track: null, geometry: { lights }, info }, { haze: false });
    const frame = neutralFrame();
    for (const s of [0, 40, 41, 100, 900]) {
      frame.vehicle.s = s;
      lighting.update(frame);
      const slots = reflected.slots.array;
      const numbers = [...reflected.first.value.toArray(), ...reflected.second.value.toArray()];
      expect(numbers).toEqual(slots.map((slot) => (slot.z > 0 ? slot.x : -1)));
      expect(numbers.filter((n) => n >= 0).length).toBe(lights.filter((l) => l.s - s > 14 && l.s - s < 240).length);
      // An empty slot names lamp 0 with no weight: the shader must tell it from the real one.
      expect(slots.every((slot) => slot.z === 1 || slot.y === 0)).toBe(true);
    }
    lighting.dispose();
  });
  it('are placed as the camera of the frame sees them, a blinking one as bright as it is now', async () => {
    const lights: LightInstance[] = Array.from({ length: 6 }, (_, i) => ({ kind: i === 2 ? 'signal_flash' : 'street', position: [3, 8 - i, -i * 30], color: [1, 0.4, 0.2], intensity: 2200, s: i * 30 }));
    const lighting = await createLighting({ track: null, geometry: { lights }, info }, { haze: false });
    const { data } = lighting.field;
    const frame = neutralFrame();
    frame.env.time = 0.53; // the signal is going out
    const camera = new PerspectiveCamera();
    camera.position.set(1.5, 1.2, -4);
    camera.rotation.set(-0.1, 0.4, 0.05);
    camera.updateMatrixWorld();
    camera.position.toArray(frame.camera.position);
    frame.camera.orientation = [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w];
    lighting.update(frame);
    let checked = 0;
    reflected.slots.array.forEach((slot, k) => {
      if (slot.z === 0) return;
      const lamp = lighting.field.lamps[slot.x]!;
      const seen = new Vector3(...lamp.position).applyMatrix4(camera.matrixWorldInverse);
      const place = reflected.place.array[k]!;
      expect(new Vector3(place.x, place.y, place.z).distanceTo(seen)).toBeLessThan(1e-4);
      expect(place.w).toBe(data[slot.x * 4 + 3]);
      const lit = blinkLevel(frame.env.time, lamp.blink);
      if (lamp.blink) expect(lit).toBeLessThan(0.9);
      expect(reflected.color.array[k]!.x / (data[(MAX_LAMPS + slot.x) * 4]! * lit)).toBeCloseTo(1, 6);
      expect(reflected.shape.array[k]!.toArray()).toEqual([...data.slice((MAX_LAMPS * 2 + slot.x) * 4, (MAX_LAMPS * 2 + slot.x) * 4 + 4)]);
      checked++;
    });
    expect(checked).toBe(5);
    expect(reflected.up.value.distanceTo(new Vector3(0, 1, 0).transformDirection(camera.matrixWorldInverse))).toBeLessThan(1e-6);
    // The headlights as well.
    const place = (v: Vector3): Vector3 => v.clone().applyMatrix4(camera.matrixWorldInverse);
    const turned = (v: Vector3): Vector3 => v.clone().transformDirection(camera.matrixWorldInverse);
    for (const [seen, there] of [
      [seenHeadlights.left, place(headlights.leftPosition.value)], [seenHeadlights.right, place(headlights.rightPosition.value)],
      [seenHeadlights.forward, turned(headlights.forward.value)], [seenHeadlights.sideways, turned(headlights.right.value)], [seenHeadlights.up, turned(headlights.up.value)],
    ] as const) expect(seen.value.distanceTo(there)).toBeLessThan(1e-6);
    lighting.dispose();
  });
});

describe('starter', () => {
  it('leaves the headlights alone', () => {
    const frame = neutralFrame();
    applyHeadlights(computeHeadlights(frame.pose, info, createHeadlightState(), { state: 'cranking', time: 0.3 }));
    expect(headlights.intensity.value).toBe(1);
  });
});

describe('lamps for the mirrors', () => {
  it('gives the nearest lamps in the body frame, behind as well as ahead', async () => {
    const lights: LightInstance[] = Array.from({ length: 20 }, (_, i) => ({ kind: 'street', position: [3, 8, -i * 30], color: [1, 0.4, 0], intensity: 2200, s: i * 30 }));
    const lighting = await createLighting({ track: null, geometry: { lights }, info }, { haze: false });
    const frame = neutralFrame();
    // Turned left by 90 degrees at 295 m: forward is world -X, so the road behind is on the car's left.
    frame.pose.position = [0, 0.5, -295];
    frame.pose.orientation = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    frame.vehicle.s = 295;
    lighting.update(frame);
    const seen = carLamps.position.array.filter((l) => l.w > 0);
    expect(seen.length).toBe(8);
    expect(seen.every((l) => Math.abs(l.z - 3) < 1e-3 && Math.abs(l.y - 7.5) < 1e-3)).toBe(true);
    expect(seen.filter((l) => l.x > 0).length).toBe(4);
    expect(Math.max(...seen.map((l) => Math.abs(l.x)))).toBeLessThan(126);
    const slots = [...carLamps.position.array];
    lighting.update(frame);
    expect(carLamps.position.array.every((l, i) => l === slots[i])).toBe(true); // same objects: no allocation
    lighting.dispose();
  });
});

describe('unlit materials', () => {
  it('get nothing from the lights in their shader', () => {
    const model = (material: object): object => (material as { setupLightingModel(): object }).setupLightingModel();
    expect(takesLight(model(new MeshStandardNodeMaterial()))).toBe(true);
    const unlit = model(new MeshBasicNodeMaterial());
    expect(takesLight(unlit)).toBe(false);
    const light = new RigLight() as RigLight & { _lightNode: new (light: RigLight) => { setup(builder: NodeBuilder): unknown } };
    // Reading anything but the lighting model would throw here.
    const context = { lightingModel: unlit, get reflectedLight() { return undefined; } };
    expect(new light._lightNode(light).setup({ context } as unknown as NodeBuilder)).toBeUndefined();
  });
});

describe('the sheet the beams are worked out on', () => {
  const [columns, rows] = [128, 72];
  const plain = [...new PlaneGeometry(2, 2, columns, rows).index!.array];
  /** Corners worked out by a card that keeps the last `memory` of them. */
  const kept = (index: number[], memory: number): number => {
    const last: number[] = [];
    let n = 0;
    for (const i of index) {
      if (last.includes(i)) continue;
      n++;
      last.push(i);
      if (last.length > memory) last.shift();
    }
    return n;
  };
  /** The same by a card that works in handfuls of at most 32 corners and 32 triangles, and keeps nothing between them. */
  const inHandfuls = (index: number[]): number => {
    let n = 0;
    let hand = new Set<number>();
    for (let t = 0, first = 0; t < index.length; t += 3) {
      const three = index.slice(t, t + 3);
      if (t - first >= 96 || new Set([...hand, ...three]).size > 32) {
        hand = new Set();
        first = t;
      }
      for (const i of three) if (!hand.has(i)) { hand.add(i); n++; }
    }
    return n;
  };
  const triangles = (index: number[]): string[] => Array.from({ length: index.length / 3 }, (_, i) => index.slice(i * 3, i * 3 + 3).join()).sort();
  it('has the same triangles, listed so that few corners are worked out twice', () => {
    const ordered = inBlocks(plain, columns, rows);
    expect(triangles(ordered)).toEqual(triangles(plain));
    const corners = (columns + 1) * (rows + 1);
    for (const memory of [32, 64, 128]) {
      expect(kept(plain, memory) / corners).toBeGreaterThan(1.9);
      expect(kept(ordered, memory) / corners).toBeLessThan(1.2);
    }
    expect(inHandfuls(plain) / corners).toBeGreaterThan(2);
    expect(inHandfuls(ordered) / corners).toBeLessThan(1.6);
  });
});
