/**
 * Shadows of the headlights: posts, rails, kerbs, walls and signs throw long
 * shadows that swing away from the car as it passes.
 *
 * One shadow map for both lamps, drawn from the point between them. It covers
 * the beam and no more: 45 degrees to each side, 23 degrees down to 12 up, so
 * the picture is three times as wide as high. The road and the terrain receive
 * shadows but are not drawn into the map: seen from 65 cm above the ground they
 * would only shadow themselves.
 *
 * Street lamps and signs cast no shadows.
 */
import { LightShadow, PerspectiveCamera, SpotLight, Vector3, type Material, type Mesh, type Node, type Object3D } from 'three/webgpu';
import { context, normalWorldGeometry, positionWorld, shadow } from 'three/tsl';
import type { QualityLevel } from '../core/project';
import { headlights } from './shared';

/** Width and height of the map in texels, and the blur in texels. `low` has no shadow map at all. */
export const SHADOW_MAPS: Record<QualityLevel, { width: number; height: number; blur: number } | null> = {
  low: null,
  medium: { width: 1024, height: 320, blur: 1.6 },
  high: { width: 2048, height: 640, blur: 2.6 },
};

/** Metres. Beyond it the dipped beam is too weak for a shadow to show. */
const REACH = 85;
const ASPECT = 3.2;
/** Tangent of half the horizontal angle: 45 degrees. */
const HALF_WIDTH = 1;
/** The camera looks this much further down than the beam (tangent). */
const TILT = 0.087;

class BeamShadow extends LightShadow {
  private readonly target = new Vector3();

  constructor() {
    super(new PerspectiveCamera((2 * Math.atan(HALF_WIDTH / ASPECT) * 180) / Math.PI, ASPECT, 0.3, REACH));
  }

  /** Called by three right before the map is drawn. The lamps are uniforms, not scene objects, so read them there. */
  override updateMatrices(): void {
    const { camera, target, matrix } = this;
    const { leftPosition, rightPosition, forward, up } = headlights;
    camera.position.addVectors(leftPosition.value, rightPosition.value).multiplyScalar(0.5);
    camera.up.copy(up.value);
    camera.lookAt(target.copy(camera.position).add(forward.value).addScaledVector(up.value, -TILT));
    camera.updateMatrixWorld();
    // Clip space to texture space; depth stays as it is (0..1 in WebGPU).
    matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 1, 0, 0, 0, 0, 1);
    matrix.multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
  }
}

export interface HeadlightShadow {
  /** 1 where the headlights reach, 0 in shadow. Only for use in the fragment stage, outside any non-uniform branch. */
  readonly shade: Node<'float'>;
  /** Looks for objects that should cast shadows, when the scene has gained or lost any. */
  update(root: Object3D): void;
  /** Objects drawn into the map at most (those outside the beam are skipped). */
  casters(): number;
  dispose(): void;
}

export function createHeadlightShadow(quality: QualityLevel): HeadlightShadow | null {
  const map = SHADOW_MAPS[quality];
  if (!map) return null;
  // Never added to the scene: it only gives three's shadow code something to hold on to.
  const light = new SpotLight();
  light.name = 'headlights';
  light.castShadow = true;
  const beam = new BeamShadow();
  beam.mapSize.set(map.width, map.height);
  beam.radius = map.blur;
  (light as { shadow: LightShadow }).shadow = beam;

  // Ask about a point a little off the surface, or surfaces shadow themselves in speckles. One texel of the map and
  // its blur cover more the further away they fall, so the step grows with distance: 4 cm at 5 m, 15 cm at 40 m.
  const texel = (2 * HALF_WIDTH) / map.width;
  const middle = headlights.leftPosition.add(headlights.rightPosition).mul(0.5);
  const step = positionWorld.sub(middle).length().mul(texel * (1 + map.blur)).add(0.02);
  const asked = positionWorld.add(normalWorldGeometry.mul(step));

  let known = -1;
  let count = 0;
  return {
    shade: context(shadow(light, beam) as unknown as Node, { shadowPositionWorld: asked }) as unknown as Node<'float'>,
    update(root): void {
      let scene = root;
      while (scene.parent) scene = scene.parent;
      if (scene === root || scene.children.length === known) return;
      known = scene.children.length;
      count = 0;
      for (const module of scene.children) {
        module.traverse((object) => {
          const mesh = object as Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = casts(mesh, module.name);
          if (mesh.castShadow) count++;
        });
      }
    },
    casters: () => count,
    dispose(): void {
      beam.dispose();
      light.dispose();
    },
  };
}

/** Modules that move with the car or are drawn by light alone. */
const NEVER = /cabin|weather|ghost|lighting/i;
/** Surfaces the shadows fall on. */
const GROUND = /road|shoulder|verge|terrain|ground|sky|dome|water|canal/i;

/** Any mesh may decide for itself with `userData.headlightShadow = true | false`. */
function casts(mesh: Mesh, module: string): boolean {
  const own = mesh.userData.headlightShadow as boolean | undefined;
  if (own !== undefined) return own;
  if (NEVER.test(module) || GROUND.test(mesh.name)) return false;
  if (module === 'road') return /kerb/i.test(mesh.name);
  const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as (Material & { isMeshBasicNodeMaterial?: boolean }) | undefined;
  return !!material && !material.transparent && material.isMeshBasicNodeMaterial !== true;
}
