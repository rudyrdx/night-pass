/**
 * Reflective road studs ("cat's eyes"): a low cast housing with a glass-bead
 * face on each side. One instanced draw.
 *
 * They are dark until headlight light reaches them, then far brighter than
 * anything else on the road. Beyond the point where a stud would be smaller
 * than a pixel it is drawn larger and proportionally dimmer, so the amount of
 * light it puts on the sensor stays right and it does not flicker.
 */
import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardNodeMaterial, Quaternion, Vector3 } from 'three/webgpu';
import {
  Fn,
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  float,
  mix,
  modelWorldMatrix,
  positionLocal,
  renderGroup,
  screenSize,
  smoothstep,
  uniform,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import type { PropInstance } from '../core/types';
import { headlightIlluminance, headlights } from '../lighting/shared';
import type { N } from './wetMaterial';

export const isStud = (kind: string): boolean => /stud|cat.?eye|road.?reflector/i.test(kind);

/** Coefficient of luminous intensity, cd/lx, and the area of glass one side shows, m² (visual-spec.md section 8). */
export const STUD_CI = uniform(0.15).setGroup(renderGroup);
const GLASS_AREA = 0.11 * 0.93 * 0.0165;
/** 300 times the clip level of the open-road exposure: enough to bloom, not enough to sparkle. */
const STUD_CAP = 1440;
const WHITE: Rgb = [0.98, 1.0, 1.04];
const RED: Rgb = [4.0, 0.2, 0.02];
const AMBER: Rgb = [2.5, 0.65, 0.0];
const GREEN: Rgb = [0.2, 1.3, 0.25];
type Rgb = [number, number, number];

/** What each kind looks like, by words in its name; the side decides when the name says nothing. */
export function studColour(p: Pick<PropInstance, 'kind' | 'd'>): Rgb {
  const k = p.kind.toLowerCase();
  if (k.includes('red')) return RED;
  if (k.includes('amber') || k.includes('yellow') || k.includes('orange')) return AMBER;
  if (k.includes('green')) return GREEN;
  if (k.includes('white') || k.includes('centre') || k.includes('center')) return WHITE;
  return Math.abs(p.d) < 0.6 ? WHITE : AMBER;
}

/** Housing 11 cm wide, 9 cm long, 1.7 cm high, sloping faces. `glass` is 1 on the two reflector faces. */
function studGeometry(): BufferGeometry {
  const W = 0.055, L = 0.045, H = 0.017, T = 0.018;
  const p: number[] = [];
  const n: number[] = [];
  const g: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], glass: number): void => {
    const u = new Vector3(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!);
    const v = new Vector3(d[0]! - a[0]!, d[1]! - a[1]!, d[2]! - a[2]!);
    u.cross(v).normalize();
    for (const q of [a, b, c, a, c, d]) {
      p.push(q[0]!, q[1]!, q[2]!);
      n.push(u.x, u.y, u.z);
      g.push(glass);
    }
  };
  // Towards +z (the driver arrives from there), towards -z, sides, top.
  quad([-W, 0, L], [W, 0, L], [W * 0.86, H, T], [-W * 0.86, H, T], 1);
  quad([W, 0, -L], [-W, 0, -L], [-W * 0.86, H, -T], [W * 0.86, H, -T], 1);
  quad([W, 0, L], [W, 0, -L], [W * 0.86, H, -T], [W * 0.86, H, T], 0);
  quad([-W, 0, -L], [-W, 0, L], [-W * 0.86, H, T], [-W * 0.86, H, -T], 0);
  quad([-W * 0.86, H, T], [W * 0.86, H, T], [W * 0.86, H, -T], [-W * 0.86, H, -T], 0);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(p), 3));
  geo.setAttribute('normal', new BufferAttribute(new Float32Array(n), 3));
  geo.setAttribute('glass', new BufferAttribute(new Float32Array(g), 1));
  return geo;
}

