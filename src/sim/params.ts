/**
 * Every number that defines the car. SI units, radians.
 * An unbranded late-1980s rear-wheel-drive saloon.
 */
export interface CarParams {
  // --- mass and geometry
  mass: number;
  /** Mass of one wheel assembly; the rest of `mass` rides on the springs. */
  unsprungMass: number;
  /** Centre of mass above the ground at rest. */
  cgHeight: number;
  /** Centre of mass to front / rear axle. */
  cgToFront: number;
  cgToRear: number;
  trackFront: number;
  trackRear: number;
  /** Moments of inertia about the body right, up and back axes. */
  inertiaPitch: number;
  inertiaYaw: number;
  inertiaRoll: number;
  halfWidth: number;
  halfHeight: number;
  halfLength: number;

  // --- suspension (rates at the wheel)
  springFront: number;
  springRear: number;
  arbFront: number;
  arbRear: number;
  bumpDampFront: number;
  reboundDampFront: number;
  bumpDampRear: number;
  reboundDampRear: number;
  bumpTravel: number;
  droopTravel: number;
  stopRate: number;
  rollCentreFront: number;
  rollCentreRear: number;
  /** Share of longitudinal force turned into vertical force by the linkage. */
  antiDive: number;
  antiSquat: number;

  // --- wheels and tyres
  wheelRadius: number;
  wheelInertia: number;
  tyreRate: number;
  tyreDamping: number;
  muX: number;
  muY: number;
  /** Rear tyre friction relative to the front. */
  muRearScale: number;
  /** Load at which mu applies, and how fast mu falls with load. */
  refLoad: number;
  loadSensitivity: number;
  /** Slip at the friction peak on clean dry asphalt. */
  peakSlipRatio: number;
  peakSlipAngle: number;
  /** How much of the peak slip survives at zero grip (peak slip shrinks on slippery ground). */
  peakSlipFloor: number;
  /** Initial slope of the normalised grip curves (force / peak per slip / peak slip). */
  stiffnessFront: number;
  stiffnessRear: number;
  stiffnessLong: number;
  /** Magic Formula shape: how much grip is left when sliding (1.35 = 85 %, 1.43 = 78 %). */
  shapeLat: number;
  /** The rear keeps more of its grip in a deep slide, which steadies the car there. */
  shapeLatRear: number;
  shapeLong: number;
  /** Grip lost by a tyre sliding at 25 m/s, on top of the curve. A locked wheel stops worse. */
  slideFade: number;
  relaxX: number;
  relaxY: number;

  // --- steering
  /** Mean road-wheel angle at full lock. */
  maxRoadAngle: number;
  steeringRatio: number;
  ackermann: number;

  // --- brakes (torque per wheel at full pedal)
  brakeTorqueFront: number;
  brakeTorqueRear: number;
  handbrakeTorque: number;

  // --- engine and driveline
  /** Full-throttle crank torque at each rpm in `torqueRpm`. */
  torqueRpm: number[];
  torqueNm: number[];
  frictionBase: number;
  frictionPerRpm: number;
  engineInertia: number;
  /** These follow the engine recording (loaded 1,500 to 6,350 rpm, warm idle 780). */
  idleRpm: number;
  peakTorqueRpm: number;
  peakPowerRpm: number;
  limiterRpm: number;
  limiterResumeRpm: number;
  clutchTorque: number;
  gearRatios: number[];
  reverseRatio: number;
  finalDrive: number;
  driveEfficiency: number;
  lsdPreload: number;
  /** Locking torque as a share of axle torque, under power and on the overrun. */
  lsdPower: number;
  lsdCoast: number;
  /** Seconds without drive in a shift, the same by hand and automatic. */
  shiftTime: number;
  /** The automatic changes up at this rpm at full throttle. */
  autoUpRpm: number;
  autoDownRpm: number;
  throttleLag: number;
  /** Slip ratio traction control allows in a straight line. */
  tcSlip: number;
  /** How fast it gives the throttle back, share of the gap per step. */
  tcBack: number;
  /** Share of the rear grip traction control always leaves for drive. */
  tcFloor: number;
  /** The same while the driver steers into a slide: enough to hold one. */
  tcHold: number;

  // --- keyboard hands and feet
  /** Holding brake and steer together eases the brake to this share at full steer. */
  brakeWithSteer: number;
  /** The same brake share in Arcade drive mode. */
  arcadeBrakeWithSteer: number;
  /** Longitudinal braking grip and brake-torque multiplier in Arcade drive mode (outside a slide). */
  arcadeBrakeGrip: number;
  /**
   * In Arcade the brake takes back what a downhill road gives: all of it from this much pedal on. A road that falls by
   * less than `arcadeHillFrom`, metres per metre, counts as level; one that falls by twice that counts in full.
   */
  arcadeHillPedal: number;
  arcadeHillFrom: number;
  /** Share of pure lateral tyre grip retained under combined-slip braking in Arcade drive mode. */
  arcadeComboReliefFront: number;
  arcadeComboReliefRear: number;
  /** Lateral grip multipliers in Arcade drive mode before/outside a slide. */
  arcadeGripFront: number;
  arcadeGripRear: number;
  /** Seconds for a pedal key to reach full, and to let go. */
  throttleOn: number;
  throttleOff: number;
  brakeOn: number;
  /** Letting go of the brake with a steer key held and no throttle: slow, for braking into a turn. */
  brakeOff: number;
  /** Letting go of it otherwise. */
  brakeOffStraight: number;

