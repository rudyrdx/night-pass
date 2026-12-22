/**
 * Every tunable of the bodycam image. Plain numbers: change them at any time,
 * update() copies them to the GPU. Lengths called "px" are pixels of a 1080-line
 * image and scale with the canvas, so the look does not depend on resolution.
 *
 * Scene light is in cd/m2. "Signal" is light * gain; 1.0 is where the sensor clips.
 * The defaults are the clean picture of reference/visual-spec.md sections 1, 11, 12, 13 and 14.
 * `TAPE` below holds what changes when it is recorded to tape; `look` blends between the two.
 */
export interface BodycamParams {
  /**
   * How much the picture looks like a worn tape from a small camera: 0 = the clean picture, 1 = tape.
   * Every value listed in `TAPE` moves from its own setting here (at 0) to the one there (at 1).
   */
  look: number;

  // --- which effects run, 0 = off, 1 = as tuned; values between blend ---
  /** Automatic gain + camera curve. 0 = fixed `manualGain` and a plain clip. */
  exposureOn: number;
  noiseOn: number;
  motionBlurOn: number;
  glowOn: number;
  lensOn: number;
  /** Loss of fine detail in dark areas. */
  smearOn: number;
  /** The milk of the tape look lies on the car's glass and leaves the cabin dark. 0 = the same milk everywhere. */
  glassHazeOn: number;
  /** The camera corrects for the colour of the light. 0 = colours as they are in the scene. */
  whiteBalanceOn: number;

  // --- exposure. gain = 1 / (1.2 * 2^EV100) ---
  /** Mean brightness (screen-encoded, 0..1) of what is outside the cabin that the camera aims for at EV100 = 2. */
  target: number;
  /** How much of a brighter scene the camera lets through instead of correcting, in stops per stop of EV. */
  compensation: number;
  /**
   * Limits of the gain. At minEv the camera gives up: a darker scene simply stays dark instead of
   * being boosted into speckle. maxEv is the brightest light it can take.
   */
  minEv: number;
  /** The same limit while the car stands still for more than 2 s, and in standby: darker and calmer. */
  parkedEv: number;
  maxEv: number;
  /** Seconds to close most of an error: driving into light, driving into darkness. */
  adaptToBright: number;
  adaptToDark: number;
  /** Stops of error the camera ignores, as real auto exposure does. */
  deadband: number;
  /** Surfaces nearer than this are the cabin and are not metered, metres. */
  cabinDepth: number;
  manualGain: number;

  // --- camera curve ---
  /** Signal level where highlights start to bend. */
  knee: number;
  /** Black level inside the signal: noise swings around it. */
  blackSignal: number;
  /** Darkest value the recording can hold, display-linear. 0.0018 = 6/255 on screen. */
  blackFloor: number;
  /** Colour strength in the dark and in the light. */
  darkSaturation: number;
  saturation: number;
  /** Seconds in which the white balance closes most of an error, and the error it leaves alone, stops of red or blue. */
  whiteBalanceTime: number;
  whiteBalanceDeadband: number;

  // --- sensor noise, standard deviations in signal units at EV100 = 1.5, falling with the gain ---
  readNoise: number;
  /** Variance per unit of signal. */
  shotNoise: number;
  /** What the camera's noise reduction leaves: share of the raw noise in brightness and in colour. */
  lumaNoise: number;
  chromaNoise: number;
  /**
   * Share of the noise that is left in pure black, and the signal level by which all of it is there.
   * The screen curve magnifies black about ten times, so without this black turns into grey mottle.
   */
  blackNoise: number;
  noiseRise: number;
  /** Brightness noise: 0 = fine grain only, 1 = blotches only. First at low gain, then at high gain. */
  blotch: number;
  darkBlotch: number;
  /** Share of the colour noise that is left at high gain, where noise reduction works hardest. */
  darkChroma: number;
  /** Faint horizontal lines that change with every noise picture. */
  rowNoise: number;
  /** Noise pictures per second. A camera records about 30, whatever the display does. */
  noiseRate: number;

  // --- motion blur ---
  /**
   * Longest exposure of the imitated camera, seconds. Blur length = this * image speed, whatever the
   * frame rate of the game; see blurFrames().
   */
  fullShutter: number;
  /** Longest smear, px. A wall 1.5 m from the side window at 60 km/h would really smear over 300. */
  maxBlur: number;

