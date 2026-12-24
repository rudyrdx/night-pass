/**
 * Shared contracts between modules.
 *
 * Every module imports shared types from this file and never from another
 * module's internals. Owner: the lead. Do not edit it from a module; if a
 * contract blocks you, say so in your report and work behind an adapter.
 *
 * CONVENTIONS (binding for every module)
 * - Units: SI. Metres, seconds, kilograms, newtons, radians. RPM only where a
 *   field name says rpm.
 * - World frame: right-handed, +Y up.
 * - Vehicle body frame: +X right, +Y up, -Z forward. A camera placed in the
 *   body frame with identity rotation looks out through the windscreen.
 * - Heading: rotation about world +Y. Heading 0 faces world -Z. Positive
 *   heading turns LEFT (counter-clockwise seen from above).
 * - Steering sign: positive = RIGHT, everywhere (Controls.steer,
 *   steeringWheelAngle, WheelState.steerAngle). To rotate a wheel mesh about
 *   body +Y by a steer angle, use the NEGATED value.
 * - Track coordinates: s = distance along the centreline in metres from the
 *   track origin, in the direction of travel. d = signed lateral offset in
 *   metres, positive to the RIGHT of the direction of travel.
 * - Wheel order: 0 front-left, 1 front-right, 2 rear-left, 3 rear-right.
 * - Vec3 is [x, y, z]. Quat is [x, y, z, w].
 * - "out" parameters are filled and returned; no allocation on hot paths.
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

/** The simulation is stepped at exactly this interval. A sim may sub-step internally. */
export const SIM_HZ = 120;
export const SIM_DT = 1 / SIM_HZ;

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export interface Controls {
  /** -1 full left .. +1 full right. From a keyboard this is exactly -1, 0 or +1. */
  steer: number;
  /** 0..1 */
  throttle: number;
  /** 0..1 */
  brake: number;
  /** 0..1 */
  handbrake: number;
  /** True only on the step in which the key went down. */
  shiftUp: boolean;
  /** True only on the step in which the key went down. */
  shiftDown: boolean;
  /**
   * False when the values come from on/off keys. The sim must then shape them
   * itself (steering rate and limit by speed, self-centring, pedal ramps) so
   * that keys feel analogue. True when they come from a stick, wheel or pedals:
   * pedals are used as given, and `steer` is a share of the same speed-dependent
   * steering limit the keys have (so +1 is the tightest useful angle at this
   * speed, not full lock; `VehicleState.steerInput` is on the same scale). Apart
   * from that limit the sim only smooths a stick lightly: no steering-rate
   * shaping, no return toward the direction of travel, no easing of the brake.
   */
  analog: boolean;
}

/**
 * Which car is driven. 'realistic' is the simulated car with its standard aids. 'arcade' is the same car
 * with handling made for drifting: easy to get sideways, easy to hold there, hard to do perfectly.
 */
export type DriveMode = 'realistic' | 'arcade';
export const DRIVE_MODES: readonly DriveMode[] = ['arcade', 'realistic'];

/** Who changes gear. In 'automatic' the gearbox does (`Assists.autoShift` true); in 'manual' only the shift keys do. */
export type GearMode = 'automatic' | 'manual';
export const GEAR_MODES: readonly GearMode[] = ['automatic', 'manual'];

export interface Assists {
  /**
   * Which car is simulated. Missing means 'realistic'. In 'arcade' the sim uses its own handling and takes no
   * notice of `abs`, `tractionControl`, `stability`, `steeringHelp` and `driftAssist`; `autoShift` and
   * `autoClutch` count in both.
   */
  drive?: DriveMode;
  abs: boolean;
  tractionControl: boolean;
  stability: boolean;
  /** The gear mode: true is 'automatic', false is 'manual'. */
  autoShift: boolean;
  autoClutch: boolean;
  /** 0..1: how much counter-steer / spin-prevention help keyboard steering gets. */
  steeringHelp: number;
  /**
   * Leaves a slide alone until it is about to go past what can be caught, then steers into it and eases
   * the throttle. Made for driving with traction control off and no steering help. Missing means off.
   */
  driftAssist?: boolean;
}