  // A steer key turns the wheels in three movements: at once to a small angle, a wait there
  // for about as long as a tap lasts, then quickly on to the limit.
  /** The first angle: this share of the tyres' peak slip angle, plus this share of the tightest curve's angle. */
  turnFirst: number;
  turnTight: number;
  /** How fast the wheels go there, rad/s, and how fast they creep on while waiting. */
  turnRate: number;
  turnCreep: number;
  /** Seconds from the key to the end of the wait; from about 110 km/h it is longer by the share `turnWaitFast`. */
  turnWait: number;
  turnWaitFast: number;
  /** Seconds over which the last movement gathers speed, and how long it takes at full speed. */
  turnBlend: number;
  steerOn: number;
  /** Rate back through the centre when the other key was down, rad/s. */
  crossRate: number;
  /**
   * What a held key asks for: this share of the front tyres' peak slip angle past the way
   * the front wheels are travelling. It unwinds by itself as the car leans into the turn.
   */
  holdSlip: number;
  /** Share of the peak slip angle taken off again when the car turns at twice the rate the grip can hold. */
  yawEase: number;

  /** How fast the released wheel comes back, rad/s. */
  releaseRate: number;
  /** Steer against what is left of the turn after the key: radians per rad/s of yaw. */
  releaseYaw: number;
  /** Seconds the released wheel looks ahead of the slide it is following. */
  releaseLead: number;
  releaseOut: number;
  /** How far a held counter-steer key unwinds once the slide is caught. 0 = not at all. */
  catchEase: number;
  /**
   * How far a held key gives way once the tail has swung well past its best angle
   * (starts at 1.25 times it). 0 = never.
   *
   * `holdSlip`, `yawEase`, `releaseYaw`, `catchEase` and `holdEase` are driving aids: they
   * scale with the steering help and do nothing at 0. What is left then is the rate above
   * and a limit that depends on speed alone (`steerPeak`).
   */
  holdEase: number;
  /** Smoothing of an analog stick, seconds. */
  stickLag: number;

  // --- drift assist: does nothing until the slide is on its way out of reach
  /**
   * It judges a slide by its angle plus `driftAhead` seconds of its growth: from `driftFrom` on it begins to act,
   * at `driftFull` it does all it can. `tools/handling/drift-limits.ts` shows what can still be caught: with
   * perfect hands and 0.8 s, up to about 85 degrees at 60 to 80 km/h and 75 at 130.
   */
  driftAhead: number;
  driftFrom: number;
  driftFull: number;
  /** The same for the angle alone, however slowly it got there. */
  driftAngle: number;
  driftAngleFull: number;
  /** A stick can follow a slide, and may hold this much more. */
  driftStick: number;
  /** While the angle comes back, seconds of that taken off it: the assist lets go before the car is straight. */
  driftBack: number;
  /**
   * A stick can follow a slide by itself, and is helped only when it does not: that slide plus `driftHands` times
   * the angle the stick is behind the way the front wheels travel has to pass this mark, and the second for all the
   * help there is. Set just beyond what the demo laps need, which are driven on a stick without aids.
   */
  driftHands: number;
  driftHandsFrom: number;
  driftHandsFull: number;
  /** On a stick, the throttle is trimmed from this angle on, `driftBack` seconds of growth included. */
  driftTrim: number;
  driftTrimFull: number;
  /** Share of the rear grip it leaves for drive when it does all it can. Less while the wheels spin fast. */
  driftDrive: number;
  /** Looks up to this much further ahead, seconds, while the rear wheels still have to stop spinning. */
  driftSpin: number;
  /** A held counter-steer key gives full opposite lock against a slide of this angle, and less for less. */
  driftKey: number;
  /** The seconds it looks ahead while the car comes back, so that the wheel is unwound in time. */
  driftKeyAhead: number;

  /** With no key held on a straight, how firmly the wheel holds the car's line. 0 = off. */
  courseHold: number;
  /**
   * Limit of the stick, and of the keys without aids: the angle that suits the tightest
   * possible curve at this speed plus this share of the tyres' peak slip angle. The
   * share is smaller at speed: once the car has rotated into the turn the rear
   * tyres' slip adds to the front's, and more lock would only push wide.
   */
  steerPeak: number;
  /** The same share from about 110 km/h up. */
  steerPeakFast: number;

  /** Extra deceleration while scraping a barrier at speed, m/s². */
  wallDrag: number;

  // --- air
  dragArea: number;
  liftAreaFront: number;
  liftAreaRear: number;
  airDensity: number;
}

const DEG = Math.PI / 180;