  // --- glow: shares of a light's energy that leave the straight path ---
  /** Into a 5 px core, by the lens. */
  glowCore: number;
  /** Into 10..100 px halos, by the lens and wet glass. */
  glowWide: number;
  /** Extra `glowWide` in full rain, as a multiple of it. */
  glowRain: number;
  /**
   * Scattering in the air per metre: always, and added by EnvState.mist = 1. Small on purpose: the
   * lighting module already draws the glow of its lamps in mist. Raise it only if that goes.
   */
  airBase: number;
  airMist: number;
  /** Energy of the 10, 20, 40 and 90 px halos relative to each other. */
  halo: [number, number, number, number];
  /** A lamp never counts as more than this many times clip. */
  lampClip: number;

  // --- lens ---
  /** Barrel distortion: how much larger the centre is drawn than the corners. */
  distortion: number;
  /** Light lost at the corners, 0..1. */
  vignette: number;
  /** Blur radius in the centre and at the corners, px. Colour always gets it; brightness only at the corners. */
  centreSoftness: number;
  cornerSoftness: number;
  /** Edge sharpening done inside cheap cameras. */
  sharpen: number;
  /** Seconds the sensor needs to read from the top line to the bottom one. */
  readout: number;

  // --- standby: the title screen, before the recording starts ---
  /**
   * True: the exposure keeps hunting a little. Turning it off (or settle()) lets it settle once.
   * FrameContext.ignition.state === 'standby' does the same by itself.
   */
  standby: boolean;
  /** How far below the metered exposure it is held, and how far it drifts around that, stops. */
  standbyUnder: number;
  standbyDrift: number;

  // --- cut(): where two recordings join ---
  /** How far off the first exposure of the new recording is, stops. It hunts back within cutTime. */
  cutExposure: number;
  /** Seconds until the picture is entirely normal again. */
  cutTime: number;
  /** Jump of the lower part of the very first picture, px. */
  cutTear: number;

  // --- compression ---
  /** Signal level below which detail is smeared, and how strongly. */
  smearLevel: number;
  smear: number;
  /** Uneven, sticking noise in 16 px blocks, 0..1. */
  blocks: number;

  // --- tape. All 0 in the clean picture. "Level" means screen-encoded, 0..1: what the tape holds. ---
  /** Blur of brightness along the line, px (one standard deviation). Across the lines it is always about 1. */
  tapeSoftness: number;
  /** How far colour runs to the right of where it belongs, px. */
  tapeBleed: number;
  /** Overshoot to the right of an edge, as a share of its height. */
  tapeRinging: number;
  /** Noise of the tape itself, standard deviations in level: the same in every light, and coarser than the sensor's. */
  tapeNoise: number;
  tapeChroma: number;
  /** Level that black is lifted to. With `glassHazeOn` this holds for what is seen through the car's glass. */
  tapeBlack: number;
  /** The same inside the cabin. Below 0 it takes away part of the sensor's own black level as well. */
  cabinBlack: number;
  /** Share of the wide glow that is missing in front of the cabin: wet glass and air scatter it, and both lie behind. */
  cabinClear: number;
  /** How uneven the milk on the glass is, 0..1: patches of film, and more of it towards bright lights. */
  hazeUneven: number;
  /** How far the colour of the main light is pulled to neutral, 0..1. */
  whiteBalance: number;
  /** Share of the correction in red that is left out, 0..1: what remains of lamp light is warm, not green. */
  whiteBalanceWarmth: number;
  /**
   * How far a clipped light turns white, 0..1, if it has the colour of the main light: the camera takes that for white.
   * Signs have other colours and keep them.
   */
  clipFade: number;
  /** Colour lost in the brightest parts, so that lamps end in white, 0..1. */
  tapeWhite: number;
  /** Sideways unsteadiness of single lines, px. */
  tapeJitter: number;
  /** Lost lines per minute: one short pale streak each. */
  tapeDropouts: number;
}

export type NumericKey = { [K in keyof BodycamParams]: BodycamParams[K] extends number ? K : never }[keyof BodycamParams];
export type TapeParams = Partial<Record<NumericKey, number>>;

/**
 * What `look = 1` sets. The player chose this picture over the clean one on 2026-12-22: noisy, soft,
 * milky and smeared is what makes it read as a recording. Do not "clean it up" towards the spec.
 */
