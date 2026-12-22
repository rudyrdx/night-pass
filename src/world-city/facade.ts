/**
 * Material 1, `facade`: every tower and street building. Plain boxes come in
 * with uv in metres and three numbers per building; everything else is made
 * here: cladding, window grid, lit rooms you can see into, air conditioners,
 * pipes, balconies, shutters at street level, rain streaks.
 */
import { MeshStandardNodeMaterial, type Texture } from 'three/webgpu';
import {
  attribute, cameraPosition, dFdx, dFdy, float, floor, fract, fwidth, hash, mix, normalWorldGeometry, output, positionWorld, select, smoothstep,
  texture, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { COLOURS } from './palette';
import { BAND_COLUMNS, ROOM_COLUMNS, ROOM_ROWS } from './rooms';
import { between, line, planar, rgb, sat, toView, worldPoint, type CityShading, type F, type V2, type V3, type V4 } from './shading';
import type { CityTextures } from './textures';

export function createFacadeMaterial(tex: CityTextures, rooms: Texture, sh: CityShading): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'city facade';
  // The scene's fog knows nothing of a lit cloud; towers fade into the city's own air instead.
  m.fog = false;

  const p = uv() as V2;
  const n = normalWorldGeometry;
  // x: seed, y: share of windows lit, z: 1 for a tower, w: height
  const info = (varying(attribute('aSeed', 'vec4')) as unknown as { setInterpolation(kind: string): V4 }).setInterpolation('flat').toVar() as unknown as V4;
  const tower = info.z;
  const face = floor(n.x.mul(1.4).add(1.5)).mul(3).add(floor(n.z.mul(1.4).add(1.5)));
  const id = floor(info.x.mul(4091)).mul(9).add(face).toVar() as F;
  const own = floor(info.x.mul(4091)).toVar() as F;
  /** Random number of the building (the same on all its sides), and of one side. */
  const h = (k: number): F => hash(own.add(k * 5003)) as unknown as F;
  const wall = smoothstep(0.7, 0.4, n.y.abs()).toVar() as F;

  // ------------------------------------------------------------------ grid
  const office = select(h(1).lessThan(tower.mul(0.4).add(0.12)), float(1), float(0)).toVar() as F;
  const bay = mix(mix(float(1.9), float(3.4), h(2)), float(1.5), office).toVar() as F;
  const storey = mix(float(2.95), float(3.7), h(3)).toVar() as F;
  const street = float(4.3);
  const cell = vec2(p.x.div(bay).add(200), p.y.sub(street).div(storey).add(8)).toVar() as unknown as V2;
  const col = floor(cell.x) as F;
  const row = floor(cell.y) as F;
  const f = fract(cell).toVar() as unknown as V2;
  const px = fwidth(cell).toVar() as unknown as V2;
  const near = smoothstep(0.75, 0.2, px.x.max(px.y)).toVar() as F;
  const upper = smoothstep(-0.03, 0.03, p.y.sub(street)).mul(wall).toVar() as F;
  const key = col.toUint().add(row.toUint().mul(1021)).add(id.toUint().mul(7919));
  const r1 = (hash(key) as unknown as F).toVar();
  const r2 = (hash(key.add(77001)) as unknown as F).toVar();

  // Window opening within its cell. Offices have ribbons, flats have holes in a wall.
  const halfW = mix(mix(float(0.22), float(0.4), h(4)), float(0.47), office);
  const sill = mix(mix(float(0.3), float(0.2), h(5)), float(0.22), office);
  const lintel = mix(float(0.78), float(0.9), h(6));
  const soft = px.mul(0.6);
  const open = between(f.x, float(0.5).sub(halfW), float(0.5).add(halfW), soft.x as F).mul(between(f.y, sill, lintel, soft.y as F)).toVar() as F;
  const mullion = line(f.x.sub(0.5).abs().mul(bay) as F, 0.035, px.x.mul(bay) as F).mul(office.oneMinus());
  const hole = open.mul(mullion.oneMinus()).toVar() as F;

  // ------------------------------------------------------------------ lit rooms
  // One texel per window. Close up it is read at the texel's centre, so a room has one colour;
  // from far it is read as an ordinary, filtered texture.
  const band = mix(select(info.y.greaterThan(0.17), float(1), float(0)), select(info.y.greaterThan(0.15), float(3), float(2)), office);
  const shift = vec2(band.mul(BAND_COLUMNS).add(floor((hash(id.add(31013)) as unknown as F).mul(BAND_COLUMNS / 2))), floor((hash(id.add(62017)) as unknown as F).mul(ROOM_ROWS)));
  const size = vec2(ROOM_COLUMNS, ROOM_ROWS);
  const bayInBand = vec2(cell.x.sub(200).mod(BAND_COLUMNS / 2), cell.y);
  const centre = floor(bayInBand).add(0.5);
  const snapped = mix(bayInBand, centre, smoothstep(1.1, 0.6, px.x.max(px.y)));
  const room = texture(rooms, snapped.add(shift).div(size)).grad(dFdx(cell).div(size), dFdy(cell).div(size)).rgb.toVar() as unknown as V3;

  // Look into the room: where does the line of sight meet its walls?
  const across = vec3(n.z, 0, n.x.negate());
  const along = positionWorld.dot(across);
  const turned = dFdx(p.x).mul(dFdx(along)).add(dFdy(p.x).mul(dFdy(along))).sign();
  const sight = positionWorld.sub(cameraPosition);
  const d = vec3(sight.dot(across).mul(turned), sight.y, sight.dot(n).negate().max(1e-3)).toVar();
  const o = vec3(f.x.mul(bay), f.y.mul(storey), 0);
  const deep = mix(float(3.6), float(7), office);
  const tx = select(d.x.greaterThan(0), bay.sub(o.x), o.x.negate()).div(select(d.x.abs().lessThan(1e-4), float(1e-4), d.x));
  const ty = select(d.y.greaterThan(0), storey.sub(o.y), o.y.negate()).div(select(d.y.abs().lessThan(1e-4), float(1e-4), d.y));
  const tz = deep.div(d.z);
  const reach = tx.min(ty).min(tz).toVar();
  const hit = o.add(d.mul(reach)).toVar();
  const up01 = hit.y.div(storey).toVar();
  const ceiling = select(ty.lessThanEqual(reach.add(1e-4)).and(d.y.greaterThan(0)), float(1), float(0)).toVar();
  const toLamp = vec2(hit.x.sub(bay.mul(0.5)).div(mix(float(0.35), float(0.7), office)), hit.z.sub(deep.mul(0.4)).div(mix(float(0.35), float(1.6), office))).length();
  const lamp = ceiling.mul(smoothstep(1.1, 0.7, toLamp)).mul(6);
  const things = smoothstep(0.02, -0.02, up01.sub(hash(floor(hit.x.mul(1.7)).add(floor(hit.z.mul(0.9)).mul(13)).add(key.bitAnd(4095).toFloat())).mul(0.42)));
  const inside = mix(up01.mul(0.55).add(0.35), float(0.9), ceiling).mul(things.mul(0.7).oneMinus()).mul(hit.z.div(deep).mul(-0.35).add(1.1)).add(lamp);
  // Blinds and curtains: over half of them are at least partly drawn.
  const drop = smoothstep(0.42, 1, r1).mul(0.95);
  const blind = smoothstep(-0.01, 0.01, f.y.sub(mix(lintel, sill, drop)));
  const curtain = smoothstep(0.02, -0.02, f.x.sub(0.5).abs().negate().add(halfW).sub(r2.mul(0.16)));
  const cloth = blind.max(curtain.mul(office.oneMinus()));
  const slats = fract(f.y.mul(storey).div(0.06)).sub(0.5).abs().mul(0.5).add(0.45);
  // Cloth and blinds glow only where the lamp behind them is, and dimmer than the bare room.
  const spot = vec2(f.x.sub(r2.mul(0.5).add(0.25)), f.y.sub(0.72).mul(0.8)).length().mul(2.1).oneMinus().clamp(0.12, 1);
  const seen = mix(inside, slats.mul(spot).mul(0.85), cloth);
  const share = halfW.mul(2).mul(lintel.sub(sill));
  const windows = room.mul(mix(share, hole.mul(seen), near)).mul(upper).toVar() as unknown as V3;

  // ------------------------------------------------------------------ cladding
  const macro = sh.noise(p.div(vec2(31, 47)) as unknown as V2).toVar();
  const mid = sh.noise(p.div(vec2(5.3, 7.1)) as unknown as V2).toVar();
  const streaks = texture(tex.grime, vec2(p.x.div(4).add(h(7)), p.y.div(9)) as unknown as V2).toVar();
  const long = sh.noise(planar(p.x.mul(0.37) as F, p.y.mul(0.011).add(h(8)) as F)).g;
  const run = sat(streaks.r.mul(0.7).add(smoothstep(0.45, 0.8, long).mul(0.6)) as F).toVar();
  const pick = h(9);
  let c = select(pick.lessThan(0.3), rgb(0.17, 0.162, 0.15), select(pick.lessThan(0.55), rgb(0.085, 0.09, 0.098), select(pick.lessThan(0.8), rgb(0.12, 0.096, 0.08), rgb(0.2, 0.2, 0.19)))) as unknown as V3;
  c = mix(c, rgb(0.03, 0.034, 0.04), office.mul(0.7)) as unknown as V3;
  c = c.mul(macro.r.mul(0.7).add(0.6)).mul(mid.b.mul(0.35).add(0.8)) as unknown as V3;
  // Panel joints, one per storey and per bay; under each sill the water has run for thirty years.
  const seam = line(f.y.min(f.y.oneMinus()).mul(storey) as F, 0.03, px.y.mul(storey) as F).max(line(f.x.min(f.x.oneMinus()).mul(bay) as F, 0.025, px.x.mul(bay) as F).mul(0.7));
  c = c.mul(seam.mul(0.6).oneMinus()) as unknown as V3;
  const belowSill = smoothstep(0, 1, sill.sub(f.y).div(sill)).mul(smoothstep(halfW.add(0.06), halfW.sub(0.04), f.x.sub(0.5).abs()));
  c = mix(c, c.mul(rgb(0.36, 0.33, 0.29)), sat(run.mul(0.85).add(belowSill.mul(r2).mul(0.5).mul(near)) as F)) as unknown as V3;

  const flats = office.oneMinus().mul(upper).toVar();
  // Air conditioners: a pale box with a round grille beside or under the window.
  const acAt = vec2(f.x.sub(select(r2.lessThan(0.5), float(0.26), float(0.7))).mul(bay), f.y.sub(0.13).mul(storey)).toVar();
  const acOn = select(r1.lessThan(0.34), float(1), float(0)).mul(flats).mul(near);
  const ac = smoothstep(0.43, 0.41, acAt.x.abs()).mul(smoothstep(0.29, 0.27, acAt.y.abs())).mul(acOn).toVar() as F;
  const fan = smoothstep(0.22, 0.2, acAt.sub(vec2(-0.1, 0)).length());
  c = mix(c, mix(rgb(0.3, 0.29, 0.27), rgb(0.03, 0.03, 0.03), fan.mul(0.85)).mul(streaks.g.mul(0.5).oneMinus()), ac) as unknown as V3;
  // Down-pipes on some of the bay lines, the full height of the building.
  const pipeOn = select(hash(col.toUint().add(id.toUint().mul(331)).add(5)).lessThan(0.16), float(1), float(0)).mul(flats);
  const pipeAt = f.x.sub(0.045).mul(bay).div(0.09).toVar();
  const pipe = smoothstep(1.05, 0.95, pipeAt.abs()).mul(pipeOn).mul(near).toVar();
  c = mix(c, rgb(0.1, 0.095, 0.09), pipe) as unknown as V3;
  // Balconies: a pale slab edge and bars, on some of the smaller blocks.
  const balcony = select(h(10).lessThan(0.4), float(1), float(0)).mul(tower.oneMinus()).mul(flats).toVar();
  const slab = between(f.y, 0.0, 0.055, soft.y as F).mul(balcony);
  const bars = between(f.y, 0.05, 0.34, soft.y as F).mul(balcony).toVar();
  const bar = smoothstep(0.35, 0.2, fract(p.x.div(0.13)).sub(0.5).abs());
  const barTone = mix(float(0.4), bar, smoothstep(0.06, 0.02, fwidth(p.x)));
  c = mix(c, rgb(0.24, 0.23, 0.215).mul(run.mul(0.6).oneMinus()), slab) as unknown as V3;
  c = mix(c, rgb(0.05, 0.05, 0.052), bars.mul(barTone)) as unknown as V3;

  // Glass, and the shadow of the reveal at its top edge.
  const reveal = smoothstep(0.1, 0, lintel.sub(f.y)).mul(0.7);
  const glass = hole.mul(upper).mul(ac.oneMinus()).toVar() as F;
  c = mix(c, rgb(0.012, 0.014, 0.017).mul(reveal.oneMinus()), glass) as unknown as V3;

  // ------------------------------------------------------------------ street level
  const py = fwidth(p.y).toVar() as F;
  const ground = smoothstep(0.03, -0.03, p.y.sub(street)).mul(wall).toVar() as F;
  const shopW = mix(float(3.4), float(5.2), h(11));
  const shop = p.x.div(shopW).add(100).toVar();
  const sf = fract(shop).toVar() as F;
  const pick2 = hash(floor(shop).toUint().add(id.toUint().mul(613))) as unknown as F;
  const opening = between(sf, 0.07, 0.93, fwidth(shop) as unknown as F).mul(between(p.y, 0.15, 3.05, fwidth(p.y) as unknown as F)).toVar() as F;
  const isShutter = select(pick2.lessThan(0.68), float(1), float(0)).toVar();
  const slatAt = p.y.div(0.085);
  const slatNear = smoothstep(0.045, 0.012, fwidth(p.y)).toVar();
  const shutterTone = mix(rgb(0.13, 0.132, 0.135), rgb(0.1, 0.055, 0.03), smoothstep(0.55, 0.75, mid.r.mul(0.6).add(streaks.g.mul(0.4))));
  // Every shutter was painted by somebody else, long ago.
  const paint = hash(floor(shop).toUint().add(id.toUint().mul(613)).add(9001)) as unknown as F;
  const painted = select(paint.lessThan(0.3), rgb(0.035, 0.07, 0.06), select(paint.lessThan(0.5), rgb(0.03, 0.045, 0.085), select(paint.lessThan(0.68), rgb(0.1, 0.028, 0.022), rgb(0.075, 0.076, 0.08))));
  const slat = fract(slatAt).mul(0.75).mul(slatNear).oneMinus();
  const dark = mix(rgb(0.01, 0.011, 0.013), mix(painted, shutterTone.mul(0.6), smoothstep(0.45, 0.75, mid.b)).mul(slat), isShutter);
  const tiles = rgb(0.13, 0.125, 0.115).mul(mid.b.mul(0.5).add(0.6)).mul(smoothstep(1.4, 0, p.y).mul(0.55).oneMinus());
  // Above the openings runs a band of dead fascias and blinds boxes; posters peel between the shops.
  const fascia = between(p.y, 3.2, 4.05, py).mul(between(sf, 0.03, 0.97, fwidth(shop) as unknown as F));
  const poster = between(fract(p.x.div(0.62)) as F, 0.06, 0.94, fwidth(p.x).div(0.62) as unknown as F).mul(between(p.y, 1.0, 1.9, py)).mul(opening.oneMinus());
  const sheet = hash(floor(p.x.div(0.62)).toUint().add(id.toUint().mul(97))) as unknown as F;
  const front = mix(mix(tiles, rgb(0.3, 0.27, 0.23).mul(sheet.mul(0.8).add(0.2)).mul(streaks.g.mul(0.5).oneMinus()), poster.mul(select(sheet.greaterThan(0.35), float(1), float(0)))), painted.mul(0.45), fascia);
  c = mix(c, mix(front, dark, opening), ground) as unknown as V3;
  // One dark shop in a few has a lamp left on at the back: a dull pool behind dirty glass, cut by what stands in front.
  const pool = float(3.05).sub(p.y).mul(-1.25).exp().mul(smoothstep(0, 0.35, sf.min(sf.oneMinus()))).mul(between(fract(p.x.div(1.15)) as F, 0.04, 0.96, fwidth(p.x) as unknown as F));
  const stuff = smoothstep(0.02, -0.02, p.y.sub(hash(floor(p.x.mul(2.3)).add(500)).mul(1.5).add(0.2)));
  const back = select(pick2.greaterThan(0.78), float(1), float(0)).mul(opening).mul(ground).mul(pool).mul(stuff.mul(0.85).oneMinus()).mul(mid.r.mul(0.6).add(0.5));

  const shopLight = select(pick2.lessThan(0.9), rgb(...COLOURS.warm), select(pick2.lessThan(0.98), rgb(...COLOURS.cold), rgb(...COLOURS.magenta).mul(0.35).add(0.2)));

  // ------------------------------------------------------------------ lights on the towers themselves
  // About half of them carry something: a lit crown, thin vertical lines, or rings every few floors.
  const kind = h(12);
  const which = h(13);
  const hue = select(which.lessThan(0.3), rgb(...COLOURS.cyan), select(which.lessThan(0.5), rgb(...COLOURS.cold), select(which.lessThan(0.68), rgb(...COLOURS.magenta), select(which.lessThan(0.86), rgb(...COLOURS.blue), rgb(...COLOURS.orange)))));
  const fromTop = info.w.sub(p.y).toVar();
  const crown = select(kind.lessThan(0.26), float(1), float(0)).mul(line(fromTop.sub(1.6).abs() as F, 0.55, py).mul(90).add(smoothstep(16, 0, fromTop).pow(2).mul(2.6)));
  const fins = select(kind.greaterThan(0.26).and(kind.lessThan(0.4)), float(1), float(0)).mul(line(fract(col.add(f.x).div(5)).sub(0.5).abs().mul(5).mul(bay) as F, 0.16, px.x.mul(bay) as F)).mul(65).mul(smoothstep(10, 26, p.y));
  const rings = select(kind.greaterThan(0.4).and(kind.lessThan(0.52)), float(1), float(0)).mul(line(fract(row.add(f.y).div(9)).sub(0.5).abs().mul(9).mul(storey) as F, 0.2, py)).mul(60).mul(smoothstep(16, 20, p.y));
  const dressing = hue.mul(0.8).add(0.2).mul(crown.add(fins).add(rings)).mul(tower).mul(wall);

  // ------------------------------------------------------------------ surface
  const soak = sat(run.mul(0.7).add(smoothstep(0.3, 0.8, macro.b)).mul(sh.wetness) as F).toVar();
  const albedo = c.mul(soak.mul(0.45).oneMinus()).mul(wall.mul(0.7).add(0.3)).toVar();
  m.colorNode = albedo;
  const smooth = glass.max(opening.mul(ground).mul(isShutter.oneMinus()));
  m.roughnessNode = mix(mix(float(0.84), float(0.44), soak), float(0.09), smooth).clamp(0.07, 1);
  m.metalnessNode = float(0);
  // No two panes hang in the same plane, and none is flat: a lamp breaks up in them.
  const tilt = vec2(r1.sub(0.5), r2.sub(0.5)).mul(0.07).add(vec2(mid.r.sub(0.5), mid.b.sub(0.5)).mul(0.1)).mul(glass).toVar();
  const bulge = pipeAt.mul(pipe).mul(0.8).add(acAt.x.mul(ac).mul(0.4));
  const lip = fract(slatAt).sub(0.5).mul(1.2).mul(slatNear).mul(opening).mul(ground).mul(isShutter);
  m.normalNode = toView(vec3(bulge.add(tilt.x.add(mid.g.sub(0.5).mul(0.1).mul(smooth.oneMinus()))), lip.negate().add(tilt.y), 1) as unknown as V3);

  const fromSigns = albedo.mul(sh.signLux(worldPoint)).mul(0.26 / Math.PI);
  // Dark panes and wet cladding return a little of the street's colour.
  const sheen = sh.signLux(worldPoint).mul(smooth.mul(0.0035).mul(mid.r.add(0.3)).add(soak.mul(0.0015)));
  m.emissiveNode = windows.mul(ac.oneMinus()).mul(bars.mul(barTone).mul(0.8).oneMinus()).add(fromSigns).add(sheen).add(shopLight.mul(back).mul(5.5)).add(dressing);
  m.outputNode = vec4(sh.throughAir(output.rgb as unknown as V3), 1);
  return m;
}