// ---------------------------------------------------------------------------
// Track and surface
// ---------------------------------------------------------------------------

export type SurfaceKind =
  | 'asphalt'
  | 'paint'
  | 'kerb'
  | 'concrete'
  | 'gravel'
  | 'dirt'
  | 'grass';

export type BarrierKind = 'none' | 'guardrail' | 'rock' | 'wall' | 'bank';

/** What is under a point of the world. Filled by Track.sampleSurface. */
export interface SurfaceSample {
  /** World Y of the surface at (x, z). */
  height: number;
  /** Unit surface normal. */
  normal: Vec3;
  kind: SurfaceKind;
  /** 0 dry .. 1 standing water. */
  wetness: number;
  /** Friction multiplier relative to clean dry asphalt = 1. Already includes wetness. */
  grip: number;
  /** Rolling resistance coefficient (about 0.012 on asphalt). */
  rollingResistance: number;
  /** 0..1: small-scale unevenness. Drives vibration and tyre noise, not the height. */
  roughness: number;
  /** Distance along the centreline, metres. */
  s: number;
  /** Signed lateral offset from the centreline, metres, + to the right. */
  d: number;
  /** True inside the paved width. */
  onRoad: boolean;
}

/** The track's local frame at a distance s. Filled by Track.frameAt. */
export interface TrackFrame {
  s: number;
  /** Centreline point on the surface. */
  position: Vec3;
  /** Unit vector along the direction of travel. */
  tangent: Vec3;
  /** Unit vector to the right, in the road surface. */
  right: Vec3;
  /** Unit surface normal (includes banking). */
  up: Vec3;
  /** Half of the paved width, metres. */
  halfWidth: number;
  /** d of the solid limit on the left (negative). Beyond it the car cannot go. */
  leftLimit: number;
  /** d of the solid limit on the right (positive). */
  rightLimit: number;
  leftBarrier: BarrierKind;
  rightBarrier: BarrierKind;
  /** Signed curvature, 1/m, + for a right-hand bend. */
  curvature: number;
  /** Rise over run along the direction of travel, + uphill. */
  grade: number;
  /** Banking angle, radians, + when the right edge is lower than the left. */
  bank: number;
}

/** Raw triangle mesh. The renderer wraps these; nothing here depends on a 3D library. */
export interface MeshBuffers {
  name: string;
  /** Which material the renderer should use. See MATERIAL_SLOTS for the known ones. */
  material: string;
  positions: Float32Array;
  normals: Float32Array;
  /**
   * For material 'road': u runs 0 at the left paved edge to 1 at the right
   * paved edge, v is distance along the track in metres (not normalised), so a
   * shader can tile the surface and place markings.
   * For everything else: metres in both directions unless stated in the name.
   */
  uvs: Float32Array;
  indices: Uint32Array;
  /** Optional per-vertex RGB, linear. */
  colors?: Float32Array;
}

export const MATERIAL_SLOTS = [
  'road',
  'shoulder',
  'terrain',
  'rock',
  'kerb',
  'concrete',
  'guardrail',
  'post',
  'sign',
  'tunnel',
  // The city map's own slots, drawn by src/world-city.
  'facade',
  'marking',
  'metal',
  'water',
] as const;

/** Road markings of a map, so one road module can draw a mountain road and city lanes. */
export interface RoadStyle {
  /** Lanes across the paved width. */
  lanes: number;
  /** The line at each paved edge. 'ribbed' is solid paint that buzzes under a wheel. */
  edgeLines: 'ribbed' | 'solid' | 'none';
  /** The line between the two directions (the middle of the road). */
  centreLine: 'dashed' | 'solid' | 'double' | 'none';
  /** The lines between lanes going the same way; only meaningful with more than two lanes. */
  laneLines?: 'dashed' | 'none';
}

