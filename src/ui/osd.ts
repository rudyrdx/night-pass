/**
 * The camera's on-screen display: the timestamp with its recording lamp, clip
 * number and gear, and one line with lap, time and difference to the best lap. Sector and lap
 * results take that line over for a moment. In Arcade the drift score stands at the top in the middle. Before the start the camera is in
 * standby and shows no lamp. Text is redrawn only when it changes, about ten
 * times a second while a lap runs.
 */
import type { GameEvent, LapResult } from '../game/api';
import { POWER } from '../game/car';
import { CharLine } from './chargen';
import { chars, el, toggle } from './dom';
import { createDriftLine } from './drift';
import { clipName, clock, difference, horsepower, stamp } from './format';
import { gearModeOf, gearText } from './modes';
import type { UiGame, UiOptions } from './ports';
import { createPracticeOsd } from './practice';
import { earned, targetRows } from './targets';

/** How long results stay up, seconds. */
const SECTOR_SECONDS = 2;
const LAP_SECONDS = 4;
/** How long the camera talks about a controller, milliseconds of real time: the game's clock stands still in a pause. */
const NOTICE_MS = 3000;

/** The camera's clock reads this when the page opens: it is always night here. */
const CLOCK_START = { hours: 1, minutes: 12 };

/** Label, time and difference, in columns. */
const row = (label: string, time: string, diff: string): string =>
  label.padEnd(7) + time + (diff && `  ${diff}`);

/** Says next to a time that it was not driven with the standard car. */
const modified = (power: number): string => (power === POWER.standard ? '' : `  Modified ${horsepower(power)}`);

export interface Osd {
  readonly element: HTMLElement;
  /** Once per rendered frame. */
  update(): void;
  event(e: GameEvent): void;
  /** Say something about the controller for a moment, whatever else is going on. */
  notice(text: string): void;
  hidden: boolean;
}

/** The third line while the car drives itself: that it does, and what a touch or a key would do. */
function demoNote(demo: NonNullable<UiOptions['demo']>): string {
  if (demo.silent) return demo.back ? 'Tap for sound' : 'Click for sound';
  if (!demo.back) return 'Any driving key to take over';
  return upright.matches ? 'Turn the phone sideways' : '';
}
const upright = matchMedia('(orientation: portrait)');

