/**
 * demos/ui.html
 *   ?view=start | drive | split | lap | sectors | practice | drift | linked | kept | lost | pause | gold | credits | bench
 *   ?car=realistic  ?gears=manual  as if chosen on the last visit; the lap targets are there only with the first
 *   ?scene=night | tunnel | lamp
 *   ?hold      the clock stands still, for pictures
 *   ?maps      two maps to choose from (choosing only notes it)
 *   ?look      the tape look slider (blurs the painted backdrop a little)
 *   ?source=https://...  an address for the credits
 *   ?feedback=https://...  an address for the credits and the pause screen
 * The real input module listens too, so keys and controllers can be checked here.
 */
import { createInput, type InputEvent } from '../input';
import { createDemoGame } from './demo-game';
import { paintScene, type SceneName } from './demo-scene';
import { createUI } from './index';

const query = new URLSearchParams(location.search);
const view = query.get('view') ?? 'start';
paintScene(document.querySelector('canvas')!, (query.get('scene') ?? 'night') as SceneName);

const TRACKS = ['Wet Sodium', 'Tunnel Phase'];
let track = 0;
let musicOn = false;
let chosenMap = '';
let tapeLook = 1;
const input = createInput(window);
const game = createDemoGame();
const ui = createUI(document.body, game, {
  onStart: () => void (musicOn = true),
  music: {
    get on() { return musicOn; },
    get trackName() { return TRACKS[track]!; },
  },
  input,
  ...(query.has('maps') && {
    map: {
      id: 'mountain',
      list: [{ id: 'mountain', name: 'Mountain pass' }, { id: 'city', name: 'City' }],
      set: (id: string) => void (chosenMap = id),
    },
  }),
  ...(query.has('look') && {
    look: {
      get: () => tapeLook,
      set(value: number) {
        tapeLook = value;
        document.querySelector('canvas')!.style.filter = `blur(${value * 3}px)`;
      },
    },
  }),
  ...((query.has('car') || query.has('gears')) && {
    storage: { getItem: () => JSON.stringify({ driveMode: query.get('car'), gearMode: query.get('gears') }), setItem() {} },
  }),
  sourceUrl: query.get('source') ?? '',
  feedbackUrl: query.get('feedback') ?? '',
});

// Sent to the body, like a real key: capture listeners on the window then run first.
const press = (code: string) =>
  document.body.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
if (view !== 'start') {
  press('Enter');
  if (view === 'split') game.seek(3, 93.95);
  else if (view === 'lap') game.seek(3, 0.3);
  else if (view === 'sectors') game.seek(4, 4.3);
  else if (view === 'gold') game.seek(6, 30);
  else if (view === 'drift') game.seek(2, 6.5);
  else if (view === 'linked') game.seek(2, 11);
  else if (view === 'kept') game.seek(2, 8.02);
  else if (view === 'lost') game.seek(2, 23.55);
  else game.seek(3, 61.3);
  if (view === 'practice') game.respawn();
  if (view === 'pause' || view === 'gold' || view === 'credits') press('Escape');
  if (view === 'credits') document.querySelector<HTMLElement>('[aria-label="Credits"]')!.click();
  if (view === 'bench') {
    ui.showBenchmark({
      gpu: 'NVIDIA GeForce GTX 1060 6GB',
      frameMs: { p50: 12.6, p95: 13.9, p99: 15.2, max: 21.8 },
      drawCalls: 214,
      triangles: 1284000,
      renderSize: [1440, 810],
      frames: 4320,
      seconds: 60,
    });
  }
}

// Use the input as the real game does: every step, and starting afresh after a pause.
game.onEvent((e) => e.type === 'resume' && input.clearPending());
const STEPS_PER_FRAME = 2;

let last = performance.now();
requestAnimationFrame(function tick(now) {
  if (!game.paused) for (let i = 0; i < STEPS_PER_FRAME; i++) input.sample();
  const events: InputEvent[] = [];
  input.drainEvents(events);
  for (const e of events) {
    if (e.type === 'toggleMusic') musicOn = !musicOn;
    if (e.type === 'nextTrack') track = (track + 1) % TRACKS.length;
    if (e.type === 'restartLap') game.restart();
    if (e.type === 'respawn') game.respawn();
    if (e.type === 'pause') (game.paused ? game.resume : game.pause)();
    if (e.type === 'toggleOverlay') game.action(e.type);
  }
  game.advance(query.has('hold') ? 0 : Math.max(0, Math.min(0.1, (now - last) / 1000)));
  last = now;
  requestAnimationFrame(tick);
});

Object.assign(window, { __demo: { game, ui, input, musicOn: () => musicOn, chosenMap: () => chosenMap } });