/** A stretch of the course with special behaviour (no rain, reverb, different light). */
export interface TrackZone {
  kind: 'tunnel' | 'gallery' | 'bridge';
  startS: number;
  endS: number;
}

/** A thing the renderer places by instancing. `kind` is free text agreed in the track's own docs. */
export interface PropInstance {
  kind: string;
  position: Vec3;
  /** Rotation about world +Y, radians. */
  yaw: number;
  scale: number;
  s: number;
  d: number;
}

export interface LightInstance {
  kind: string;
  position: Vec3;
  /** Linear RGB, 0..1. */
  color: Vec3;
  /** Luminous intensity, candela. */
  intensity: number;
  s: number;
}

export interface TrackGeometry {
  meshes: MeshBuffers[];
  props: PropInstance[];
  lights: LightInstance[];
}

export interface Track {
  readonly id: string;
  readonly name: string;
  /** Centreline length, metres. */
  readonly length: number;
  /** True for a lap circuit, false for a point-to-point stage. */
  readonly closed: boolean;
  /** Where the car starts (s), the timing line that starts the clock, and the one that stops it. */
  readonly gridS: number;
  readonly startS: number;
  readonly finishS: number;
  /** s of each intermediate split, ascending. */
  readonly sectorS: readonly number[];
  /** Tunnels and similar, ascending by startS. */
  readonly zones: readonly TrackZone[];
  /**
   * How the road is marked, for the road module. Absent means the mountain
   * road's own markings (two lanes, ribbed solid edge lines, dashed centre).
   */
  readonly roadStyle?: RoadStyle;

  /**
   * What is under world point (x, z). Must be valid anywhere between the left
   * and right limits plus a few metres. `hintS` is the s of a previous sample
   * near this point; passing it makes the lookup fast and resolves ambiguity.
   * Called several thousand times a second: no allocation.
   */
  sampleSurface(x: number, z: number, out: SurfaceSample, hintS?: number): SurfaceSample;

  frameAt(s: number, out: TrackFrame): TrackFrame;

  /** World position on the surface at track coordinates (s, d). */
  toWorld(s: number, d: number, out: Vec3): Vec3;

  /** Everything the renderer needs to draw the course. Called once; may be slow. */
  buildGeometry(): TrackGeometry;
}

// ---------------------------------------------------------------------------
// Vehicle
// ---------------------------------------------------------------------------

/** Fixed facts about the car that other modules need (camera, audio, drawing). */
export interface VehicleInfo {
  name: string;
  mass: number;
  wheelbase: number;
  trackFront: number;
  trackRear: number;
  wheelRadius: number;
  /** Wheel centres in the body frame at rest, in wheel order. */
  wheelPositions: [Vec3, Vec3, Vec3, Vec3];
  /** Half extents of the body box in the body frame: [half width, half height, half length]. */
  bodyHalfExtents: Vec3;
  cylinders: number;
  idleRpm: number;
  peakTorqueRpm: number;
  peakPowerRpm: number;
  /** Where the rev limiter cuts in. */
  limiterRpm: number;
  /** Forward gear ratios, first gear first. */
  gearRatios: number[];
  reverseRatio: number;
  finalDrive: number;
  /** Steering wheel angle at full lock, radians (half of lock-to-lock). */
  maxSteeringWheelAngle: number;
}

export interface WheelState {
  /** World position of the wheel centre. */
  position: Vec3;
  /** World position of the contact point. Valid when grounded. */
  contact: Vec3;
  grounded: boolean;
  /** Suspension compression from full droop, metres. */
  compression: number;
  /** m/s, + while compressing. */
  compressionRate: number;
  /** Spin, rad/s, + when rolling forward. */
  angularVelocity: number;
  /** Accumulated spin angle, radians, for drawing. */
  rotation: number;
  /** Steer angle of this wheel, radians, + = turned right. */
  steerAngle: number;
  slipRatio: number;
  /** Radians. */
  slipAngle: number;
  /** Vertical load, newtons. */
  load: number;
  /** Tyre force along the wheel's heading, newtons, + = drives the car forward. */
  fx: number;
  /** Tyre force to the wheel's right, newtons. */
  fy: number;
  /** 0 = far inside the grip limit, 1 = at the limit, above 1 = sliding. */
  slide: number;
  /** Speed of the contact patch sliding over the ground, m/s. */
  slideSpeed: number;
  surface: SurfaceKind;
  roughness: number;
  wetness: number;
}

