// These three for the sake of the build alone. The lobby shares parts of the car, the game and the interface with the game
// for one. Asking for the whole of each keeps them in the files they are in anyway; otherwise the shared parts move to
// files of their own, which somebody who never opens the lobby would have to fetch too. See tools/lobby/build-check.mjs.
import '../car';
import '../game';
import '../ui';
import { Quaternion, Vector3 } from 'three/webgpu';
import type { GameRenderer } from '../core/scene';
import { CAMERA_MOUNTS, SIM_HZ, type CameraRig, type FrameContext, type InputSource, type SimEvent } from '../core/types';
import type { Game } from '../game/api';
import { driveOf, POWER } from '../game/car';
import { Environment } from '../game/env';
import { FixedClock } from '../game/loop';
import { copyPose } from '../game/maths';
import { copyControls, newControls } from '../game/recording';
import { versionKeys } from '../game/records';
import { createVehicleSim, DEFAULT_ASSISTS } from '../sim';
import { padOf } from '../ui/pad';
import { createSettings } from '../ui/settings';
import { createStore } from '../ui/store';
import { VEHICLE_CHECKPOINT_VERSION } from '../sim/checkpoint';
import { Drive } from './drive';
import { menu, type Choice } from './menu';
import { createOpponent } from './opponent';
import { PROTOCOL } from './packets';
import { Room } from './room';
import { lobbyService } from './service';

interface LobbyOptions {
  root: HTMLElement;
  game: Game;
  input: InputSource;
  camera: CameraRig;
  renderer: GameRenderer;
  map: string;
  drawFrame(frame: FrameContext, events: readonly SimEvent[]): void;
  onStart(): void;
  onCut(): void;
  onAction(action: string): void;
  /** How much the picture looks like tape, as for the interface of the game for one. */
  look?: { get(): number; set(value: number): void };
}

/**
 * Calls once a second, also in a page that has been out of sight for long: there the browser lets the page's own timers
 * run only once a minute, but not those of a worker. Without it a waiting host only has less time to come back.
 */
function heartbeat(call: () => void): Worker | undefined {
  try {
    const address = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 1000)'], { type: 'text/javascript' }));
    const worker = new Worker(address);
    URL.revokeObjectURL(address);
    worker.onmessage = call;
    return worker;
  } catch {
    return undefined;
  }
}