export interface Studs {
  mesh: InstancedMesh;
  material: MeshStandardNodeMaterial;
  count: number;
  triangles: number;
}

export function createStuds(props: readonly PropInstance[]): Studs | null {
  const list = props.filter((p) => isStud(p.kind));
  if (list.length === 0) return null;
  const geometry = studGeometry();
  const tint = new Float32Array(list.length * 4);
  const material = new MeshStandardNodeMaterial();
  material.name = 'road studs';
  const mesh = new InstancedMesh(geometry, material, list.length);
  mesh.name = 'road studs';
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  list.forEach((p, i) => {
    q.setFromAxisAngle(up, p.yaw);
    const k = p.scale || 1;
    m.compose(new Vector3(...p.position), q, new Vector3(k, k, k));
    mesh.setMatrixAt(i, m);
    // A few are dirty, a few are dead: rows of perfect dots look printed.
    const h = Math.abs(Math.sin(i * 12.9898 + p.s * 0.37) * 43758.5453) % 1;
    const life = h < 0.05 ? 0.02 : 0.35 + 0.65 * Math.sqrt((h - 0.05) / 0.95);
    tint.set([...studColour(p), life], i * 4);
  });
  geometry.setAttribute('studTint', new InstancedBufferAttribute(tint, 4));
  geometry.setAttribute(
    'studCentre',
    new InstancedBufferAttribute(new Float32Array(list.flatMap((p) => [p.position[0], p.position[1], p.position[2]])), 3),
  );

  const centre = (modelWorldMatrix as N).mul(vec4(attribute('studCentre', 'vec3') as N, 1)).xyz;
  const glass = attribute('glass', 'float') as N;
  const studTint = attribute('studTint', 'vec4') as N;
  // Size of one pixel at the stud, metres.
  const distance = centre.sub(cameraPosition).length();
  const pixel = distance.mul(2).div((cameraProjectionMatrix as N).element(1).y.mul(screenSize.y));
  const grow = pixel.mul(1.5).div(0.05).max(1);

  material.positionNode = Fn(() => {
    const p = (positionLocal as N).toVar();
    const c = attribute('studCentre', 'vec3') as N;
    // Taller faster than wider: the glass is a slit 1.5 cm high.
    const tall = pixel.mul(1.3).div(0.016).max(1);
    const rel = p.sub(c);
    return c.add(vec3(rel.x.mul(grow), rel.y.mul(tall), rel.z.mul(grow)));
  })();

  const shine = varying(
    Fn(() => {
      const tall = pixel.mul(1.3).div(0.016).max(1);
      const area = grow.mul(tall).reciprocal();
      const lamp = headlights.leftPosition.add(headlights.rightPosition).mul(0.5) as N;
      const toLamp = lamp.sub(centre).normalize().toVar();
      const toEye = (cameraPosition as N).sub(centre).normalize().toVar();
      // Beads return light in a narrow cone, so studs gain efficiency with distance.
      const spread = float(1).sub(toLamp.dot(toEye).clamp()).mul(2).sqrt();
      const cone = float(1.17).div(spread.div(0.45 * (Math.PI / 180)).pow(2.2).add(1));
      const e = headlightIlluminance(centre) as N;
      const strength = cone.mul(area).mul(studTint.w).mul(STUD_CI).mul(0.7 / GLASS_AREA); // 0.7: wet glass
      return e.mul(strength).min(STUD_CAP).mul(studTint.xyz);
    })() as N,
  ) as N;
  material.colorNode = mix(vec3(0.05, 0.05, 0.048) as N, vec3(0.09), varying(glass) as N) as N;
  material.roughnessNode = float(0.32);
  material.metalnessNode = float(0);
  material.emissiveNode = shine.mul(smoothstep(0.5, 0.6, varying(glass)));

  mesh.frustumCulled = false; // spread over the whole course
  mesh.instanceMatrix.needsUpdate = true;
  return { mesh, material, count: list.length, triangles: (geometry.getAttribute('position').count / 3) * list.length };
}