export interface EngineState {
  rpm: number;
  /** Throttle actually applied after assists, rev-match blips and the limiter, 0..1. */
  throttle: number;
  /** -1 full engine braking .. 0 coasting .. +1 full load. Drives the on-load / off-load sound. */
  load: number;
  /** Crankshaft torque, N·m. */
  torque: number;
  /** True while the limiter is cutting. */
  limiter: boolean;
  running: boolean;
}

export interface VehicleState {
  /** Simulated time since reset, seconds. */
  time: number;
  /** Centre of mass, world. */
  position: Vec3;
  orientation: Quat;
  /** World, m/s. */
  velocity: Vec3;
  /** World, rad/s. */
  angularVelocity: Vec3;
  /** Body frame, m/s: [right, up, back]. */
  localVelocity: Vec3;
  /** Signed forward speed, m/s. */
  speed: number;
  /**
   * Body-frame components of d(velocity)/dt, m/s²: [right, up, back]. Gravity
   * is not included. Accelerating forward gives z < 0, braking gives z > 0,
   * turning right gives x > 0. The camera uses this for head motion.
   */
  localAcceleration: Vec3;
  engine: EngineState;
  /** -1 reverse, 0 neutral, 1.. forward gears. */
  gear: number;
  shifting: boolean;
  /** 0 disengaged .. 1 fully engaged. */
  clutch: number;
  /** Radians, + = turned right. */
  steeringWheelAngle: number;
  /** Steering after keyboard shaping and assists, -1..1. */
  steerInput: number;
  /** Brake pressure actually applied, 0..1. */
  brake: number;
  handbrake: number;
  absActive: boolean;
  tcActive: boolean;
  wheels: [WheelState, WheelState, WheelState, WheelState];
  /** Track coordinates of the centre of mass. */
  s: number;
  d: number;
  onRoad: boolean;
  /** Continuous contact with a barrier: 0 none .. 1 hard scrape, and what it is. */
  scrape: number;
  scrapeBarrier: BarrierKind;
  /** How much of the reward for a well held slide the car gets at this moment, 0..1 (`Assists.slot`). Missing means 0. */
  slot?: number;
}

export type SimEvent =
  | { type: 'shift'; from: number; to: number }
  | { type: 'impact'; speed: number; position: Vec3; normal: Vec3; barrier: BarrierKind }
  | { type: 'bottomOut'; wheel: number; speed: number }
  | { type: 'landing'; speed: number };

export interface StartPose {
  /** Track coordinates of the start position. */
  s: number;
  d: number;
  /** Initial forward speed, m/s. Default 0. */
  speed?: number;
}

export interface VehicleSim {
  readonly info: VehicleInfo;
  /**
   * The same object is updated in place every step. A consumer that needs
   * history must copy what it keeps.
   */
  readonly state: VehicleState;
  /** Put the car on the track at rest (or at `speed`), settled on its suspension. */
  reset(pose: StartPose): void;
  /** Advance by exactly SIM_DT. Deterministic: same inputs give bit-identical states. */
  step(controls: Controls): void;
  /** Move the events raised since the last call into `out` (appends). */
  drainEvents(out: SimEvent[]): void;
  getAssists(): Assists;
  setAssists(assists: Partial<Assists>): void;
  /** Engine power in horsepower; the standard car has 130. Call it before reset(), not while driving. */
  setPower?(hp: number): void;
}