/** Reuse the game's modules and camera. The solo timer, records, replays and pause loop stay idle. */
export function createLobby(options: LobbyOptions) {
  const { game, input, camera, renderer, root, map, onCut } = options;
  const { sim, track, frame } = game;
  const keys = versionKeys(track, createVehicleSim(track));
  const env = new Environment(track);
  const clock = new FixedClock();
  const opponent = createOpponent(sim.info);
  const inside = new Vector3(), rotation = new Quaternion();
  const actions: { type: string }[] = [];
  const idle = newControls();
  // The volume, the view and the rest are what the player has chosen for driving alone. So is the car, to begin with.
  createSettings(game, createStore(undefined), { look: options.look });
  const { assists } = game.settings;
  const pad = menu(root, { map, drive: driveOf(assists), auto: assists.autoShift, pad: padOf(input), enter: start, leave: how => room?.leave(how) });
  const title = document.title;
  const cap = Number(new URLSearchParams(location.search).get('cap') ?? 72);
  const frameMs = cap === 0 ? 0 : 1000 / (cap > 0 ? cap : 72);
  let drive: Drive | undefined, room: Room | undefined;
  let timer = 0, beat: Worker | undefined, job = 0, mount = 0, last = 0, drawn = 0, lastHud = 0;
  let reset = false;
  renderer.scene.add(opponent.root);
  frame.env = env.state;

  function start(choice: Choice) {
    if (room) return;
    const { auto, code, drive: mode } = choice;
    const settings = { ...DEFAULT_ASSISTS, drive: mode, autoShift: auto };
    const match = [import.meta.env.VITE_LOBBY_BUILD, PROTOCOL, VEHICLE_CHECKPOINT_VERSION,
      map, track.id, keys[mode], mode, auto, POWER.standard].join('/');
    options.onStart();
    input.clearPending?.();
    frame.ignition = { state: 'running', time: 0 };
    frame.drive = mode;
    drive = new Drive(track, sim, settings, code ? 'guest' : 'host');
    const joining = room = new Room(drive, end, lobbyService());
    reset = false;
    clock.reset();
    clock.dropped = 0;
    // Paint the connection message before the browser initializes its first data channel.
    requestAnimationFrame(() => setTimeout(async () => {
      if (room !== joining) return;
      await joining.enter(match, code);
      if (room !== joining) return;
      last = performance.now();
      timer = window.setInterval(pulse, 1000 / SIM_HZ);
      beat = heartbeat(() => { if (document.hidden) pulse(); });
    }, 0));
  }

  function end(message: string, code?: string) {
    clearInterval(timer);
    timer = 0;
    beat?.terminate();
    beat = undefined;
    document.title = title;
    room = drive = undefined;
    opponent.update(null);
    input.clearPending?.();
    copyControls(idle, frame.controls);
    frame.ignition = { state: 'standby', time: 0 };
    sim.reset({ s: track.gridS, d: 0 });
    camera.reset?.();
    onCut();
    pad.exit(message, code);
  }

  function commands() {
    input.drainEvents?.(actions);
    for (const { type } of actions) {
      if (type === 'pause') {
        pad.toggle();
        input.clearPending?.();
      } else if (pad.driving) {
        if (type === 'respawn' || type === 'restartLap' || type === 'restart') reset = true;
        else if (type === 'camera') {
          mount = (mount + 1) % CAMERA_MOUNTS.length;
          camera.setMount?.(CAMERA_MOUNTS[mount]);
          onCut();
        } else if (type !== 'toggleGhost') options.onAction(type);
      }
    }
    actions.length = 0;
  }

  // Advance the two seats from the same fixed clock even if drawing is capped or the room menu is open.
  function pulse() {
    if (!room || !drive) return;
    const now = performance.now();
    const elapsed = (now - last) / 1000;
    last = now;
    // A host whose invitation is still on its way may be in another window with it. Otherwise a page out of sight
    // stands still and renews nothing: whoever is still there takes over.
    if (document.hidden && !room.waiting) return;
    try {
      room.pump(now);
      if (!room) return;
      // The tab is all that a host in another window can see of the game.
      const call = document.hidden && room.status().paired ? 'Your friend is here · ' + title : title;
      if (document.title !== call) document.title = call;
      if (document.hidden) return;
      commands();
      if (!room.active) {
        reset = false;
        return;
      }
      const ticks = clock.advance(elapsed);
      for (let i = 0; i < ticks; i++) {
        const driving = pad.driving && drive.playable;
        const controls = input.sample();
        drive.step(driving ? controls : idle, driving && reset);
        reset = false;
      }
      // Hidden or badly delayed draws must never create an unbounded effects backlog.
      if (drive.events.length > 64) drive.events.length = 64;
    } catch (error) {
      console.error('[lobby] simulation stopped', error);
      room?.stop('The game had to end this drive because of an error. Join again, or create a new room.', true);
    }
  }

  function draw(now: number) {
    job = requestAnimationFrame(draw);
    if (!timer) {
      // Outside a room nobody else asks the controller. What it is meant for there is the menu's business.
      input.drainEvents?.(actions);
      actions.length = 0;
    }
    pad.frame(now);
    const elapsed = now - drawn;
    if (drawn && elapsed < (drive ? frameMs - 2 : 100)) return;
    drawn = now;
    const dt = frame.dt = Math.max(0.001, Math.min(0.1, elapsed / 1000));
    if (drive) {
      if (drive.cut) {
        camera.reset?.();
        onCut();
        drive.cut = false;
      }
      drive.present(clock.alpha, dt, frame.pose);
      copyControls(drive.controls, frame.controls);
    } else copyPose(sim.state, frame.pose);
    if (frame.ignition) frame.ignition.time += dt;
    env.update(game.settings, sim.state.s, dt, !!drive);
    camera.update(sim.state, frame.pose, frame.controls, dt, frame.camera, frame.drive);
    frame.camera.mount = CAMERA_MOUNTS[mount];

    // Non-contact cars can pass through one another. Keep the camera out of the other cabin.
    let other = drive?.opponent(now) ?? null;
    if (other) {
      const [x, y, z] = other.position;
      const [w, h, d] = sim.info.bodyHalfExtents;
      const [cx, cy, cz] = frame.camera.position;
      inside.set(cx - x, cy - y, cz - z);
      inside.applyQuaternion(rotation.set(...other.orientation).invert());
      if (Math.abs(inside.x) < w + 0.25 && Math.abs(inside.y) < h + 0.5 && Math.abs(inside.z) < d + 0.3) other = null;
    }
    opponent.update(other);
    options.drawFrame(frame, drive?.events ?? []);
    if (drive) drive.events.length = 0;
    if (room && drive && now - lastHud >= 90) {
      lastHud = now;
      const s = drive.stats();
      const status = room.status();
      const label = status.role === 'guest' ? s.pending + ' pending inputs' : s.missing + ' missing inputs';
      pad.update(status, sim.state.speed * 3.6, sim.state.gear, label);
    }
  }

  function run() {
    window.addEventListener('pagehide', () => {
      room?.stop('You left the room.');
      cancelAnimationFrame(job);
    });
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) job = requestAnimationFrame(draw);
    });
    job = requestAnimationFrame(draw);
  }

  return {
    run,
    // Observable through the existing __ui test hook. Never publish room tokens or connection descriptions.
    stats: () => ({ ...room?.status(), ...drive?.stats(), active: !!room?.active, opponent: opponent.root.visible, dropped: clock.dropped }),
  };
}
