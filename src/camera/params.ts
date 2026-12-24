/**
 * Every number the camera uses, in one place. Values are what you get at
 * intensity 1; the rig multiplies all motion by the intensity setting.
 *
 * Scale reference: at 1920 px wide with a 90 degree lens, 0.1 degrees is about
 * 1.7 px in the middle of the picture.
 */
const DEG = Math.PI / 180;
/** The driver's view, degrees across a 16:9 picture. */
const DRIVER_FOV = 85;

export const CAMERA = {
  /** Used when the caller gives no intensity. 1 is the full, strong version. */
  defaultIntensity: 0.75,
  defaultSeed: 1987,

  /**
   * The three places the camera can be. Positions: `head` is DRIVER_EYE and
   * `dash` is DASHCAM_MOUNT, both from src/car/layout.ts; `bumper` is worked out
   * from the size of the car. `worn` is the head mount: only that one has a neck,
   * looks into corners and answers the mouse. The others are bolted to the car.
   * `engine`, `road` and `knock` scale the three kinds of vibration.
   */
  mounts: {
    head: {
      worn: true,
      /**
       * Framing: with the cabin's shapes these give the road 25% of the frame
       * height at rest and put the horizon 40% down. The target is 22%, and the
       * margin is needed: under power the car's nose rises by a degree and hides
       * 1.6%. Measure any change with tests/camera/measure-framing.ts.
       * The offset is added to DRIVER_EYE, a strap camera sits above the eyes.
       */
      offset: [0, 0.02, 0] as const,
      pitch: -6 * DEG,
      /** Horizontal field of view at 16:9, at rest, and what is added at full speed. */
      fovX: DRIVER_FOV * DEG,
      speedWiden: 1 * DEG,
      engine: 1,
      road: 1,
      knock: 1,
    },
    dash: { worn: false, offset: [0, 0, 0] as const, pitch: -6 * DEG, fovX: 80 * DEG, speedWiden: 2 * DEG, engine: 1.2, road: 1, knock: 0.7 },
    bumper: { worn: false, offset: [0, 0, 0] as const, pitch: -2 * DEG, fovX: 100 * DEG, speedWiden: 4 * DEG, engine: 0.6, road: 1.7, knock: 1.3 },
  },
  /**
   * The player's field of view setting, in degrees of the driver's view; see fov.ts. The step is that of the keys and
   * the controller, the mouse goes by single degrees. Not wider than this: the dashcam then sees glass 5.5 cm away,
   * and the renderer cuts off what is nearer than 5.
   */
  fieldOfView: { standard: DRIVER_FOV, min: 65, max: 110, step: 5 },
  bumper: {
    /** Metres above the road, and in front of the body so that no part of the car is in the picture. */
    height: 0.5,
    ahead: 0.03,
  },

  lens: {
    aspect: 16 / 9,
    /** m/s: where the widening starts and where it is complete. */
    widenFrom: 15,
    widenTo: 50,
    /** Seconds. */
    widenLag: 0.6,
    /** Exposure time in seconds. Fixed, so the blur length does not depend on frame rate. */
    exposure: 1 / 72,
  },

  /** The head on its neck, pushed about by the car's acceleration. */
  head: {
    /** Metres of travel per m/s² of acceleration: sideways, vertical, fore-aft. */
    travel: [0.0042, 0.0018, 0.0032] as const,
    /** Natural frequency, rad/s. Critically damped, so it settles without bouncing. */
    omega: [11, 14, 11] as const,
    /** Nod under braking, radians per m/s²: 1 degree per g. */
    nod: 0.0018,
    nodOmega: 10,
    /** Acceleration beyond this is treated as an impact, not as weight transfer. m/s². */
    accelLimit: 14,
    /** The eye sits this far in front of the point the head turns about, metres. */
    neckForward: 0.06,
    /** Nothing ever moves the eye further than this from its rest position: x, y, z, metres. */
    box: [0.06, 0.035, 0.06] as const,
  },

  /**
   * The neck holding the picture steady. Yaw is left out on purpose: the view
   * must turn with the car at once, or the player sees a slide too late.
   */
  steady: {
    /** Fraction of quick pitching that is cancelled, and seconds until the head follows again. */
    pitch: 0.45,
    time: 0.3,
    pitchLimit: 3 * DEG,
    /**
     * Fraction of the body's roll against the road that the head leans away, so
     * the cabin tilts in the picture and the world stays nearly level.
     */
    roll: 0.95,
    rollOmega: 12,
    rollLimit: 6 * DEG,
  },

  /**
   * Looking where the road goes. This is an offset on top of the car's own
   * heading and depends on the road, not on how the car is turned: it must not
   * cancel the rotation of a slide.
   */
  gaze: {
    /** Seconds ahead, and the shortest and longest distance in metres. */
    time: 1.5,
    minDistance: 10,
    maxDistance: 60,
    /** Three points around that distance are averaged, so S-bends do not make the head twitch. */
    spread: [0.6, 1, 1.5] as const,
    weights: [0.25, 0.45, 0.3] as const,
    /** Share of the angle to the road ahead that the head takes up. */
    roadGain: 0.7,
    /**
     * Share of the slide angle, for looking towards the direction of travel.
     * It fades in around `slideFrom`: the start of a slide is shown in full.
     */
    slideGain: 0.35,
    slideFrom: 20 * DEG,
    /** Share of the climb or drop ahead that the head follows. */
    gradeGain: 0.4,
    /** Road and slide together never turn the head further than this. */
    yawLimit: 12 * DEG,
    pitchLimit: 6 * DEG,
    omega: 7,
    /** m/s: below the first there is no look-ahead, above the second it is complete. */
    speedFrom: 1,
    speedTo: 9,
  },

  /**
   * Arcade only, and only for the head: in a slide the driver looks where the car is going, not where the
   * bonnet points. It takes the place of `gaze.slideGain`, and the camera shake setting does not touch it.
   *
   * The head answers the car's rotation without any delay. A head that follows late lets the picture swing
   * past and come back, by 9 degrees at the start of a quick slide. Only the direction of travel is smoothed,
   * which nothing but a wall changes suddenly.
   */
  drift: {
    /**
     * Slide angle at which the head begins to turn, and from which every further degree counts in full.
     * The car driven tidily at its limit slips 5.6 degrees at most: the start of a slide is shown in full.
     */
    from: 6 * DEG,
    full: 18 * DEG,
    /** Share of the slide beyond that. Below 1, so the picture always turns with the car, only slower. */
    share: 0.7,
    /**
     * The head never turns further than this. To the left it is less: the driver sits beside that pillar, and
     * past it there is only the side window, which is black on the mountain and would fill half the picture.
     */
    limitLeft: 26 * DEG,
    limitRight: 45 * DEG,
    /** rad/s: how fast a new direction of travel, or a change of drive mode, is taken in. */
    omega: 16,
    /** m/s over the ground: at walking pace the direction of travel says nothing. */
    speedFrom: 3,
    speedTo: 8,
    /** A car this far round is spinning: the head comes back to the front before the car goes backwards. */
    spinFrom: 80 * DEG,
    spinTo: 170 * DEG,
  },

  /** Mouse look. */
  look: {
    yawLimit: 110 * DEG,
    pitchUp: 35 * DEG,
    pitchDown: 40 * DEG,
    omega: 32,
    /** Seconds without mouse movement before the view drifts back, and how fast it does. */
    hold: 1,
    recentre: 0.35,
  },

  /** The camera strapped to a living person: never completely still. */
  restless: {
    /** Slow drift: rate per second and size of pitch, yaw, roll. */
    slowRate: 0.45,
    slow: [0.35 * DEG, 0.55 * DEG, 0.3 * DEG] as const,
    /** Small corrections on top. */
    fastRate: 1.9,
    fast: [0.12 * DEG, 0.15 * DEG, 0.08 * DEG] as const,
    /** Metres. */
    position: [0.003, 0.002, 0.003] as const,
    positionRate: 0.35,
    breathRate: 0.26,
    breathRise: 0.0012,
    breathPitch: 0.15 * DEG,
  },

  /**
   * Engine buzz. The real firing frequency (27 to 227 Hz) cannot be shown at 60
   * to 144 pictures a second: it would fold back into a slow, random wobble. So
   * the visible buzz follows rpm inside a band every frame rate can show.
   */
  engine: {
    hzAtIdle: 13,
    hzAtLimiter: 24,
    /** A second, unrelated tone stops the buzz looking like a clean sine. */
    secondTone: 0.73,
    secondLevel: 0.6,
    /** pitch, yaw, roll. */
    angle: [0.035 * DEG, 0.02 * DEG, 0.03 * DEG] as const,
    /** Metres. */
    position: 0.00015,
    /** Size at mid revs, extra at idle (lumpy), extra at the limiter under load. */
    base: 0.35,
    idleExtra: 0.4,
    idleWidth: 350,
    topExtra: 0.65,
    smoothing: 0.08,
  },

  /** Road texture through the seat. */
  road: {
    /** Noise steps per second at rest and at speed; the visible shake is at 0.3 to 0.5 times this. */
    rateFrom: 24,
    rateTo: 44,
    /** m/s over which texture builds up. */
    speedScale: 14,
    /** Response to WheelState.roughness: below 1, so smooth asphalt is still felt. */
    exponent: 0.7,
    angle: [0.42 * DEG, 0.2 * DEG, 0.32 * DEG] as const,
    position: [0.0004, 0.0011, 0.0004] as const,
    /** Added to the 0..1 texture level per wheel on a kerb, and at a full barrier scrape. */
    kerb: 1.6,
    scrape: 1.1,
    /** Seconds. */
    smoothing: 0.035,
    maxLevel: 2.2,
  },

  /**
   * Ribbed edge lines: a wheel on rough paint. A steady, fine tremor where road
   * texture is irregular, so it reads as "you are on the line". Pitch and roll
   * are equal, which moves one side of the picture and leaves the other still.
   */
  ribs: {
    hz: 26,
    /** Pitch and roll each, so 2 px at 1920 wide on the side of the line. */
    angle: 0.06 * DEG,
    /** Roughness of paint at which ribs begin and are complete. Flat markings are near 0.12. */
    roughnessFrom: 0.5,
    roughnessTo: 0.85,
    /** What a ribbed wheel counts as in the general road texture. */
    asRoughness: 0.2,
    /** Share of the front and the rear wheel on a side. */
    front: 0.6,
    rear: 0.4,
    smoothing: 0.03,
  },

  /** Sharp knocks: bumps, kerb edges, impacts. */
  kick: {
    /** A stiff mount: about 7.6 Hz, gone in roughly a tenth of a second. */
    omega: 48,
    damping: 0.5,
    /** Share of each wheel, in wheel order. The driver sits nearest the front left. */
    wheelShare: [0.35, 0.25, 0.22, 0.18] as const,
    /** Suspension speed (m/s) below which a movement is body roll, not a bump. */
    bumpFloor: 0.25,
    /** Share of a suspension knock that is passed on while the wheel is on a kerb. */
    kerbShare: 0.2,
    /** Per metre of sudden suspension travel. */
    bumpPosition: 32,
    bumpPitch: 80,
    bumpRoll: 60,
    /** Velocity change faster than this acceleration (m/s²) counts as an impact. */
    impactFloor: 16,
    /** Per m/s of sudden velocity change. */
    impactPosition: 0.25,
    impactPitch: 0.7,
    impactYaw: 0.45,
    impactRoll: 0.6,
    positionLimit: 0.02,
    angleLimit: 4 * DEG,
  },

  /** The 0..1 `shake` output. */
  shake: {
    engine: 0.12,
    road: 0.55,
    kick: 2.5,
    ribs: 0.15,
    attack: 0.02,
    release: 0.25,
  },

  /** Frames longer than this are treated as this long. */
  maxDt: 0.1,
  /** A move this far beyond what the speed explains is a reset: the rig starts afresh. */
  teleportDistance: 4,
} as const;