/** A pose for drawing, interpolated between two sim steps by the main loop. */
export interface Pose {
  position: Vec3;
  orientation: Quat;
}

// ---------------------------------------------------------------------------
// Per-frame data shared by camera, drawing and audio
// ---------------------------------------------------------------------------

/** Where the camera is and how it is exposing. Produced by the camera module (pure maths). */
export interface CameraState {
  /** World. */
  position: Vec3;
  orientation: Quat;
  /** Vertical field of view, radians. */
  fovY: number;
  /** Camera velocity, world m/s, and angular velocity, world rad/s (for motion blur and rolling shutter). */
  velocity: Vec3;
  angularVelocity: Vec3;
  /** Exposure time as a fraction of the frame interval, 0..1. Long at night. */
  shutter: number;
  /** 0..1: how hard the mount is being shaken right now (drives rattle sound and smear). */
  shake: number;
  /**
   * Where the camera is fixed. Written by the camera rig every frame; absent
   * means 'head'. The cabin hides itself on 'bumper', weather swaps windscreen
   * water for drops on the lens there, and audio may move the microphone.
   */
  mount?: CameraMount;
}

/**
 * 'head': the driver's eye (default). 'dash': a dashcam on the windscreen.
 * 'bumper': outside, low on the front. There is no chase view: no exterior
 * car model exists.
 */
export type CameraMount = 'head' | 'dash' | 'bumper';
export const CAMERA_MOUNTS: readonly CameraMount[] = ['head', 'dash', 'bumper'];

/** Weather and surroundings for this frame. Produced by the game module. */
export interface EnvState {
  /** 0 none .. 1 downpour, as it falls on the car (0 inside a tunnel). */
  rain: number;
  /** 0 clear .. 1 thick mist. */
  mist: number;
  /** 0 open air .. 1 fully inside a tunnel. Blends smoothly at portals. */
  enclosed: number;
  /** Position of the wiper sweep: 0 parked, 1 at the end of its stroke. */
  wiper: number;
  /** +1 sweeping out, -1 returning, 0 parked. */
  wiperDirection: number;
  /** Seconds since the game started; use for any time-driven animation. */
  time: number;
}

/** Everything a module may need to update itself for one rendered frame. */
export interface FrameContext {
  /** Seconds since the last rendered frame. */
  dt: number;
  /** Latest simulated state (not interpolated). */
  vehicle: VehicleState;
  /** Body pose interpolated for this frame: draw the car here. */
  pose: Pose;
  camera: CameraState;
  env: EnvState;
  controls: Controls;
  /** Which car is being driven (`Assists.drive`), written by the game. Missing means 'realistic'. */
  drive?: DriveMode;
  /**
   * Where the headlights are and how bright, for shaders that react to them
   * (reflective studs, signs, marker posts, light spilling into the cabin).
   * Optional only so that older hand-built frames still type-check: the real
   * loop always fills it. See HeadlightState.
   */
  headlights?: HeadlightState;
  /**
   * The best lap's car at this moment of the current lap. The assembler fills
   * it from the game module; the ghost module draws it as two tail-lights.
   * Absent, or visible = false, when there is no best lap or the ghost is off.
   */
  ghost?: GhostState;
  /**
   * The opening sequence: standby (engine off, camera not recording,
   * windscreen soaked, wipers parked), about 0.7 s of cranking, then running.
   * Filled by the game module; when the game does not provide it the assembler
   * supplies { state: 'running' }. Car, lighting, weather, audio, ui and post
   * read it.
   */
  ignition?: IgnitionState;
  /**
   * What the car stereo is doing, filled by the assembler from the music
   * module. The cabin's console display shows it ("TAPE 03"), dark when off.
   */
  music?: MusicState;
  /**
   * True while the horn key is held. The assembler fills it from
   * input.held('horn') unless the game already has; audio sounds it.
   */
  horn?: boolean;
}

