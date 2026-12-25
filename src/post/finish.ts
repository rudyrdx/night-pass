import type { DataTexture, Node, TextureNode } from 'three/webgpu';
import { Fn, If, exp2, hash, int, ivec2, log2, luminance, max, min, mix, smoothstep, sqrt, sRGBTransferOETF, tanh, texture, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
import { createHaze } from './haze';
import type { LightNodes } from './light';
import { NOISE_SIGMA, NOISE_SIZE } from './noise';
import { createTape } from './tape';
import { everywhere } from './passes';
import type { PostUniforms } from './uniforms';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V3 = Node<'vec3'>;
type V4 = Node<'vec4'>;

export interface FinishStage {
  /** The levels a screen is sent, 0..1, sRGB-encoded. */
  node: Node<'vec4'>;
  dispose(): void;
}

/** Lens, sensor, camera processing, tape: one full-screen pass, a half-size and a quarter-size one. */
export function createFinishStage(inputs: EffectInputs, light: LightNodes, noise: DataTexture, u: PostUniforms): FinishStage {
  const { p } = u;
  const noiseNode = texture(noise);
  const color: TextureNode = inputs.color;
  const tape = createTape(inputs, light, noiseNode, u);
  const haze = createHaze(inputs, u);

  // --- THE SAME ALL OVER THE PICTURE (see `everywhere`)
  const camera = everywhere(Fn(() => {
    const meter = light.gain.load(ivec2(0, 0)).toVar();
    const gain = mix(p.manualGain, meter.r, p.exposureOn).mul(u.huntGain).toVar();
    // Gain; how hard the camera amplifies, 1 = the noise as listed; colour of the main light, stops of red and blue.
    return vec4(gain, min(gain.div(u.gainNoise), 1.5), meter.ba);
  })() as V4);
  const gain = camera.x;
  const push = camera.y;
  // --- WHITE BALANCE: the camera takes the main light for white, and gets most of the way there. The main light
  // itself keeps its brightness.
  const balance = everywhere(Fn(() => {
    const meter = light.gain.load(ivec2(0, 0)).toVar();
    const lamp = vec3(meter.b, 0, meter.a).toVar();
    const turn = exp2(lamp.mul(p.whiteBalance).mul(vec3(p.whiteBalanceWarmth.oneMinus(), 1, 1)).negate()).toVar();
    const lampLight = exp2(lamp).toVar();
    return turn.mul(luminance(lampLight).div(luminance(lampLight.mul(turn))));
  })() as V3);
  const aspect = everywhere(u.output.x.div(u.output.y) as F);
  const pixel = everywhere(vec2(u.output.y.div(1080)).div(u.output) as V2); // one 1080-line pixel in uv

  const node = Fn(() => {
    const screen = uv().toVar();

    // --- LENS: barrel distortion with the corners pinned, so nothing outside the picture is needed
    const offset = screen.sub(0.5).toVar();
    const centred = offset.mul(vec2(aspect, 1)).toVar();
    const r2 = centred.dot(centred).div(aspect.mul(aspect).add(1).mul(0.25)).toVar(); // 1 at the corners
    const k = p.distortion.mul(p.lensOn);
    const at = offset.mul(r2.mul(k).add(1).div(k.add(1))).toVar();

    // --- ROLLING SHUTTER: lower lines are read later, after the camera has turned a bit further
    const later = screen.y.sub(0.5).mul(p.readout).mul(p.lensOn);
    const rate = vec2(
      u.shakeRate.y.mul(u.focal).sub(u.shakeRate.z.mul(at.y)).div(aspect),
      u.shakeRate.x.mul(u.focal).add(u.shakeRate.z.mul(at.x).mul(aspect)),
    );
    const torn = screen.y.greaterThan(u.joinTear.x).select(u.joinTear.y, 0); // one frame after cut(), else 0
    const line = tape.line(screen.y as F).toVar();
    const wobble = tape.wobble(line as F).mul(u.output.y.div(1080)).div(u.output.x);
    const source = at.add(0.5).sub(rate.mul(later)).add(vec2(wobble, torn)).clamp(0, 1).toVar() as V2;

    // --- SOFTNESS: a cheap camera records colour at half the resolution of brightness, sharpens the
    // brightness, and its lens cannot resolve the corners.
    const step = pixel.mul(mix(p.centreSoftness, p.cornerSoftness, r2)).toVar();
    const around = vec3(0).toVar();
    const picture = vec3(0).toVar();
    // The tape is so much softer than the lens that the lens can be left out once the tape takes over.
    const taped = smoothstep(0, 0.25, p.look).toVar();
    If(taped.lessThan(1), () => {
      const c = max(color.sample(source).level(int(0)).rgb, vec3(0)).toVar();
      around.assign(max(
        color.sample(source.add(step.mul(vec2(0.92, 0.38)))).level(int(0)).rgb
          .add(color.sample(source.add(step.mul(vec2(-0.38, 0.92)))).level(int(0)).rgb)
          .add(color.sample(source.add(step.mul(vec2(-0.92, -0.38)))).level(int(0)).rgb)
          .add(color.sample(source.add(step.mul(vec2(0.38, -0.92)))).level(int(0)).rgb)
          .mul(0.25),
        vec3(0),
      ));
      const base = luminance(around).toVar();
      const detail = luminance(c).sub(base).toVar();
      const crisp = r2.mul(r2).mul(0.8).oneMinus();
      const halo = detail.mul(gain).mul(p.sharpen).clamp(-0.08, 0.08).div(gain);
      // Scale the soft colour to the sharp brightness. Adding the difference instead would leave
      // saturated rims around lamps thousands of times brighter than white.
      const wanted = max(base.add(detail.add(halo).mul(crisp)), 0);
      picture.assign(mix(c, around.mul(wanted.div(max(base, 1e-5))), p.lensOn));
    });
    If(taped.greaterThan(0), () => {
      const recorded = tape.picture(source, pixel, gain).toVar();
      If(taped.lessThan(1), () => {
        recorded.assign(mix(picture, recorded, taped));
        around.assign(mix(around, recorded, taped));
      }).Else(() => {
        around.assign(recorded);
      });
      picture.assign(recorded);
    });

    // --- COMPRESSION: fine detail in dark areas is the first thing a video encoder throws away
    const quarter = smooth(light.quarter, source).toVar();
    const local = luminance(max(quarter, around)).mul(gain);
    const dark = smoothstep(p.smearLevel.mul(0.2), p.smearLevel, local).oneMinus();
    picture.assign(mix(picture, quarter, max(dark.mul(p.smear), u.joinSoft.mul(0.75)).mul(p.smearOn)));

    // --- GLOW: shares of all light, scattered by lens, glass and air; no threshold, nothing "switches on"
    picture.mulAssign(u.core.add(u.wide).oneMinus());
    picture.addAssign(quarter.mul(u.core));
    // The part that wet glass and air scatter lies behind the cabin.
    const pane = smooth(haze.map, source).toVar(); // r: seen through the glass, g: thickness of the film
    const scattered = smooth(light.halos, source).toVar();
    picture.addAssign(scattered.mul(p.cabinClear.mul(pane.r.oneMinus()).oneMinus()));

    // --- VIGNETTE: light lost on the way to the sensor
    const falloff = everywhere(p.vignette.mul(p.lensOn).oneMinus().sqrt().reciprocal().sub(1) as F);
    const shade = r2.mul(falloff).add(1).reciprocal();
    picture.mulAssign(shade.mul(shade));

    // --- SENSOR: signal, black level, then noise in signal units, before any curve
    const signal = picture.mul(gain).toVar();

    // Hue uses the sensor signal before white balance, but clipping depends on the balanced channels.
    const raw = vec3(signal).toVar();
    signal.mulAssign(balance);
    // Where two channels clip, a light of that colour is recorded as white; around it a rim of colour is left.
    const most = max(max(signal.r, signal.g), signal.b).toVar();
    const middle = signal.r.add(signal.g).add(signal.b).sub(most).sub(min(min(signal.r, signal.g), signal.b));
    // Below the start of the fade the hue cannot affect the result.
    If(middle.greaterThan(0.75), () => {
      const hue = vec2(log2(raw.r.add(0.01).div(raw.g.add(0.01))), log2(raw.b.add(0.01).div(raw.g.add(0.01)))).toVar();
      const alike = hue.dot(camera.zw).div(max(hue.length().mul(camera.zw.length()), 1e-3)).toVar();
      const burnt = smoothstep(0.75, 3.6, middle).mul(smoothstep(0.5, 0.9, alike)).mul(p.clipFade);
      signal.assign(mix(signal, vec3(most), burnt));
    });
    const level = luminance(signal).toVar();
    const keep = mix(1, mix(p.darkSaturation, p.saturation, smoothstep(0.02, 0.25, level)), p.exposureOn);
    signal.assign(max(mix(vec3(level), signal, keep), vec3(0)));
    signal.addAssign(vec3(1.0, 0.95, 1.08).mul(p.blackSignal).mul(push.mul(0.5).add(0.5)).mul(p.exposureOn));
    signal.addAssign(sensorNoise(noiseNode, screen as V2, level as F, r2 as F));

    // --- CAMERA CURVE: straight, then a short hard shoulder; every channel clips on its own
    const curve = max(signal, vec3(0)).toVar();
    If(max(max(curve.r, curve.g), curve.b).greaterThan(p.knee), () => {
      const room = p.knee.oneMinus();
      const bent = tanh(min(curve.sub(p.knee).div(room), vec3(8))).mul(room).add(p.knee);
      curve.assign(mix(curve, bent, curve.greaterThan(vec3(p.knee)).select(vec3(p.exposureOn), vec3(0))));
    });
    const floor = p.blackFloor.mul(p.exposureOn);
    const shown = (sRGBTransferOETF(curve.clamp(0, 1).mul(floor.oneMinus()).add(floor)) as V3).toVar();
    If(p.look.greaterThan(0), () => {
      const near = luminance(scattered).mul(gain).toVar();
      const uneven = pane.g.mul(0.6).add(near.div(near.add(0.02))).sub(0.35).mul(p.hazeUneven).add(1);
      const black = mix(p.cabinBlack, p.tapeBlack.mul(uneven), pane.r);
      shown.assign(tape.playBack(shown, screen as V2, aspect, line as F, black as F));
    });
    return vec4(shown, 1);
  })() as Node<'vec4'>;

  return {
    node,
    dispose() {
      tape.dispose();
      haze.dispose();
    },
  };

  /** Enlarges a small picture: four bilinear taps half a texel out, no visible squares. */
  function smooth(map: TextureNode, at: V2): V3 {
    const t = everywhere(vec2(0.5).div(vec2(map.size(int(0)) as Node<'ivec2'>)) as V2);
    return map.sample(at.add(t)).rgb
      .add(map.sample(at.sub(t)).rgb)
      .add(map.sample(at.add(t.mul(vec2(1, -1)))).rgb)
      .add(map.sample(at.add(t.mul(vec2(-1, 1)))).rgb)
      .mul(0.25) as V3;
  }

  function sensorNoise(map: TextureNode, screen: V2, level: F, r2: F): V3 {
    const px = screen.mul(vec2(aspect, 1)).mul(1080).toVar();
    // An encoder leaves some 16 px blocks untouched from picture to picture and flattens others.
    const block = px.div(16).floor();
    const dice = hash(block.x.add(block.y.mul(131)).add(u.noiseStep.mul(7919)));
    const other = hash(block.x.mul(57).add(block.y.mul(263)).add(u.noiseStep.mul(104)));
    const from = dice.lessThan(p.blocks.mul(0.7)).select(u.noiseBefore, u.noiseNow).toVar();
    const evenness = other.sub(0.5).mul(p.blocks).mul(smoothstep(0.02, 0.15, level).oneMinus()).add(1);

    const fine = map.sample(px.div(NOISE_SIZE).add(from.xy)).r.sub(0.5);
    const coarse = map.sample(px.div(NOISE_SIZE).add(from.zw)).g.sub(0.5);
    const colour = map.sample(px.mul(0.85).div(NOISE_SIZE).add(u.noiseColour)).ba.sub(0.5);
    const strain = everywhere(Fn(() => {
      const strained = smoothstep(0.25, 0.8, push).toVar(); // heavy noise reduction: a little coarser, and greyer
      const b = mix(p.blotch, p.darkBlotch, strained).toVar();
      return vec3(b, sqrt(b.mul(b).add(b.oneMinus().mul(b.oneMinus()))).reciprocal(), p.chromaNoise.mul(mix(1, p.darkChroma, strained)));
    })() as V3);
    const luma = mix(fine, coarse, strain.x).mul(strain.y);
    const line = hash(px.y.floor().add(u.noiseStep.mul(1093))).sub(0.5).mul(p.rowNoise).mul(NOISE_SIGMA * 2);

    const read = p.readNoise.mul(push);
    const raw = sqrt(read.mul(read).add(p.shotNoise.mul(push).mul(level.min(1.5))));
    const cored = mix(p.blackNoise, 1, smoothstep(0, p.noiseRise, level));
    const sigma = raw.mul(cored).mul(evenness).mul(r2.mul(0.5).add(1)).div(NOISE_SIGMA).mul(p.noiseOn);
    const y = luma.add(line).mul(p.lumaNoise);
    const cb = colour.x.mul(strain.z);
    const cr = colour.y.mul(strain.z);
    return vec3(y.add(cr.mul(1.4)), y.sub(cb.mul(0.34)).sub(cr.mul(0.71)), y.add(cb.mul(1.77))).mul(sigma) as V3;
  }
}
