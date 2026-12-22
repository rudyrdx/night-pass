import type { FrameContext, WheelState } from '../core/types';

/** A car at rest at the origin in clear weather. For warm-up and demos. */
export function neutralFrame(): FrameContext {
  const wheel = (): WheelState => ({
    position: [0, 0, 0], contact: [0, 0, 0], grounded: true, compression: 0, compressionRate: 0,
    angularVelocity: 0, rotation: 0, steerAngle: 0, slipRatio: 0, slipAngle: 0, load: 0, fx: 0, fy: 0,
    slide: 0, slideSpeed: 0, surface: 'asphalt', roughness: 0, wetness: 0,
  });
  return {
    dt: 1 / 72,
    vehicle: {
      time: 0, position: [0, 0.5, 0], orientation: [0, 0, 0, 1], velocity: [0, 0, 0], angularVelocity: [0, 0, 0],
      localVelocity: [0, 0, 0], speed: 0, localAcceleration: [0, 0, 0],
      engine: { rpm: 900, throttle: 0, load: 0, torque: 0, limiter: false, running: true },
      gear: 1, shifting: false, clutch: 0, steeringWheelAngle: 0, steerInput: 0, brake: 0, handbrake: 0,
      absActive: false, tcActive: false, wheels: [wheel(), wheel(), wheel(), wheel()],
      s: 0, d: 0, onRoad: true, scrape: 0, scrapeBarrier: 'none',
    },
    pose: { position: [0, 0.5, 0], orientation: [0, 0, 0, 1] },
    camera: {
      position: [0, 1.2, 0], orientation: [0, 0, 0, 1], fovY: 1.05,
      velocity: [0, 0, 0], angularVelocity: [0, 0, 0], shutter: 0.5, shake: 0,
    },
    env: { rain: 0, mist: 0, enclosed: 0, wiper: 0, wiperDirection: 0, time: 0 },
    controls: { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: false },
  };
}