export interface MusicState {
  playing: boolean;
  /** Index of the current track, from 0; -1 when there is none. */
  track: number;
  /** How many tracks there are. */
  count: number;
}

export interface IgnitionState {
  state: 'standby' | 'cranking' | 'running';
  /** Seconds spent in this state so far. */
  time: number;
}

export interface GhostState {
  visible: boolean;
  /** Centre of mass and orientation of the ghost car, world, same conventions as VehicleState. */
  pose: Pose;
  /** 0..1 brake pressure the best lap had here: the tail-lights brighten with it. */
  brake: number;
}

// ---------------------------------------------------------------------------
// Added by the integration architect (additive; nothing above changed meaning)
// ---------------------------------------------------------------------------

/**
 * The single source of truth for the headlights, filled once per frame by the
 * loop with computeHeadlights() from src/core/headlights.ts, before any module
 * updates. The lighting module may copy these into its own TSL uniforms
 * (src/lighting/shared.ts); road, world and car read either that or this.
 */
export interface HeadlightState {
  on: boolean;
  /** 0 dipped beam .. 1 main beam. */
  highBeam: number;
  /** World position of the left and the right lamp. */
  left: Vec3;
  right: Vec3;
  /** Unit vector the beams point along, world (the car's forward axis). */
  direction: Vec3;
  /** Unit up vector of the car body, world. The dipped-beam cut-off is perpendicular to it. */
  up: Vec3;
  /** Linear RGB, 0..1. */
  color: Vec3;
  /** Peak luminous intensity of ONE lamp, candela. Already multiplied by `supply`. */
  intensity: number;
  /**
   * 0..1: how bright the lamps are for the electrical supply. Always 1: the
   * dip while the starter cranks was dropped to keep the build simple. The
   * field stays so that nothing reading it breaks.
   */
  supply?: number;
}

/**
 * What src/input returns. sample() is called exactly once per sim step.
 *
 * ONE ROUTE FOR ACTIONS (binding): keys that are not driving controls reach
 * the rest of the game through drainEvents() and nowhere else. The game loop
 * calls it once per frame, carries out what is its own (pause, restart,
 * respawn, wipers, gearbox mode) and re-emits everything else as a game event
 * `{ type: 'action', action }`, which the assembler turns into stereo, ghost
 * and headlight changes. Nobody subscribes with onAction() and nobody adds a
 * key listener of their own for these, or every press would act twice.
 * The event names are the EVENT_ACTIONS of src/input/bindings.ts.
 */
export interface InputSource {
  sample(): Controls;
  dispose(): void;
  /** Appends the one-shot actions since the last call, oldest first. */
  drainEvents?(out: { type: string }[]): void;
  /** Drop uncollected shifts and actions, keep held keys. Called on resume. */
  clearPending?(): void;
  /**
   * For keys that are a state rather than an event and are not driving
   * controls. True while the named key is down. Names so far: 'horn'.
   */
  held?(name: string): boolean;
  /**
   * Analog controller (added for the user's request; all optional, and absent
   * or inert when no controller is connected). The input module owns the
   * settings and their storage; the ui renders them from the module's own
   * descriptions, so core only names what crosses a seam:
   * - `rumble`: the game turns car state into vibration each frame. Each motor
   *   0..1 for `ms` milliseconds; the shape is the one src/game/api.ts and
   *   src/input agreed (`GameInput.rumble`). The object is reused by the caller.
   * - `activeDevice`: which device the player last used, so labels can follow.
   * Pause and menu navigation from the pad arrive through drainEvents() like
   * every other action; nobody adds a gamepad listener of their own.
   */
  rumble?(effect: { low: number; high: number; leftTrigger?: number; rightTrigger?: number; ms: number }): void;
  readonly activeDevice?: 'keyboard' | 'gamepad';
  /**
   * Superseded by drainEvents(); kept so existing code type-checks. Do not
   * subscribe: while a listener exists the input module stops delivering
   * these actions to drainEvents().
   */
  onAction?(listener: (action: InputAction) => void): () => void;
}