export function tapeParams(): TapeParams {
  return {
    // The night setting of a small camera: it holds each picture twice as long.
    fullShutter: 1 / 30,
    sharpen: 0,

    lumaNoise: 0.45,
    chromaNoise: 0.25,
    blackNoise: 0.7,
    blotch: 0.3,
    darkBlotch: 0.65,
    darkChroma: 0.6,
    blackSignal: 0.0026,

    tapeSoftness: 1.6,
    tapeBleed: 10,
    tapeRinging: 0.1,
    tapeNoise: 0.021,
    tapeChroma: 0.0075,
    tapeBlack: 0.055,
    cabinBlack: -0.012,
    cabinClear: 0.6,
    hazeUneven: 0.35,
    whiteBalance: 0.66,
    whiteBalanceWarmth: 0.35,
    clipFade: 0.9,
    tapeWhite: 0.85,
    tapeJitter: 0.7,
    tapeDropouts: 7,
  };
}

/** The camera module works with an exposure of 1/72 s, see src/camera/params.ts. */
const CAMERA_EXPOSURE = 1 / 72;

/**
 * Length of the smear, in game frames of motion.
 *
 * `shutter` is a share of the frame interval (src/core/types.ts), so it gets smaller by itself when
 * frames get longer. Multiplying by dt turns it back into a time; using it as it is would shorten the
 * smear a second time, to a half at 36 frames a second.
 */
export function blurFrames(shutter: number, dt: number, fullShutter: number): number {
  const opening = shutter >= 1 ? 1 : Math.min(1, (shutter * dt) / CAMERA_EXPOSURE);
  // Motion vectors cover one game frame; a tiny dt after a pause must not turn into a giant smear.
  return Math.min((opening * fullShutter) / dt, 6);
}

export function defaultParams(): BodycamParams {
  return {
    look: 1,

    exposureOn: 1,
    noiseOn: 1,
    motionBlurOn: 1,
    glowOn: 1,
    lensOn: 1,
    smearOn: 1,
    glassHazeOn: 1,
    whiteBalanceOn: 1,

    target: 0.14,
    compensation: 1.2,
    minEv: 2,
    parkedEv: 3,
    maxEv: 9,
    adaptToBright: 0.35,
    adaptToDark: 1.2,
    deadband: 0.12,
    cabinDepth: 2.2,
    manualGain: 0.208,

    knee: 0.7,
    blackSignal: 0.0018,
    blackFloor: 0.0018,
    darkSaturation: 0.7,
    saturation: 1,
    whiteBalanceTime: 1.1,
    whiteBalanceDeadband: 0.12,

    readNoise: 0.005,
    shotNoise: 0.0025,
    lumaNoise: 0.45,
    chromaNoise: 0.22,
    blackNoise: 0.3,
    noiseRise: 0.02,
    blotch: 0.1,
    darkBlotch: 0.2,
    darkChroma: 0.7,
    rowNoise: 0.12,
    noiseRate: 30,

    fullShutter: 1 / 60,
    maxBlur: 180,

    glowCore: 0.04,
    glowWide: 0.01,
    glowRain: 0.6,
    airBase: 0.0001,
    airMist: 0.0005,
    halo: [0.34, 0.24, 0.2, 0.22],
    lampClip: 4000,

    distortion: 0.12,
    vignette: 0.435,
    centreSoftness: 1.1,
    cornerSoftness: 1.8,
    sharpen: 0.35,
    readout: 0.01,

    standby: false,
    standbyUnder: 0.3,
    standbyDrift: 0.2,

    cutExposure: 0.9,
    cutTime: 0.26,
    cutTear: 14,

    smearLevel: 0.03,
    smear: 0.7,
    blocks: 0.25,

    tapeSoftness: 0,
    tapeBleed: 0,
    tapeRinging: 0,
    tapeNoise: 0,
    tapeChroma: 0,
    tapeBlack: 0,
    cabinBlack: 0,
    cabinClear: 0,
    hazeUneven: 0,
    whiteBalance: 0,
    whiteBalanceWarmth: 0,
    clipFade: 0,
    tapeWhite: 0,
    tapeJitter: 0,
    tapeDropouts: 0,
  };
}

export const evToGain = (ev: number): number => 1 / (1.2 * 2 ** ev);