export const CAR: CarParams = {
  mass: 1100,
  unsprungMass: 34,
  cgHeight: 0.5,
  cgToFront: 1.234,
  cgToRear: 1.336,
  trackFront: 1.41,
  trackRear: 1.42,
  inertiaPitch: 1600,
  inertiaYaw: 1700,
  inertiaRoll: 380,
  halfWidth: 0.825,
  halfHeight: 0.6,
  halfLength: 2.165,

  springFront: 20000,
  springRear: 22000,
  arbFront: 13000,
  arbRear: 4000,
  bumpDampFront: 1500,
  reboundDampFront: 3000,
  bumpDampRear: 1450,
  reboundDampRear: 2900,
  bumpTravel: 0.07,
  droopTravel: 0.085,
  stopRate: 150000,
  rollCentreFront: 0.08,
  rollCentreRear: 0.14,
  antiDive: 0.05,
  antiSquat: 0.08,

  wheelRadius: 0.295,
  wheelInertia: 0.95,
  tyreRate: 190000,
  tyreDamping: 350,
  muX: 1.05,
  muY: 1.02,
  muRearScale: 1.03,
  refLoad: 2700,
  loadSensitivity: 0.1,
  peakSlipRatio: 0.11,
  peakSlipAngle: 8 * DEG,
  peakSlipFloor: 0.5,
  stiffnessFront: 1.69,
  stiffnessRear: 1.85,
  stiffnessLong: 1.87,
  shapeLat: 1.35,
  shapeLatRear: 1.24,
  shapeLong: 1.43,
  slideFade: 0.12,
  relaxX: 0.12,
  relaxY: 0.3,

  maxRoadAngle: 33 * DEG,
  steeringRatio: 16,
  ackermann: 0.6,

  brakeTorqueFront: 1428,
  brakeTorqueRear: 672,
  handbrakeTorque: 1600,

  torqueRpm: [0, 500, 800, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4300, 4800, 5300, 5700, 6000, 6500, 7000, 8000],
  torqueNm: [45, 75, 95, 105, 122, 137, 147, 155, 162, 167, 169, 168, 165, 162.5, 154, 135, 108, 40],
  frictionBase: 12,
  frictionPerRpm: 0.008,
  engineInertia: 0.16,
  idleRpm: 800,
  peakTorqueRpm: 4300,
  peakPowerRpm: 5700,
  limiterRpm: 6500,
  limiterResumeRpm: 6360,
  clutchTorque: 290,
  gearRatios: [3.72, 2.02, 1.32, 1.0, 0.81],
  reverseRatio: 3.45,
  finalDrive: 3.92,
  driveEfficiency: 0.9,
  lsdPreload: 40,
  lsdPower: 0.3,
  lsdCoast: 0.05,
  shiftTime: 0.25,
  autoUpRpm: 6350,
  autoDownRpm: 2500,
  throttleLag: 0.03,
  tcSlip: 0.1,
  tcBack: 0.2,
  tcFloor: 0.2,
  tcHold: 0.45,

  brakeWithSteer: 0.4,
  arcadeBrakeWithSteer: 0.85,
  arcadeBrakeGrip: 1.35,
  arcadeHillPedal: 0.4,
  arcadeHillFrom: 0.005,
  arcadeComboReliefFront: 0.9,
  arcadeComboReliefRear: 0.88,
  arcadeGripFront: 1.4,
  arcadeGripRear: 1.45,
  throttleOn: 0.05,
  throttleOff: 0.06,
  brakeOn: 0.06,
  brakeOff: 0.25,
  brakeOffStraight: 0.08,

  turnFirst: 0.13,
  turnTight: 0.18,
  turnRate: 1.2,
  turnCreep: 0.045,
  turnWait: 0.11,
  turnWaitFast: 0.48,
  turnBlend: 0.05,
  steerOn: 0.12,
  crossRate: 2,
  holdSlip: 0.92,
  yawEase: 0.65,
  releaseRate: 1.1,
  releaseYaw: 0.25,
  releaseLead: 0.12,
  releaseOut: 0.4,
  catchEase: 1,
  holdEase: 1,
  stickLag: 0.04,
  driftAhead: 1,
  driftFrom: 46 * DEG,
  driftFull: 64 * DEG,
  driftAngle: 42 * DEG,
  driftAngleFull: 54 * DEG,
  driftStick: 7 * DEG,
  driftBack: 0.3,
  driftHands: 7,
  driftHandsFrom: 121 * DEG,
  driftHandsFull: 135 * DEG,
  driftTrim: 50 * DEG,
  driftTrimFull: 56 * DEG,
  driftDrive: 0.1,
  driftSpin: 0.6,
  driftKey: 25 * DEG,
  driftKeyAhead: 0.4,
  courseHold: 1,
  steerPeak: 1.05,
  steerPeakFast: 0.25,

  wallDrag: 3,

  dragArea: 0.7,
  liftAreaFront: 0.1,
  liftAreaRear: 0.14,
  airDensity: 1.22,
};