/** Names used by the superseded onAction() route. New code uses the EVENT_ACTIONS strings of src/input. */
export type InputAction =
  | 'restart'
  | 'respawn'
  | 'pause'
  | 'ghostToggle'
  | 'musicNext'
  | 'musicToggle'
  | 'highBeam'
  | 'wipers'
  | 'lookLeft'
  | 'lookRight'
  | 'lookBack';

/** What src/camera returns. Pure maths, no three.js. */
export interface CameraRig {
  /**
   * Call once per rendered frame. `drive` is `FrameContext.drive`: in 'arcade' the driver's head turns into a
   * slide. Missing means 'realistic'.
   */
  update(vehicle: VehicleState, pose: Pose, controls: Controls, dt: number, out: CameraState, drive?: DriveMode): CameraState;
  /** Free look from the mouse, radians. */
  look(dxRad: number, dyRad: number): void;
  /**
   * Switch the mount. The assembler calls it when the 'camera' action arrives
   * (key C), cycling through CAMERA_MOUNTS, and treats the switch as a cut.
   * The rig reports the mount in CameraState.mount.
   */
  setMount?(mount: CameraMount): void;
  /**
   * How much the camera moves, 0 (rigid) .. 1 (full). The game calls it from
   * the camera-motion setting; a rig without it ignores the setting.
   */
  setIntensity?(value: number): void;
  /**
   * The player's field of view, degrees across the driver's view; the other
   * mounts follow in proportion. A rig without it ignores the setting.
   */
  setFieldOfView?(degrees: number): void;
  /** Forget all motion, after the car was moved (restart, respawn, jump). */
  reset?(): void;
  /**
   * The rig's own account of how the current mount frames the picture (eye
   * offset, pitch, field of view), for checks and tuning. Shape is the camera
   * module's; nothing in core reads it.
   */
  framing?(): unknown;
}

/** What src/audio returns. The optional members are the car-stereo seam. */
export interface GameAudio {
  resume(): Promise<void>;
  update(frame: FrameContext): void;
  events(list: SimEvent[]): void;
  setVolume(v: number): void;
  /** The AudioContext everything runs in. The music module must be created with it. */
  readonly context?: AudioContext;
  /** Feed the car stereo into the cabin / microphone chain. */
  connectMusic?(node: AudioNode): void;
  setMusicVolume?(v: number): void;
  /**
   * Things the game announces that have a sound: splits, lap results, the
   * ignition sequence, cuts. The assembler forwards every game event except
   * 'action' here when the method exists. Without it the assembler falls back
   * to beep(): 'split' at a split or lap end, 'faster' when it beat the best.
   */
  gameEvent?(event: { type: string }): void;
  beep?(kind: string): void;
  /**
   * The horn. Audio may simply read frame.horn in update(); if it offers this
   * method instead, the assembler calls it whenever the horn changes.
   */
  setHorn?(on: boolean): void;
}

/** What src/music returns: the car stereo. */
export interface GameMusic {
  readonly output: AudioNode;
  play(): void;
  stop(): void;
  next(): void;
  /** The tracks of the tape in the deck; `current` is one of them. */
  readonly tracks: readonly unknown[];
  readonly current: unknown;
  /**
   * Tapes: each map has its own (MAP_TAPES in src/core/project.ts). The
   * assembler hands the right one to createMusic({ tape }). `setTape` swaps it
   * later: the new tape starts at its first track and keeps playing if the
   * music was; asking for the tape already in does nothing. `next()` stays
   * within the tape. Optional: a stereo without tapes simply plays.
   */
  readonly tape?: string;
  readonly tapes?: readonly string[];
  setTape?(tape: string): void;
  /** The tracks of any tape, in the deck or not. */
  tracksOf?(tape: string): readonly unknown[];
  /**
   * The stereo's filter, 0 (parked) .. 1 (fast). Optional and subtle: the
   * assembler calls it a few times a second from the car's speed.
   */
  setOpen?(open: number): void;
}