export function createOsd(game: UiGame, demo?: UiOptions['demo']): Osd {
  const time = new CharLine();
  const clip = new CharLine();
  const lap = new CharLine();
  const note = new CharLine();
  const showNote = toggle(note.element);
  showNote(false);
  const recording = el('div', 'np-rec', el('span', 'np-lamp'), clip.element);
  const standby = chars('STBY');
  standby.classList.add('np-stby');
  const gear = new CharLine();
  const gearBox = el('div', 'np-gear', gear.element);
  const block = el('div', 'np-block', el('div', '', time.element, standby, recording, gearBox), lap.element, note.element);
  const practice = game.practice && createPracticeOsd(game, lap);
  if (practice) block.append(...practice.elements);
  const drift = createDriftLine(game);
  const score = new CharLine(2);
  const scoreBox = el('div', 'np-drift', score.element);
  const element = el('div', 'np-osd', block, scoreBox);
  const [showGear, showScore] = [toggle(gearBox), toggle(scoreBox)];
  element.setAttribute('aria-hidden', 'true');

  const origin = new Date();
  origin.setHours(CLOCK_START.hours, CLOCK_START.minutes, 0, 0);
  const now = new Date(origin);

  let noticed = '';
  let noticeTimer = 0;

  /** The third line: a controller that came or went, then the demo, then why there is no sound. */
  function writeNote(): void {
    const silent = !!demo?.silent && game.phase !== 'title';
    showNote(!!noticed || !!demo?.on || silent);
    if (noticed) note.set('CONTROLLER  ', [noticed, 'dim']);
    else if (demo?.on) note.set('DEMO  ', [demoNote(demo), 'dim']);
    else if (silent) note.set(['Press a key or click for sound', 'dim']);
  }

  let state = '';
  let shownSecond = NaN;
  let shownClip = NaN;
  let resultUntil = -Infinity;
  /** What follows the result on the lap line, if anything. */
  let afterwards = '';
  // The last values drawn, as whole numbers, so that no text is built when nothing changed.
  let shownLap = NaN;
  let shownTenth = NaN;
  let shownDelta: number | null = NaN;

  /** Best times as they stood before the lap being driven: what its sectors are held against. */
  let before = { lap: null as number | null, lapSectors: null as number[] | null, sectors: [] as (number | null)[] };
  const remember = () => {
    before = { lap: game.best.lap, lapSectors: game.best.lapSectors?.slice() ?? null, sectors: [...game.best.sectors] };
  };
  remember();

  /** Put a result on the lap line. The running clock comes back when its time is up. */
  function hold(seconds: number, text: string, power: number = POWER.standard): void {
    lap.set(text, [modified(power), 'dim']);
    afterwards = '';
    resultUntil = game.frame.env.time + seconds;
    shownLap = NaN;
  }
  function dropResult(): void {
    afterwards = '';
    resultUntil = -Infinity;
  }

  function lapResult(r: LapResult): void {
    // A lap the car drove by itself is no achievement: only its time.
    if (r.driver !== 'player') return hold(LAP_SECONDS, row(`LAP ${r.number}`, clock(r.time, 2), ''));
    const text = row(`LAP ${r.number}`, clock(r.time, 2), r.deltaToBest === null ? '' : difference(r.deltaToBest, 2));
    // Nor does another engine earn anything: the targets were set with the standard one.
    const standard = r.power === POWER.standard;
    const had = before.lap === null ? null : earned(before.lap, game.targets);
    const won = earned(r.time, game.targets);
    const next = targetRows(game.best.lap, game.targets).find((row) => row.target && !row.beaten)?.target;
    const isNew = won !== null && (had === null || won.time < had.time);
    hold(
      LAP_SECONDS,
      text + (!standard ? '' : isNew ? `  ${won.name}` : next ? `  ${next.name} is ${clock(next.time, 2)}` : ''),
      r.power,
    );
    // Afterwards, where the time was won and lost. A star marks the best that sector has ever been.
    const old = before.lapSectors;
    if (!old) return;
    afterwards = r.sectors
      .map((s, i) => {
        const best = before.sectors[i] ?? null;
        return `S${i + 1} ${difference(s - (old[i] ?? s), 2)}${best !== null && s < best ? '*' : ' '}`;
      })
      .join('  ');
  }

  function update(): void {
    const next = game.phase === 'title' ? 'standby' : game.paused ? 'paused' : 'recording';
    if (next !== state) {
      state = next;
      element.dataset['state'] = next;
    }

    // Every new start is a new clip, as if the camera had been stopped and started.
    const t = game.frame.env.time;
    const l = game.lap;
    if (l.clip !== shownClip) {
      shownClip = l.clip;
      clip.set(clipName(l.clip));
    }

    const second = Math.floor(t);
    if (second !== shownSecond) {
      shownSecond = second;
      now.setTime(origin.getTime() + second * 1000);
      time.set(stamp(now));
    }

    writeNote();

    // Both are the player's own: neither has a place in a demo.
    const driving = state !== 'standby' && !demo?.on;
    showGear(driving);
    if (driving) gear.set(gearText(game.frame.vehicle.gear, gearModeOf(game.settings.assists)));
    const text = driving ? drift.read() : [];
    showScore(text.length > 0);
    if (text.length) score.set(...text);

    if (practice) return practice.update(state === 'standby');
    if (t < resultUntil) return;
    if (afterwards) return hold(LAP_SECONDS, afterwards, l.power);
    if (state === 'standby' || l.phase === 'waiting') {
      lap.set('');
      shownLap = NaN;
      return;
    }
    // After a respawn the lap is practice: its total means nothing, the difference still does.
    const tenth = l.valid ? Math.floor(l.time * 10 + 1e-6) : -1;
    // The player's best lap is no measure for a demo.
    const delta = l.delta === null || demo?.on ? null : Math.round(l.delta * 10);
    if (l.number === shownLap && tenth === shownTenth && delta === shownDelta) return;
    shownLap = l.number;
    shownTenth = tenth;
    shownDelta = delta;
    lap.set(
      row(
        `LAP ${l.number}`,
        l.valid ? clock(l.time, 1) : 'PRACTICE',
        delta === null ? '' : difference(delta / 10, 1),
      ),
      [modified(l.power), 'dim'],
    );
  }

  function event(e: GameEvent): void {
    practice?.event(e);
    drift.event(e);
    switch (e.type) {
      case 'split': {
        const best = before.lapSectors?.[e.index] ?? null;
        hold(
          SECTOR_SECONDS,
          row(
            `S${e.index + 1}`,
            clock(e.sectorTime, 2),
            best === null ? '' : difference(e.sectorTime - best, 2),
          ),
          game.lap.power,
        );
        break;
      }
      case 'lapEnd':
        if (e.result.valid) lapResult(e.result);
        remember();
        break;
      case 'restart':
        dropResult();
        remember();
        break;
      case 'respawn':
        dropResult();
        break;
      case 'lapStart':
        // The first start may have put another engine in, which has best times of its own.
        remember();
        break;
    }
  }

  return {
    element,
    update,
    event,
    notice(text) {
      noticed = text;
      writeNote();
      window.clearTimeout(noticeTimer);
      noticeTimer = window.setTimeout(() => {
        noticed = '';
        writeNote();
      }, NOTICE_MS);
    },
    get hidden() {
      return element.hidden === true;
    },
    set hidden(h) {
      element.hidden = h;
    },
  };
}
