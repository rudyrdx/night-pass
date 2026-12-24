/**
 * Entry point and assembler. Owner: the integration architect (for the lead).
 *
 * Every module is loaded from src/<name>/index.ts if it exists and works, and
 * replaced by a stand-in from src/core/stubs otherwise, so the page always
 * boots. The boot report (F2) says which is which.
 *
 * Order of work each rendered frame (the game loop calls drawFrame once):
 *   1. headlights and ghost are written into the FrameContext
 *   2. scene modules update: lighting, road, world, car, weather, ghost
 *   3. the post effects update, then the renderer draws
 *   4. audio receives the simulation events and the frame
 */
import {
  bootReport,
  build,
  canLoad,
  demote,
  describeError,
  fetchScripts,
  importModule,
  insist,
  insistOn,
  needsFunctions,
  PartMissing,
  remark,
  showBootReport,
  statusMap,
  type ModuleStatus,
} from './core/boot';
import { computeHeadlights, createHeadlightState } from './core/headlights';
import { net } from './core/net';
import { createProgress } from './core/progress';
import { DEFAULT_MAP, FEEDBACK_URL, MAP_IDS, MAP_NAMES, MAP_TAPES, PRACTICE_MAP_IDS, QUALITY_LEVELS, SOURCE_URL, type QualityLevel } from './core/project';
import type { GameRenderer, SceneModule } from './core/scene';
import { createStubAudio, createStubMusic } from './core/stubs/audio';
import { createStubCameraRig } from './core/stubs/camera';
import { createStubGame } from './core/stubs/game';
import { createStubInput } from './core/stubs/input';
import { createNoopModule, createStubCabin, createStubLighting, createStubRenderer, createStubSurfaces } from './core/stubs/render';
import { createStubSim } from './core/stubs/sim';
import { createStubTrack } from './core/stubs/track';
import { createStubUI, type HudData } from './core/stubs/ui';
import { asked, choicesAddress, handheld, PHONE, takeScreen } from './preview/device';
import { cannotRun, notLoaded } from './preview/message';
import { QUALITY } from './render/quality';
import {
  CAMERA_MOUNTS,
  type CameraRig,
  type FrameContext,
  GameAudio,
  GameMusic,
  GhostState,
  IgnitionState,
  InputSource,
  MusicState,
  SimEvent,
  Track,
  TrackGeometry,
  VehicleSim,
} from './core/types';

// The seams are duck-typed on purpose: a module whose API drifted must fall back, not fail to compile.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const isModule = (v: Any): string | null =>
  v && v.root && typeof v.update === 'function' ? null : 'not a SceneModule (needs root and update)';

const params = new URLSearchParams(location.search);
/**
 * The lobby for two drivers instead of the game for one: ?lobby=1, and not on a phone. `pnpm lobby` (tools/lobby), which
 * introduces the two by itself, starts with it. Its code is a file of its own that nobody else fetches.
 */
const tandem = !handheld && (import.meta.env.MODE === 'lobby' ? params.get('lobby') !== '0' : asked('lobby'));

/** Longest wait for one module once nothing arrives any more, ms. */
const PATIENCE = handheld ? PHONE.patience : 60000;

/**
 * Without sound and without the ghost the game is still the game, and another map gives way to the mountain. Any other
 * part that is missing ends the boot with a message and an offer to try again. Only ?play=1 shows the stand-ins.
 */
const SPARE = /^(audio|music|ghost|track-.*)$/;
insistOn((part) => !asked('play') && !SPARE.test(part));

/** What the loading line says while each stage runs. Plain words: a player reads this. */
const STAGE_TEXT: Record<string, string> = {
  track: 'CIRCUIT',
  sim: 'CAR',
  renderer: 'RENDERER',
  'scene modules': 'ROAD, SCENERY, CABIN, RAIN',
  post: 'CAMERA',
  audio: 'SOUND',
  game: 'GAME',
  ui: 'DISPLAY',
  'warm-up': 'WARMING UP',
  running: 'READY',
};
/** [stage name, time it began in ms since the page started]; the boot ends with a 'running' entry. */
const stageTimes: Array<[string, number]> = [];

/**
 * Where the boot is: window.__bootStage for automated checks, and the loading line in index.html
 * for the player. Awaiting it gives the browser one chance to paint, so the line is on screen
 * before a stage that blocks the main thread begins.
 */
const stage = async (name: string): Promise<void> => {
  const now = performance.now();
  stageTimes.push([name, now]);
  (window as Any).__bootStage = name + ' @' + Math.round(now) + 'ms';
  (window as Any).__bootReport = bootReport;
  const el = document.getElementById('boot-stage');
  if (el) el.textContent = STAGE_TEXT[name] ?? name.toUpperCase();
  await new Promise<void>((resolve) => {
    const done = (): void => resolve();
    requestAnimationFrame(done);
    setTimeout(done, 60); // a hidden tab gets no animation frames
  });
};