export interface RenderStats {
  /** 'webgpu', 'webgl2' or 'stub'. */
  backend: string;
  drawCalls: number;
  triangles: number;
  /** Size the scene is drawn at, and the size it is shown at. */
  internalWidth: number;
  internalHeight: number;
  outputWidth: number;
  outputHeight: number;
  scale: number;
  /** Main-thread time spent submitting the last frame, milliseconds. */
  cpuMs: number;
  /** GPU time of the last frame, milliseconds, or null when it cannot be measured. */
  gpuMs: number | null;
}

export type GamePhase = 'loading' | 'ready' | 'driving' | 'paused' | 'finished';

export interface LapRecord {
  /** Seconds. */
  time: number;
  /** Seconds per sector, in order. */
  sectors: number[];
  /** False if the lap was cut or reset. */
  valid: boolean;
}

/** Updated in place by the game module every frame. */
export interface RaceState {
  phase: GamePhase;
  /** 0 until the car first crosses the start line, then 1, 2, ... */
  lap: number;
  /** Running time of the current lap, seconds. 0 until the clock starts. */
  lapTime: number;
  /** Index of the sector the car is in, 0-based. */
  sector: number;
  /** Times of the sectors already completed in the current lap. */
  sectorTimes: number[];
  lastLap: LapRecord | null;
  bestLap: LapRecord | null;
  /** Current lap against the best lap at the same place on the track, seconds, negative = ahead. Null without a best lap. */
  delta: number | null;
  wrongWay: boolean;
}

export interface GameSettings {
  /** Internal render scale, 0.5..1. */
  renderScale: number;
  masterVolume: number;
  musicVolume: number;
  musicOn: boolean;
  /** 0..1 strength of camera shake. */
  cameraShake: number;
  assists: Assists;
  units: 'kmh' | 'mph';
  ghost: boolean;
  /** 0..1 how hard it rains in the open. */
  rain: number;
}

export type GameEvent =
  | { type: 'phase'; phase: GamePhase }
  | { type: 'sector'; index: number; time: number; delta: number | null }
  | { type: 'lap'; lap: LapRecord; best: boolean }
  | { type: 'reset' }
  /** A non-driving key the loop has no use for itself, passed on by name (see InputSource). */
  | { type: 'action'; action: string };

export interface GameStats {
  /** Which implementation of each module is running. */
  modules: Record<string, 'real' | 'stub' | 'failed'>;
  fps: number;
  /** Mean and 99th-percentile frame interval over the last few seconds, milliseconds. */
  frameMs: number;
  frameMsP99: number;
  /** Main-thread time spent in the simulation per rendered frame, milliseconds. */
  simMs: number;
  simSteps: number;
  render: RenderStats | null;
}

/**
 * What the ui, the harness and window.__game talk to. The game module's
 * createGame(deps) returns this; so does the stand-in loop in core/stubs.
 */
export interface Game {
  readonly track: Track;
  readonly sim: VehicleSim;
  /** Live objects, updated in place. */
  readonly race: RaceState;
  readonly settings: GameSettings;
  /** The frame context of the most recent rendered frame. */
  readonly frame: FrameContext;
  /** Start the loop. Call from a user gesture so audio is allowed to play. Idempotent. */
  start(): void;
  pause(): void;
  resume(): void;
  /** Put the car back on the grid and clear the current lap. */
  restart(): void;
  setSettings(patch: Partial<GameSettings>): void;
  on(listener: (event: GameEvent) => void): () => void;
  /** For automated checks: while paused, advance exactly n sim steps, then draw one frame. */
  step(n: number): void;
  setAutopilot(on: boolean): void;
  stats(): GameStats;
  /**
   * Optional: react to a non-driving key (wipers, main beam, pause, restart).
   * The assembler calls it for every InputAction; it handles restart, pause
   * and the stereo itself when this is missing or returns false.
   */
  handleAction?(action: InputAction): boolean;
}
