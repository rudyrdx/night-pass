/**
 * Drops on the camera's own lens, for the bumper mount, where there is no
 * windscreen. They sit on the front element, millimetres from the glass, so they
 * are far out of focus: a few large soft patches that bend and blur the picture
 * behind them and glow when a lamp passes. No wiper ever clears them; the wind
 * drags them outwards and off the lens.
 *
 * Positions are in image heights from the image centre, x right, y up.
 */
import { Vector4, type Node, type UniformArrayNode } from 'three/webgpu';
import { If, float, renderGroup, uniformArray, vec2 } from 'three/tsl';

const DROPS = 9;

export interface LensInput {
  dt: number;
  /** 0..1, rain hitting the car right now. */
  rain: number;
  /** Air speed, forward and to the right, m/s. */
  speed: number;
  sideways: number;
}

export class LensWater {
  /** xy = position, z = radius, w = amount 0..1. */
  private readonly place: UniformArrayNode<'vec4'>;
  /** xy = tail (points where the drop came from), image heights; z = square of the distance beyond which it covers nothing. */
  private readonly tail: UniformArrayNode<'vec4'>;
  private readonly drops = Array.from({ length: DROPS }, () => ({ x: 0, y: 0, r: 0, life: 0, amount: 0, seed: 0 }));

  /** Whether any water is on the lens. Without it nothing reads the blurred view behind the drops. */
  wet = false;

  constructor() {
    const slots = () => Array.from({ length: DROPS }, () => new Vector4());
    this.place = uniformArray(slots(), 'vec4').setGroup(renderGroup) as unknown as UniformArrayNode<'vec4'>;
    this.tail = uniformArray(slots(), 'vec4').setGroup(renderGroup) as unknown as UniformArrayNode<'vec4'>;
  }

  update(input: LensInput): void {
    const { dt, rain } = input;
    const v = Math.max(0, input.speed);
    const wind = Math.min(1, v / 40);
    this.wet = false;
    for (let i = 0; i < DROPS; i++) {
      const d = this.drops[i]!;
      if (d.life <= 0) {
        d.amount = 0;
        // A new one lands now and then, sooner in heavy rain and at speed.
        if (Math.random() < dt * rain * (0.7 + 2 * wind)) {
          const a = Math.random() * Math.PI * 2;
          const at = 0.12 + 0.75 * Math.sqrt(Math.random());
          d.x = Math.cos(a) * at * 1.3;
          d.y = Math.sin(a) * at * 0.8;
          d.r = 0.05 + 0.09 * Math.random() * Math.random();
          d.seed = Math.random();
          d.life = 1;
        }
      }
      const slot = this.place.array![i] as Vector4;
      const tail = this.tail.array![i] as Vector4;
      if (d.life <= 0) {
        slot.set(0, 0, 0.01, 0);
        tail.set(0, 0, 0, 0);
        continue;
      }
      // Air meets the lens at its middle and flows off over the edge; standing still, drops sag.
      const out = Math.hypot(d.x, d.y) + 0.05;
      const push = 0.9 * wind * wind * (0.35 + out);
      const vx = (d.x / out) * push - (input.sideways / 40) * 0.8 * wind;
      const vy = (d.y / out) * push - 0.012 * (1 - wind);
      // Contact line sticks, then lets go.
      const stick = 0.35 + 0.65 * Math.max(0, Math.sin(d.seed * 40 + (d.x + d.y) * 31));
      d.x += vx * stick * dt;
      d.y += vy * stick * dt;
      d.life -= dt * (0.05 + 0.25 * wind + (rain < 0.02 ? 0.12 : 0));
      if (Math.abs(d.x) > 1.15 || Math.abs(d.y) > 0.75) d.life = 0;
      d.amount += (Math.min(1, d.life * 4) - d.amount) * Math.min(1, dt * 18);
      const amount = Math.max(0, d.amount);
      slot.set(d.x, d.y, d.r, amount);
      const reach = Math.min(0.28, 0.16 * push * stick);
      const n = Math.hypot(vx, vy) + 1e-5;
      // The edge of a drop has faded out at 1.15 times its radius; a little room for rounding.
      tail.set((-vx / n) * reach, (-vy / n) * reach, amount > 0 ? (1.151 * d.r + reach) ** 2 : 0, 0);
      if (amount > 0) this.wet = true;
    }
  }

  clear(): void {
    for (const d of this.drops) d.life = 0;
    this.wet = false;
  }

  /**
   * TSL, call inside an Fn. `at` is the image position in heights from the
   * centre. Returns how much water covers the pixel and which way it bends light.
   */
  sample(at: Node<'vec2'>): { cover: Node<'float'>; slope: Node<'vec2'> } {
    const cover = float(0).toVar();
    const slope = vec2(0).toVar();
    for (let i = 0; i < DROPS; i++) {
      const p = this.place.element(i) as unknown as Node<'vec4'>;
      const tail = this.tail.element(i) as unknown as Node<'vec4'>;
      const t = tail.xy;
      const q = at.sub(p.xy).toVar();
      // A drop covers a small part of the picture: elsewhere it needs no more than this one look.
      If(q.dot(q).lessThan(tail.z), () => {
        // Distance to the segment from the drop back along its tail, which narrows and thins.
        const along = q.dot(t).div(t.dot(t).max(1e-6)).clamp().toVar();
        const d = q.sub(t.mul(along)).toVar();
        const radius = p.z.mul(along.mul(-0.6).add(1));
        const rho = d.length().div(radius).toVar();
        const m = rho.smoothstep(1.15, 0.35).mul(p.w).mul(along.mul(-0.75).add(1)).toVar();
        cover.assign(cover.max(m));
        slope.addAssign(d.div(radius).mul(m));
      });
    }
    return { cover: cover as unknown as Node<'float'>, slope: slope as unknown as Node<'vec2'> };
  }
}