/** When the modules began that fetch the pictures, the last of the big downloads. */
let sceneAt = Infinity;
const progress = createProgress();
const telling = window.setInterval(() => {
  const el = document.getElementById('boot-net');
  if (!el) return window.clearInterval(telling);
  const text = progress(performance.now(), sceneAt);
  if (el.textContent !== text) el.textContent = text;
}, 250);

/** How long each stage took, for window.__bootTimes and one line in the console. */
const bootTimes = (): Record<string, number> => {
  const out: Record<string, number> = {};
  for (let i = 0; i + 1 < stageTimes.length; i++) out[stageTimes[i][0]] = Math.round(stageTimes[i + 1][1] - stageTimes[i][1]);
  out['script start'] = Math.round(stageTimes[0]?.[1] ?? 0);
  out.total = Math.round(stageTimes[stageTimes.length - 1]?.[1] ?? 0);
  return out;
};

/** Small on/off preferences kept between visits. */
const remembered = (key: string, fallback: boolean): boolean => {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
};
const remember = (key: string, on: boolean): void => {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* private browsing: not kept */
  }
};

async function boot(): Promise<void> {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui') as HTMLElement;
  const moduleStatus: Record<string, ModuleStatus> = {};

  // --- which map, which quality ------------------------------------------------------
  // ?map=<id> for one run, else the saved setting, else the mountain. Another map is made of its
  // own modules, src/track-<id> and src/world-<id>; when they are missing the game boots on the
  // mountain exactly as it always has. ?quality=low|medium|high is handed to every module; a
  // module without that switch ignores it.
  const text = (key: string): string => {
    try {
      return localStorage.getItem(key) ?? '';
    } catch {
      return '';
    }
  };
  /** The factory a map's module exports: factoryOf('city', 'Track') is createCityTrack. */
  const factoryOf = (id: string, what: 'Track' | 'World'): string => 'create' + id[0].toUpperCase() + id.slice(1) + what;
  let mapId = (params.get('map') ?? text('np.map') ?? '').toLowerCase().replace(/[^a-z0-9]/g, '') || DEFAULT_MAP;
  const wanted = (params.get('quality') ?? text('np.quality')).toLowerCase();
  const chosen: QualityLevel | undefined = (QUALITY_LEVELS as readonly string[]).includes(wanted) ? (wanted as QualityLevel) : undefined;
  const quality = chosen ?? (handheld ? PHONE.quality : undefined);
  const renderScale = handheld && !chosen ? PHONE.scale : QUALITY[quality ?? 'medium'].scale;
  const q = quality ? { quality } : {};

  // The renderer needs nothing from the other modules, and getting a WebGPU device takes a while
  // in another process: start it now and collect it at its own stage.
  const rendererReady = build<GameRenderer>(
    'render',
    (m) => m.createRenderer(canvas, { scale: renderScale, ...(handheld ? { maxPixelRatio: PHONE.pixelRatio } : {}), ...q }),
    () => createStubRenderer(canvas),
    (v) => needsFunctions(v, ['add', 'render', 'stats', 'setScale', 'warmup']),
    PATIENCE,
  );
  rendererReady.catch(() => {}); // Told when it is collected, if the boot gets that far.
  // Every script of this map, and of no other, ahead of the sounds and pictures: together they are half a megabyte.
  const own = mapId === DEFAULT_MAP ? '' : '-' + mapId;
  fetchScripts(['track' + own, 'sim', 'input', 'car', 'camera', 'lighting', 'road', 'world' + own, 'weather', 'ghost', 'audio', 'music', 'post', 'game', 'ui']);
  // The list of the pictures leads to more than half of the download. Asked for ahead of the sounds, it does not
  // wait behind them, and the loading line knows the total early. The scenery reports it if it is missing.
  import('./assets').then((m) => m.loadManifest()).catch(() => {});

  await stage('track');
  // --- track -----------------------------------------------------------------
  const trackCheck = (v: Track): string | null =>
    needsFunctions(v, ['sampleSurface', 'frameAt', 'toWorld', 'buildGeometry']) ?? (v.length > 0 ? null : 'length is not positive');
  let other: Track | null = null;
  /** A map that was asked for and could not be started: not offered again in the pause screen. */
  let brokenMap = '';
  if (mapId !== DEFAULT_MAP) {
    const name = 'track-' + mapId;
    const factory = factoryOf(mapId, 'Track');
    other = await build<Track | null>(name, (m) => (m[factory] ?? m.createTrack)(), () => null, (v) => (v ? trackCheck(v) : 'nothing'));
    if (other) {
      try {
        if (!other.buildGeometry().meshes?.length) throw new Error('buildGeometry returned no meshes');
      } catch (e) {
        demote(name, 'buildGeometry: ' + describeError(e));
        other = null;
      }
    }
    if (!other) {
      brokenMap = mapId;
      mapId = DEFAULT_MAP; // the report says why; the mountain takes over
    }
  }
  let track = other ?? (await build<Track>('track', (m) => m.createTrack(), () => createStubTrack(), trackCheck));
  const trackName = other ? 'track-' + mapId : 'track';
  let geometry: TrackGeometry;
  try {
    geometry = track.buildGeometry();
    if (!geometry.meshes?.length) throw new Error('buildGeometry returned no meshes');
  } catch (e) {
    demote(trackName, 'buildGeometry: ' + describeError(e));
    track = createStubTrack();
    geometry = track.buildGeometry();
  }

  await stage('sim');
  // --- sim ---------------------------------------------------------------------
  const simCheck = (v: VehicleSim): string | null =>
    needsFunctions(v, ['reset', 'step', 'drainEvents', 'getAssists', 'setAssists']) ?? (v.state && v.info ? null : 'no state or info');
  let sim = await build<VehicleSim>('sim', (m) => m.createVehicleSim(track), () => createStubSim(track), simCheck);
  try {
    // The restart is a rolling start, so StartPose.speed must be honoured.
    sim.reset({ s: track.gridS, d: 0, speed: 22 });
    const got = sim.state.speed;
    if (!(Math.abs(got - 22) < 1.5)) remark('sim', `reset ignores StartPose.speed (asked 22 m/s, got ${got.toFixed(1)})`);
    if (!Number.isFinite(sim.state.position[0] + sim.state.position[1] + sim.state.position[2])) throw new Error('position is not finite after reset');
    sim.reset({ s: track.gridS, d: 0 });
  } catch (e) {
    demote('sim', 'reset: ' + describeError(e));
    sim = createStubSim(track);
    sim.reset({ s: track.gridS, d: 0 });
  }

  // Sound needs only the car and the circuit: decoding the recordings and writing out the stereo's
  // notes run beside the renderer and the scene modules, and are collected at the audio stage.
  const audioReady = build<GameAudio>('audio', (m) => m.createAudio({ info: sim.info, track, props: geometry.props, map: mapId }), () => createStubAudio(), (v) => needsFunctions(v, ['resume', 'update', 'events', 'setVolume']));
  const musicReady = audioReady.then((a) =>
    build<GameMusic>(
      'music',
      // Each map has its own tape in the stereo; a music module without tapes ignores both.
      (m) => m.createMusic({ context: a.context, map: mapId, tape: MAP_TAPES[mapId] }),
      () => createStubMusic(a.context),
      (v) => needsFunctions(v, ['play', 'stop', 'next']),
    ),
  );

  // --- input, camera -------------------------------------------------------------
  const input = await build<InputSource>('input', (m) => m.createInput(window), () => createStubInput(window), (v) => needsFunctions(v, ['sample']));
  if (bootReport.input.status === 'real' && !input.drainEvents) remark('input', 'no drainEvents(): non-driving keys will not work');
  // The driver's eye belongs to the cabin: the camera rig is given the cabin's own number, so the
  // two cannot drift apart when either builder tunes the framing.
  const carExports = await importModule('car');
  const eye = Array.isArray(carExports?.DRIVER_EYE) ? carExports.DRIVER_EYE : null;
  // On an open yard the course does not lie ahead of the car. The driver's head and the rain on the road, which look
  // along it, get one that does: see src/track-yard/surroundings.ts. Every other map has no such thing.
  const around: Any = (track as Any).surroundings?.(sim.state) ?? null;
  const camera = await build<CameraRig>(
    'camera',
    (m) => m.createCameraRig(sim.info, around?.camera ?? track, { ...(eye ? { eye } : {}), ...(carExports?.DASHCAM_MOUNT ? { dash: carExports.DASHCAM_MOUNT } : {}) }),
    () => createStubCameraRig(sim.info),
    (v) => needsFunctions(v, ['update']),
  );
  if (bootReport.camera.status === 'real') remark('camera', eye ? 'eye from the cabin module' : 'cabin has no DRIVER_EYE: camera uses its own eye position');

  await stage('renderer');
  // --- renderer (started at the top of the boot) -----------------------------------
  const renderer = await rendererReady;
  const realRenderer = bootReport.render.status === 'real';
  const r = renderer as Any;
  // The sky map is far too bright for night at 1 (textures report): start very low.
  if (r.scene && 'environmentIntensity' in r.scene) r.scene.environmentIntensity = 0.02;

  // The maps the pause screen may offer: those whose own modules load. Asked beside the slow stage below.
  // A phone loads the map it shows and no other.
  const mapsReady = Promise.all(
    (handheld ? [mapId] : [...MAP_IDS, ...PRACTICE_MAP_IDS]).map(async (id) => {
      const usable =
        id === mapId ||
        id === DEFAULT_MAP ||
        (id !== brokenMap && (await canLoad('track-' + id, [factoryOf(id, 'Track'), 'createTrack'])) && (await canLoad('world-' + id, [factoryOf(id, 'World'), 'createWorld'])));
      return usable ? [{ id, name: MAP_NAMES[id] ?? id }] : [];
    }),
  ).then((found) => found.flat());

  await stage('scene modules');
  sceneAt = performance.now();
  // --- drawable modules, built side by side -----------------------------------------
  const [lighting, road, world, car, weather, ghostModule] = await Promise.all([
    build<SceneModule>('lighting', (m) => m.createLighting({ track, geometry, info: sim.info, map: mapId, ...q }), () => createStubLighting(), isModule, PATIENCE),
    build<SceneModule>('road', (m) => m.createRoad({ track, geometry, map: mapId, ...q }), () => createStubSurfaces(geometry, 'road'), isModule, PATIENCE),
    // The scenery belongs to the map: src/world for the mountain, src/world-<id> for another map.
    mapId === DEFAULT_MAP
      ? build<SceneModule>('world', (m) => m.createWorld({ track, geometry, ...q }), () => createStubSurfaces(geometry, 'world'), isModule, PATIENCE)
      : build<SceneModule>(
          'world-' + mapId,
          (m) => (m[factoryOf(mapId, 'World')] ?? m.createWorld)({ track, geometry, map: mapId, ...q }),
          () => createStubSurfaces(geometry, 'world'),
          isModule,
          PATIENCE,
        ),
    build<SceneModule>('car', (m) => m.createCabin({ info: sim.info, track, ...q }), () => createStubCabin(sim.info), isModule, PATIENCE),
    build<Any>(
      'weather',
      (m) => m.createWeather({ track: around?.weather ?? track, nodes: realRenderer ? r.nodes : null, map: mapId, ...q }),
      () => ({ module: createNoopModule('weather') }),
      (v) => isModule(v.module ?? v),
      PATIENCE,
    ),
    build<SceneModule>('ghost', (m) => (m.createGhost ?? m.default)({ track, info: sim.info }), () => createNoopModule('ghost'), isModule),
  ]);
  const weatherModule: SceneModule = weather.module ?? weather;
  // A surface whose picture is missing gets a plain one. The part is real, but it is not what the game looks like.
  const noPicture = net.lost.find((file) => file.includes('/textures/'));
  if (noPicture && !asked('play')) throw new PartMissing('pictures', noPicture);

  const modules: SceneModule[] = [];
  const names: string[] = [];
  const addModule = (name: string, mod: SceneModule, install?: () => void): void => {
    try {
      if (install) install();
      else renderer.add(mod);
      modules.push(mod);
      names.push(name);
    } catch (e) {
      demote(name, 'add to scene: ' + describeError(e));
      console.error(`[boot] ${name}: could not be added to the scene`, e);
    }
  };
  addModule('lighting', lighting);
  addModule('road', road);
  addModule('world', world);
  addModule('car', car);
  addModule('weather', weatherModule, typeof weather.install === 'function' && realRenderer ? () => weather.install(renderer) : undefined);
  addModule('ghost', ghostModule);

  await stage('post');
  // --- post effects (only with the real renderer) --------------------------------------
  let effects: Any = null;
  if (realRenderer && typeof r.setEffects === 'function') {
    effects = await build<Any>(
      'post',
      (m) => {
        const fx = m.createBodycamEffects(quality === 'low' ? { motionTaps: QUALITY.low.blurTaps } : undefined);
        r.setEffects(fx.build);
        return fx;
      },
      () => null,
    );
  } else {
    await importModule('post');
    bootReport.post = { status: bootReport.post?.status === 'failed' ? 'failed' : 'stub', note: bootReport.post?.status === 'failed' ? bootReport.post.note : 'waits for the real renderer', ms: 0 };
  }

  await stage('audio');
  // --- audio and the car stereo (both started right after the sim) --------------------------
  const audio = await audioReady;
  const music = await musicReady;
  try {
    if (music.output) {
      if (audio.connectMusic) audio.connectMusic(music.output);
      else if (audio.context) {
        music.output.connect(audio.context.destination);
        if (bootReport.music.status === 'real') remark('music', 'audio has no connectMusic(): stereo goes straight to the speakers');
      }
    }
  } catch (e) {
    remark('music', 'connect: ' + describeError(e));
  }
  // Stereo on or off is remembered between visits; ?music=0 switches it off for one run only.
  let musicOn = params.get('music') === '0' ? false : remembered('np.music', true);
  let started = false;
  const setMusic = (on: boolean): void => {
    musicOn = on;
    if (params.get('music') !== '0') remember('np.music', on);
    if (!started) return;
    try {
      if (on) music.play();
      else music.stop();
    } catch (e) {
      console.error('[music]', e);
    }
  };
  /** Runs inside the key press that starts the game: browsers only allow sound after one. */
  const onStart = (): void => {
    if (started) return;
    started = true;
    void Promise.resolve(audio.resume()).catch((e) => console.error('[audio] resume', e));
    setMusic(musicOn);
  };

  await stage('game');
  // --- the game loop ---------------------------------------------------------------------------
  statusMap(moduleStatus);
  const gameMod = await importModule('game');
  let game: Any = null;
  let realGame = false;
  if (gameMod) {
    try {
      // ?cap=<frames a second> changes the frame cap (default 72); ?cap=0 removes it, so a benchmark
      // can measure headroom. The simulation is stepped at 120 Hz whatever the cap is.
      const capParam = params.get('cap');
      const cap = capParam === null ? NaN : Number(capParam);
      const maxFps = cap === 0 ? Infinity : cap > 0 ? cap : undefined;
      // `map` keeps best laps, ghosts and targets apart per map.
      game = gameMod.createGame({ settings: { renderScale }, track, sim, input, camera, audio, canvas, geometry, renderer, modules, music, moduleStatus, map: mapId, ...q, ...(maxFps ? { maxFps } : {}),
        ...(tandem ? { storage: null, window: null } : {}) });
      const complaint = needsFunctions(game, ['onFrame', 'onEvent', 'run', 'start', 'stats']);
      if (complaint) throw new Error(complaint);
      realGame = true;
      bootReport.game = { status: 'real', note: '', ms: 0 };
    } catch (e) {
      bootReport.game = { status: 'failed', note: describeError(e), ms: 0 };
      console.error('[boot] game: factory failed', e);
      game = null;
    }
  }
  insist('game');
  if (!game) game = createStubGame({ canvas, track, geometry, sim, input, camera, renderer, modules, audio, music, moduleStatus });

  // --- one drawFrame for both loops ----------------------------------------------------------------
  const headlights = createHeadlightState();
  const ghost: GhostState = { visible: false, pose: { position: [0, 0, 0], orientation: [0, 0, 0, 1] }, brake: 0 };
  let ghostOn = remembered('np.ghost', true);
  const errors = modules.map(() => 0);
  let renderErrors = 0;
  const running: IgnitionState = { state: 'running', time: 1e6 };
  const musicState: MusicState = { playing: false, track: -1, count: 0 };
  let frameNo = 0;
  let hornFromInput = false;
  let hornSent = false;
  let mountIndex = 0;
  const refreshTrack = (): void => {
    try {
      const tracks = music.tracks ?? [];
      musicState.count = tracks.length;
      musicState.track = tracks.indexOf(music.current);
    } catch {
      musicState.track = -1;
    }
  };
  refreshTrack();
  const drawFrame = (frame: FrameContext, simEvents: readonly SimEvent[]): void => {
    // The game fills frame.ignition during the opening sequence; without it the engine is simply running.
    if (!frame.ignition) frame.ignition = running;
    computeHeadlights(frame.pose, sim.info, headlights, frame.ignition);
    frame.headlights = headlights;
    if (frame.horn === undefined || frame.horn === hornFromInput) {
      hornFromInput = started && !!input.held?.('horn');
      frame.horn = hornFromInput;
    }
    if ((frameNo++ & 31) === 0) refreshTrack(); // the stereo moves to the next track by itself
    // The stereo's filter opens a little with speed (0 parked .. 1 at about 160 km/h): subtle by design.
    if ((frameNo & 7) === 0 && music.setOpen) {
      const open = Math.abs(frame.vehicle.speed) / 44;
      music.setOpen(open > 1 ? 1 : open);
    }
    musicState.playing = started && musicOn;
    frame.music = musicState;
    if (!frame.ghost) {
      // The game module may fill frame.ghost itself (with the brake amount); otherwise ask it for the pose.
      ghost.visible = ghostOn && typeof game.bestPoseNow === 'function' ? !!game.bestPoseNow(ghost.pose) : false;
      frame.ghost = ghost;
    } else if (!ghostOn) {
      frame.ghost.visible = false;
    }
    for (let i = 0; i < modules.length; i++) {
      if (errors[i] >= 3) continue;
      try {
        modules[i].update(around && names[i] === 'weather' ? around.frame(frame) : frame);
        errors[i] = 0;
      } catch (e) {
        if (++errors[i] === 3) {
          demote(names[i], 'update keeps throwing: ' + describeError(e));
          console.error(`[frame] ${names[i]} disabled`, e);
        }
      }
    }
    if (effects) {
      try {
        effects.update(frame);
      } catch (e) {
        demote('post', 'update: ' + describeError(e));
        effects = null;
      }
    }
    if (renderErrors < 5) {
      try {
        renderer.render(frame);
        renderErrors = 0;
      } catch (e) {
        if (++renderErrors === 5) demote('render', 'render keeps throwing: ' + describeError(e));
        console.error('[frame] render', e);
      }
    }
    try {
      // The horn reaches audio through frame.horn; setHorn() is called as well if the module prefers it.
      if (audio.setHorn && !!frame.horn !== hornSent) {
        hornSent = !!frame.horn;
        audio.setHorn(hornSent);
      }
      if (simEvents.length) audio.events(simEvents as SimEvent[]);
      audio.update(frame);
    } catch (e) {
      console.error('[frame] audio', e);
    }
    if (frame.ghost === ghost) frame.ghost = undefined; // ours: ask again next frame
  };
  game.onFrame(drawFrame);

  // --- things that happen, from either loop -------------------------------------------------------
  /** A restart or respawn is a cut in the footage: drop every kind of history. */
  const onCut = (): void => {
    try {
      r.cut?.();
      weather.reset?.();
      if (typeof effects?.cut === 'function') effects.cut();
      else effects?.settle?.();
    } catch (e) {
      console.error('[cut]', e);
    }
  };
  const onAction = (action: string): void => {
    switch (action) {
      case 'toggleMusic':
        setMusic(!musicOn);
        break;
      case 'nextTrack':
        try {
          music.next();
        } catch (e) {
          console.error('[music]', e);
        }
        refreshTrack();
        break;
      case 'toggleHighBeam':
        headlights.highBeam = headlights.highBeam > 0.5 ? 0 : 1;
        break;
      case 'toggleGhost':
        ghostOn = !ghostOn;
        remember('np.ghost', ghostOn);
        break;
      case 'camera':
        // Key C: next camera mount. A change of viewpoint is a cut in the footage. The real game
        // module switches the mount itself (and emits its own cut), so only the stand-in loop needs this.
        if (!realGame && camera.setMount) {
          mountIndex = (mountIndex + 1) % CAMERA_MOUNTS.length;
          camera.setMount(CAMERA_MOUNTS[mountIndex]);
          onCut();
        }
        break;
      case 'respawn':
        // Only reaches here if the game module does not carry it out itself.
        if (realGame && typeof game.jumpTo === 'function') {
          const sector = game.lap?.sector ?? 0;
          const s = sector > 0 ? track.sectorS[sector - 1] : track.startS;
          game.jumpTo(s - 3, 20);
        }
        break;
      default:
        break;
    }
  };
  const subscribe = realGame ? game.onEvent.bind(game) : game.on.bind(game);
  subscribe((e: Any) => {
    if (e.type === 'action') {
      onAction(e.action);
      return;
    }
    // Splits, lap results and the ignition sequence have sounds.
    try {
      if (audio.gameEvent) audio.gameEvent(e);
      else if (audio.beep) {
        // Tone names are the audio module's own (src/audio/tones.ts): 'split', 'close', 'best'.
        if (e.type === 'split') audio.beep('split');
        else if (e.type === 'lapEnd') {
          // The lap's rating decides the tone: a best lap and a close one are heard, any other is silent.
          const rating = e.result?.rating ?? (e.result?.isBest ? 'best' : 'other');
          if (rating === 'best') audio.beep('best');
          else if (rating === 'close') audio.beep('close');
        }
      }
      // A pause mutes the car and the world and leaves the stereo playing, if the audio module can.
      if (e.type === 'pause') (audio as Any).setPaused?.(true);
      else if (e.type === 'resume') (audio as Any).setPaused?.(false);
    } catch (err) {
      console.error('[audio] game event', err);
    }
    if (e.type === 'cut' || (!realGame && e.type === 'reset')) onCut();
    // The camera starts recording once the engine runs: let the exposure settle on the lit scene.
    else if (e.type === 'record' || (e.type === 'ignition' && e.state === 'running')) effects?.settle?.();
  });

  await stage('ui');
  /** The car driving itself, lap after lap: see src/game/attract.ts. */
  const demo = !tandem && realGame && !PRACTICE_MAP_IDS.includes(mapId) && typeof gameMod?.createDemo === 'function' ? gameMod.createDemo(game, mapId) : null;
  // How much the picture looks like tape, 0 to 1. The interface keeps the player's choice; without
  // the parameter in the post module there is no such setting.
  const tapeLook = typeof effects?.params?.look === 'number'
    ? { get: (): number => effects.params.look, set: (v: number): void => { effects.params.look = v; } }
    : undefined;
  /** What createUI returned (it can show the benchmark panel); null with the stand-in overlay. */
  let ui: Any = null;
  // --- interface -------------------------------------------------------------------------------------
  const readHud = (): HudData => {
    const v = sim.state;
    if (realGame) {
      return { speedKmh: Math.abs(v.speed) * 3.6, gear: v.gear, rpm: v.engine.rpm, lap: game.lap.number, lapTime: game.lap.phase === 'waiting' ? null : game.lap.time, delta: game.lap.delta, last: game.lastLap?.time ?? null, best: game.best.lap };
    }
    const race = game.race;
    return { speedKmh: Math.abs(v.speed) * 3.6, gear: v.gear, rpm: v.engine.rpm, lap: race.lap, lapTime: race.lap ? race.lapTime : null, delta: race.delta, last: race.lastLap?.time ?? null, best: race.bestLap?.time ?? null, note: race.wrongWay ? 'WRONG WAY' : '' };
  };
  const stubUi = (): void =>
    createStubUI(uiRoot, readHud, () => {
      onStart();
      game.start();
    });
  if (tandem) {
    if (!realGame || !realRenderer || brokenMap || [trackName, 'sim', 'input', 'camera', 'car', 'road', mapId === DEFAULT_MAP ? 'world' : 'world-' + mapId]
      .some(name => bootReport[name]?.status !== 'real')) throw new Error('Tandem requires the selected map and the full driving modules.');
    const { createLobby } = await import('./lobby/play');
    ui = createLobby({ root: uiRoot, game, input, camera, renderer, map: mapId, onStart, onAction, onCut, drawFrame, look: tapeLook });
    bootReport.ui = { status: 'real', ms: 0, note: 'Private tandem lobby' };
  } else if (realGame) {
    const level = (get: () => number, set: (v: number) => void): { get(): number; set(v: number): void } => ({ get, set });
    let volume = 0.8;
    let musicVolume = 0.5;
    let scale = renderScale;
    const choices = choicesAddress();
    const hooks = {
      onStart,
      volume: level(() => volume, (v) => {
        volume = v;
        audio.setVolume(v);
      }),
      music: {
        get on(): boolean {
          return musicOn;
        },
        setOn: setMusic,
        next: () => music.next(),
        get trackName(): string {
          // The pause screen writes this under the music: the place to say why the car sounds wrong, too.
          if (bootReport.audio.status !== 'real') return 'Sound did not load';
          if ((audio as Any).standIns?.includes('engine')) return 'Engine sound missing';
          if (bootReport.music.status !== 'real') return 'Did not load';
          const c = music.current as Any;
          return c ? String(c.name ?? c.title ?? c) : '';
        },
        volume: level(() => musicVolume, (v) => {
          musicVolume = v;
          audio.setMusicVolume?.(v);
        }),
      },
      renderScale: {
        ...level(() => scale, (v) => {
          scale = v;
          renderer.setScale(v);
        }),
        min: 0.5,
        max: 1,
      },
      input,
      // Which map is running. Choosing another saves it and reloads the page: a map is a different
      // set of modules, so it cannot be swapped under a running game.
      map: {
        id: mapId,
        list: await mapsReady,
        set(id: string): void {
          try {
            localStorage.setItem('np.map', id);
          } catch {
            /* not kept */
          }
          const next = new URL(location.href);
          next.searchParams.delete('map');
          location.assign(next.toString());
        },
      },
      // Low, medium or high, or undefined when the player has not chosen. Saved, applied on the next start.
      quality: {
        level: quality,
        levels: QUALITY_LEVELS,
        set(level: QualityLevel): void {
          try {
            localStorage.setItem('np.quality', level);
          } catch {
            /* not kept */
          }
        },
      },
      look: tapeLook,
      demo: demo && {
        get on(): boolean {
          return demo.on;
        },
        get silent(): boolean {
          return !!audio.context && audio.context.state !== 'running';
        },
        start(): void {
          onStart();
          void demo.start();
        },
        stop: () => demo.stop(),
        ...(choices ? { back: () => location.replace(choices) } : {}),
      },
      // Two drivers: the page starts again as the lobby (src/lobby), on the same course. Not on a phone.
      lobby: handheld ? undefined : {
        open(): void {
          const next = new URL(import.meta.env.BASE_URL, location.href);
          next.searchParams.set('lobby', '1');
          next.searchParams.set('map', mapId);
          for (const kept of ['quality', 'cap', 'report']) if (params.has(kept)) next.searchParams.set(kept, params.get(kept)!);
          location.assign(next);
        },
      },
      /** Where the game's source can be read. For the credits. */
      sourceUrl: SOURCE_URL,
      /** Where a player can report on the game. For the credits and the pause screen. */
      feedbackUrl: FEEDBACK_URL,
    };
    const built = await build<Any>(
      'ui',
      (m) => m.createUI(uiRoot, game, hooks) ?? true,
      () => {
        stubUi();
        return true;
      },
    );
    if (built && typeof built === 'object') ui = built;
  } else {
    await importModule('ui');
    bootReport.ui = { status: bootReport.ui?.status === 'failed' ? 'failed' : 'stub', note: bootReport.ui?.status === 'failed' ? bootReport.ui.note : 'the real interface needs the real game module', ms: 0 };
    stubUi();
  }

  await stage('warm-up');
  insist(); // A part may have failed after it was built.
  // --- warm up, then run -----------------------------------------------------------------------------
  statusMap(moduleStatus);
  try {
    computeHeadlights(game.frame.pose, sim.info, headlights);
    game.frame.headlights = headlights;
    for (const mod of modules) {
      try {
        mod.update(game.frame);
      } catch {
        /* the frame loop reports it */
      }
    }
    await Promise.race([
      realRenderer ? r.warmup(game.frame) : renderer.warmup(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('warm-up took longer than 90 s')), 90000)),
    ]);
  } catch (e) {
    remark('render', 'warm-up: ' + describeError(e));
    console.error('[boot] warm-up', e);
  }
  if (!realRenderer) {
    const fit = (): void => renderer.resize(window.innerWidth, window.innerHeight);
    window.addEventListener('resize', fit);
    fit();
  }

  const w = window as Any;
  const hookFactory = realGame && typeof gameMod?.createHook === 'function' ? gameMod.createHook : null;
  w.__game = hookFactory ? hookFactory(game) : game;
  // `ui` is what createUI returned: a benchmark hands its numbers to it (see tools/harness).
  w.__boot = { report: bootReport, track, sim, input, camera, renderer, modules, names, audio, music, game, effects, weather, ui, map: mapId, quality: quality ?? null };
  w.__ui = ui;
  statusMap(moduleStatus);

  // The module list covers the top right of the picture: it starts closed (F2 opens it) and opens by
  // itself only for a developer (?play=1), when a module failed or fell back to a stand-in.
  const allReal = Object.values(bootReport).every((e) => e.status === 'real');
  if (params.get('report') !== '0') showBootReport(document.body, allReal || handheld || !asked('play'));

  // A stray Ctrl+W with a finger resting on Left Ctrl must not close the tab mid-lap. Ask only
  // while the player is actually driving: not in standby, not paused, not under automation.
  const automated = params.has('autostart') || params.has('autopilot');
  const isDriving = (): boolean => {
    if (tandem) return false;
    if (automated || !started) return false;
    if (demo?.on) return false;
    if (realGame) return game.phase === 'driving' && !game.paused && (game.ignition?.state ?? 'running') === 'running';
    return game.race.phase === 'driving';
  };
  window.addEventListener('beforeunload', (ev) => {
    if (!isDriving()) return;
    ev.preventDefault();
    ev.returnValue = '';
  });

  await stage('running');
  // The boot is over: take the loading line away, let the interface show, and say where the time went.
  document.getElementById('boot-line')?.remove();
  uiRoot.classList.remove('booting');
  const times = bootTimes();
  w.__bootTimes = { stages: times, modules: Object.fromEntries(Object.entries(bootReport).map(([k, v]) => [k, Math.round(v.ms)])) };
  console.info('[boot] ' + Object.entries(times).map(([k, v]) => `${k} ${v} ms`).join(', '));
  if (tandem) ui.run();
  else if (realGame) game.run();
  else game.start();
  if (params.has('autostart') && !tandem) {
    onStart();
    game.start();
  }
  if (params.has('autopilot') && !tandem) game.setAutopilot(true);
  if (asked('demo') && demo) {
    onStart();
    await demo.start();
  }

  // Whatever started without a tap or a key has no sound yet: the first one brings it. The same
  // tap gives a phone's whole screen to a demo that was opened by its address.
  const touched = (e: Event): void => {
    if (started && audio.context && audio.context.state !== 'running') void Promise.resolve(audio.resume()).catch(() => {});
    if (handheld && demo?.on && !(e.target as Element).closest?.('.np-watch')) void takeScreen();
  };
  for (const type of ['pointerup', 'touchend', 'keydown']) window.addEventListener(type, touched, { capture: true, passive: true });

  // A phone that runs out of memory takes the graphics device away: say so instead of a frozen picture.
  if (handheld && realRenderer) {
    void (r.renderer?.backend?.device as GPUDevice | undefined)?.lost.then((info) => {
      if (info.reason !== 'destroyed') void cannotRun('The graphics device was lost: ' + info.message);
    });
  }
}

boot().catch((e) => {
  console.error('[boot] fatal', e);
  if (!(e instanceof PartMissing)) return cannotRun(describeError(e));
  // The renderer arrived and did not work: that is the device, not the connection.
  if (e.part === 'render' && !e.why.startsWith('import:')) return cannotRun(e.why);
  return notLoaded(e.message);
});
