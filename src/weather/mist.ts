/**
 * Distance and height haze: what the mist takes away.
 *
 * The lighting module draws the light that mist scatters (beams, lamp glow).
 * This is the other half: every surface loses exp(-density * distance) of its
 * light, more in low ground and in drifting banks, and gains the very faint
 * glow of the night sky. It is a scene fog node, so it costs no draw call and
 * is applied before the temporal upscale like any other surface shading.
 *
 *   renderer.scene.fogNode = weather.fogNode   // before warmUp()
 */
import { Vector2, Vector3, type Node } from 'three/webgpu';
import { Fn, If, cameraPosition, float, output, positionWorld, renderGroup, select, uniform, vec3, vec4 } from 'three/tsl';
import type { FrameContext, Track, TrackFrame } from '../core/types';
import { hazeDensity } from '../lighting/haze';

/** Height over which the mist thins to 1/e, metres. */
const LAYER = 9;
/** Haze in a tunnel, per metre, and the light its lamps give it at full depth: sodium at 0.35 cd/m2. */
const TUNNEL_DENSITY = 0.006;
const SODIUM_HAZE = [2.027 * 0.35, 0.791 * 0.35, 0.043 * 0.35] as const;

export interface Mist {
  readonly fogNode: Node<'vec4'>;
  update(frame: FrameContext): void;
}

export function createMist(track: Track): Mist {
  const density = uniform(0.003).setGroup(renderGroup);
  const bank = uniform(0).setGroup(renderGroup);
  const ground = uniform(0).setGroup(renderGroup);
  /** exp(-h / LAYER) at the camera: one end of every ray. */
  const atCamera = uniform(1).setGroup(renderGroup);
  /**
   * The lit haze of a tunnel ends at its mouths. x, y = metres of bore left ahead of and behind the
   * camera (0 in the open), and the direction of the road there.
   */
  const bore = uniform(new Vector2()).setGroup(renderGroup);
  const road = uniform(new Vector3(0, 0, -1)).setGroup(renderGroup);
  const drift = uniform(new Vector3()).setGroup(renderGroup);
  /** Cloud lit by a distant town, cd/m2. Below the camera's noise floor in clear air. */
  const airlight = uniform(new Vector3(1.571, 0.878, 0.523).multiplyScalar(0.012)).setGroup(renderGroup);

  const fogNode = Fn(() => {
    const ray = positionWorld.sub(cameraPosition).toVar();
    const metres = ray.length().toVar();
    // Mean of exp(-h / LAYER) along the ray, from its two ends: exact enough for a gentle layer.
    const h1 = positionWorld.y.sub(ground).max(-20).div(-LAYER).exp();
    const layer = atCamera.add(h1).mul(0.5).min(3).toVar();
    // Banks 40 to 120 m long, drifting slowly across the road.
    const p = cameraPosition.add(ray.mul(0.6)).add(drift).toVar();
    const a = p.x.mul(0.043).add(p.z.mul(0.021).sin().mul(1.7)).sin();
    const b = p.z.mul(0.057).add(p.x.mul(0.017).sin().mul(2.1)).sin();
    const patch = a.mul(b).add(a.add(b).mul(0.35)).smoothstep(0.1, 1.0);
    // First the part of the view that lies inside the tunnel, then the open air beyond its mouth.
    const inTunnel = bore.x.add(bore.y).greaterThan(0);
    const inside = float(0).toVar();
    If(inTunnel, () => {
      const along = ray.dot(road).div(metres.max(0.01)).toVar();
      inside.assign(select(along.greaterThan(0), bore.x, bore.y).div(along.abs().max(0.05)).min(metres));
    });
    const depth = metres.sub(inside).mul(density).mul(layer.mul(0.55).add(0.45)).mul(float(1).add(patch.mul(bank)));
    const open = depth.negate().exp().toVar();
    const light = output.rgb.mul(open).add(vec3(airlight).mul(open.oneMinus())).toVar();
    If(inTunnel, () => {
      const held = inside.mul(-TUNNEL_DENSITY).exp().toVar();
      light.assign(light.mul(held).add(vec3(...SODIUM_HAZE).mul(held.oneMinus())));
    });
    return vec4(light, output.a);
  })() as unknown as Node<'vec4'>;

  const f: TrackFrame = {
    s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4, leftLimit: -5, rightLimit: 5,
    leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
  };

  let outside = 0.003;
  const tunnels = track.zones.filter((z) => z.kind === 'tunnel');

  return {
    fogNode,
    update(frame): void {
      const { env, vehicle, dt } = frame;
      if (env.enclosed < 0.02) outside = hazeDensity(env.mist, env.rain);
      density.value = outside;
      bank.value = 2.2 * env.mist;
      // `enclosed` blends the bore in and out as the car passes a mouth.
      bore.value.set(0, 0);
      if (env.enclosed > 0) {
        for (let i = 0; i < tunnels.length; i++) {
          const z = tunnels[i]!;
          if (vehicle.s < z.startS - 25 || vehicle.s > z.endS + 25) continue;
          bore.value.set(Math.max(0, z.endS - vehicle.s), Math.max(0, vehicle.s - z.startS)).multiplyScalar(env.enclosed);
        }
      }
      const t = env.time % 4000;
      drift.value.set(t * 0.9, 0, t * 0.5);
      track.frameAt(vehicle.s, f);
      road.value.fromArray(f.tangent);
      ground.value += (f.position[1] - ground.value) * (Math.abs(f.position[1] - ground.value) > 30 ? 1 : Math.min(1, dt * 0.8));
      atCamera.value = Math.exp(-Math.max(frame.camera.position[1] - ground.value, -20) / LAYER);
    },
  };
}
