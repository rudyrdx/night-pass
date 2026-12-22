/** A stand-in night road for the ghost demo: damp asphalt with puddles, rails, two headlamps, a small camera. */
import {
  BoxGeometry, HalfFloatType, InstancedMesh, Matrix4, Mesh, MeshStandardNodeMaterial, PerspectiveCamera, PlaneGeometry, Quaternion, RenderPipeline, Scene,
  SpotLight, Vector3, WebGPURenderer,
} from 'three/webgpu';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import {
  Fn, cameraViewMatrix, float, fract, fwidth, hash, mix, mx_noise_float, pass, positionWorld, screenCoordinate, sin, smoothstep, time, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import type { FrameContext, Pose } from '../core/types';
import type { N } from './light';

const CG = 0.5;
/** Centreline: straight at first, then long bends. x right, z back. */
const bendAt = (s: number): number => {
  const t = Math.max(0, s - 230);
  return 26 * (1 - Math.cos(t / 95)) * Math.min(1, t / 60);
};

export async function buildSimpleSet(canvas: HTMLCanvasElement, gain: number) {
  const renderer = new WebGPURenderer({ canvas, antialias: false, reversedDepthBuffer: true, outputBufferType: HalfFloatType });
  renderer.setPixelRatio(1);
  await renderer.init();
  const scene = new Scene();
  const camera = new PerspectiveCamera(64, 1, 0.05, 4000);

  const road = new MeshStandardNodeMaterial();
  {
    const p = positionWorld as N;
    const s = p.z.negate();
    const t = s.sub(230).max(0);
    const centre = float(26).mul(float(1).sub(t.div(95).cos())).mul(t.div(60).min(1));
    const d = p.x.sub(centre).toVar();
    const keep = float(0.012).div(fwidth(p.z).max(0.002)).clamp(0, 1);
    const grain = mx_noise_float(p.xz.mul(46)).mul(keep);
    const broad = mx_noise_float(p.xz.mul(vec2(0.42, 0.16))).toVar();
    const ruts = d.abs().sub(1.8).abs().sub(0.72).div(0.3).pow(2).negate().exp();
    const puddle = smoothstep(0.1, 0.34, broad.add(ruts.mul(0.22)).add(mx_noise_float(p.xz.mul(1.7)).mul(0.12))).toVar();
    const line = (at: number, w: number): N => float(1).sub(smoothstep(float(w), fwidth(d).add(w), d.sub(at).abs()));
    const paint = line(-3.6, 0.06).add(line(3.6, 0.06)).add(line(0, 0.06).mul(float(1).sub(fract(s.div(9)).step(0.4))));
    road.colorNode = mix(vec3(0.045).mul(grain.mul(0.5).add(1)), vec3(0.32), paint.clamp()).mul(mix(float(1), 0.5, puddle)) as N;
    road.roughnessNode = mix(float(0.5).add(broad.mul(0.12)).add(grain.mul(0.08)), 0.16, puddle) as N;
    const slope = vec2(mx_noise_float(p.xz.mul(31)), mx_noise_float(p.xz.mul(31).add(7.7))).mul(keep).mul(mix(float(0.1), 0.012, puddle));
    const ripple = sin(p.x.mul(41).add(time.mul(9))).mul(sin(p.z.mul(37).sub(time.mul(8)))).mul(puddle).mul(keep).mul(0.012);
    road.normalNode = vec3(slope.x.add(ripple), 1, slope.y.add(ripple)).normalize().transformDirection(cameraViewMatrix) as N;
  }
  const plane = new Mesh(new PlaneGeometry(300, 1600).rotateX(-Math.PI / 2), road);
  plane.position.set(60, 0, -760);
  scene.add(plane);

  const steel = new MeshStandardNodeMaterial({ color: 0x8c8f92, roughness: 0.55 });
  const COUNT = 380;
  const rails = new InstancedMesh(new BoxGeometry(0.06, 0.3, 4.05), steel, COUNT * 2);
  const posts = new InstancedMesh(new BoxGeometry(0.1, 0.75, 0.1), steel, COUNT * 2);
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const one = new Vector3(1, 1, 1);
  for (let i = 0; i < COUNT; i++) {
    const s = i * 4 - 10;
    const yaw = -Math.atan2(bendAt(s + 2) - bendAt(s - 2), 4);
    q.setFromAxisAngle(up, yaw);
    for (const side of [0, 1]) {
      const d = side ? 4.9 : -4.9;
      const at = new Vector3(bendAt(s) + d * Math.cos(yaw), 0.58, -s - d * Math.sin(yaw));
      rails.setMatrixAt(i * 2 + side, m.compose(at, q, one));
      at.y = 0.37;
      posts.setMatrixAt(i * 2 + side, m.compose(at, q, one));
    }
  }
  rails.frustumCulled = posts.frustumCulled = false;
  scene.add(rails, posts);

  const beams = [-0.6, 0.6].map((x) => {
    const l = new SpotLight(0xffd9a0, 9000, 160, 0.42, 0.9, 2);
    l.userData.x = x;
    scene.add(l, l.target);
    return l;
  });

  const exposure = uniform(gain);
  const seconds = uniform(0);
  const pipeline = new RenderPipeline(renderer);
  const color = pass(scene, camera).getTextureNode() as N;
  const glow = bloom(color.min(400), 0.05, 0.75, 0) as N;
  pipeline.outputNode = Fn(() => {
    const x = color.rgb.add(glow.rgb).mul(exposure).toVar();
    const seed = (screenCoordinate as N).x.add((screenCoordinate as N).y.mul(1931)).add(seconds.mul(6101).floor());
    x.addAssign(hash(seed).sub(0.5).mul(0.012));
    x.assign(x.max(0));
    // The camera curve of the visual spec: straight, then a short hard shoulder per channel.
    const bent = x.sub(0.7).div(0.3).clamp(0, 9).tanh().mul(0.3).add(0.7);
    return vec4(x.min(bent).add(0.004), 1);
  })() as N;

  const resize = (): void => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();

  const forward = new Vector3();
  const side = new Vector3();
  return {
    scene,
    drawCalls: () => renderer.info.render.drawCalls,
    place(s: number, d: number, out: Pose): void {
      const yaw = -Math.atan2(bendAt(s + 0.5) - bendAt(s - 0.5), 1);
      out.position[0] = bendAt(s) + d * Math.cos(yaw);
      out.position[1] = CG;
      out.position[2] = -s - d * Math.sin(yaw);
      out.orientation[0] = 0;
      out.orientation[1] = Math.sin(yaw / 2);
      out.orientation[2] = 0;
      out.orientation[3] = Math.cos(yaw / 2);
    },
    draw(frame: FrameContext): void {
      camera.position.fromArray(frame.camera.position);
      camera.quaternion.fromArray(frame.camera.orientation);
      q.fromArray(frame.pose.orientation);
      forward.set(0, 0, -1).applyQuaternion(q);
      side.set(1, 0, 0).applyQuaternion(q);
      for (const l of beams) {
        l.position.fromArray(frame.pose.position).addScaledVector(side, l.userData.x as number).addScaledVector(forward, 2.1);
        l.position.y = 0.65;
        l.target.position.copy(l.position).addScaledVector(forward, 24);
        l.target.position.y = -0.9;
      }
      seconds.value = frame.env.time % 100;
      pipeline.render();
    },
  };
}
