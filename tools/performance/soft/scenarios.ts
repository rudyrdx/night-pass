// @ts-nocheck
/** What is drawn for a comparison. Small pictures: every pixel of every frame is worked out on the processor. */
const S = (o) => ({ w: 320, h: 180, frames: 4, seed: 1, ...o });
export const SCENARIOS = {
  /** The laptop's case: Low, cabin view, a drive in the rain. */
  low: S({ quality: 'low', overlay: 'same' }),
  /** The desktop's case. */
  medium: S({ quality: 'medium', overlay: 'same', seed: 2 }),
  high: S({ quality: 'high', overlay: 'same', seed: 3 }),
  /** No preset chosen. */
  none: S({ seed: 4 }),
  /** Outside the car: no pane, no cabin. */
  bumper: S({ quality: 'low', overlay: 'same', mount: 'bumper', cabin: false, seed: 5 }),
  /** Sizes that do not divide. */
  odd: S({ w: 331, h: 197, quality: 'low', overlay: 'same', seed: 6 }),
  portrait: S({ w: 171, h: 303, quality: 'medium', overlay: 'same', seed: 7 }),
  /** Between the clean picture and the tape, and each end. */
  look0: S({ quality: 'low', overlay: 'same', seed: 8, params: { look: 0 } }),
  look01: S({ quality: 'low', overlay: 'same', seed: 9, params: { look: 0.12 } }),
  look05: S({ quality: 'low', overlay: 'same', seed: 10, params: { look: 0.5 } }),
  /** Very dark, very bright. */
  dark: S({ quality: 'low', overlay: 'same', seed: 11, brightness: 0.02 }),
  bright: S({ quality: 'low', overlay: 'same', seed: 12, brightness: 30 }),
  /** Fast turn: the sky smears too; slow frames. */
  turn: S({ quality: 'medium', overlay: 'same', seed: 13, turn: 2.4, dt: 1 / 30 }),
  /** Standing still. */
  still: S({ quality: 'low', overlay: 'same', seed: 14, speed: 0, shake: 0 }),
  /** Put back on the grid in the middle, then a new window size. */
  cut: S({ quality: 'low', overlay: 'same', seed: 15, frames: 7, cuts: [3], keep: [3, 4, 6] }),
  resize: S({ quality: 'low', overlay: 'same', seed: 16, frames: 7, sizes: { 3: [277, 211], 5: [400, 150] }, keep: [2, 4, 6] }),
  /** Every switch off. */
  off: S({ quality: 'low', overlay: 'same', seed: 17, params: { exposureOn: 0, noiseOn: 0, motionBlurOn: 0, glowOn: 0, lensOn: 0, smearOn: 0, glassHazeOn: 0, whiteBalanceOn: 0 } }),
  /** A lost line on the tape in every picture, longer noise pictures. */
  dropouts: S({ quality: 'low', overlay: 'same', seed: 18, frames: 12, keep: [5, 7, 9, 11], params: {}, fx: {}, tapeDropouts: 1e5 }),
  /** Every small picture is exactly half of the one before, as at 1280 x 720 and 1920 x 1080. */
  even: S({ w: 320, h: 192, quality: 'low', overlay: 'same', seed: 20 }),
  /**
   * Broken numbers in what the scene pass leaves behind: colours that are no number, infinite or below 0; speeds that are infinite or
   * no number. Each on a card whose min() and max() keep a NaN, and on one that drops it, as with Direct3D.
   */
  brokenColoursStay: S({ quality: 'low', overlay: 'same', seed: 23, broken: 'colours', nanStays: true, cuts: [2] }),
  brokenColoursGo: S({ quality: 'low', overlay: 'same', seed: 23, broken: 'colours', nanStays: false, cuts: [2] }),
  brokenSpeedsStay: S({ quality: 'low', overlay: 'same', seed: 24, broken: 'speeds', nanStays: true, cuts: [2] }),
  brokenSpeedsGo: S({ quality: 'low', overlay: 'same', seed: 24, broken: 'speeds', nanStays: false, cuts: [2] }),
  /** The widest view the slider allows. */
  wide: S({ quality: 'medium', overlay: 'same', seed: 19, fovY: 1.7 }),
};
SCENARIOS.dropouts.each = ({ fx }) => { fx.tape.tapeDropouts = 1e5; };
