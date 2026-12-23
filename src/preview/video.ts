/**
 * The demo as a film: a lap rendered ahead of time by tools/demo-video, because no phone and hardly any computer
 * draws this picture 120 times a second. One lap, round and round. Loads nothing of the game but the letters.
 */
import './video.css';
import { CharLine } from '../ui/chargen';
import { button, chars, el } from '../ui/dom';
import { clipName, clock, stamp } from '../ui/format';
import { handheld } from './device';

/**
 * Where the films are: <map>-1080p120.mp4, <map>-720p60.mp4 and <map>-poster.jpg. They are too large for the
 * repository, so they are published on their own and this is the address of that place, ending in a slash.
 * While there is nothing at the address, the live demo is shown.
 */
export const FILMS = 'https://github.com/rudyrdx/night-pass/releases/download/demo-video-1/';

export type Version = 'hq' | 'light';
const FILE: Record<Version, string> = { hq: '1080p120', light: '720p60' };

/** The film begins this long before the start line, seconds, as the live demo does. */
const LINE_AT = 2;
/** No picture after this long: try the light film, then give up. A film that stops for `STALL` goes on as the light one. */
const PATIENCE_MS = 20_000;
const STALL_MS = 3_000;
/** The recording is as loud as the game with its volume all the way up; the game starts at 80%, which is this. */
const VOLUME = 0.64;

/** How it ended: the viewer went back, wants to drive, or there is no film to be seen. */
export type Ending = 'left' | 'drive' | 'failed';

export interface FilmOptions {
  /** What a control for leaving says. Without it there is none on the picture, only keys. */
  back?: string;
  /** Called from inside a tap: only then may an iPhone fill the screen, and only with the film itself. */
  tapped?: boolean;
  /** Called once, from inside the key press or the tap if there was one; the film is gone by then. */
  onEnd(how: Ending): void;
}

export interface Film {
  readonly video: HTMLVideoElement;
  /** Hand every keydown to this, ahead of everybody else. */
  key(e: KeyboardEvent): void;
  close(how: Ending): void;
}

interface Connection {
  /** Only Chrome on Android tells. */
  readonly type?: string;
  readonly effectiveType?: string;
  readonly saveData?: boolean;
}

/**
 * The large film for a computer and for a phone on Wi-Fi with a full-HD screen, if the device says that it can play it
 * smoothly; the light one for everybody else. A phone that does not say how it is connected (every iPhone) counts as
 * being on mobile data. ?video=hq and ?video=light decide by hand.
 */
async function choose(): Promise<Version> {
  const wanted = new URLSearchParams(location.search).get('video');
  if (wanted === 'hq' || wanted === 'light') return wanted;
  const link = (navigator as { connection?: Connection }).connection;
  if (link?.saveData || link?.type === 'cellular' || /2g|3g/.test(link?.effectiveType ?? '')) return 'light';
  if (handheld) {
    if (link?.type !== 'wifi' && link?.type !== 'ethernet') return 'light';
    if (Math.min(screen.width, screen.height) * devicePixelRatio < 1080) return 'light';
  }
  try {
    const { supported, smooth } = await navigator.mediaCapabilities.decodingInfo({
      type: 'file',
      video: { contentType: 'video/mp4; codecs="avc1.640033"', width: 1920, height: 1080, bitrate: 40_000_000, framerate: 120 },
    });
    return supported && smooth ? 'hq' : 'light';
  } catch {
    return 'light';
  }
}

/** Settled long before anybody taps: a film has to be started from inside the tap, without waiting for an answer. */
let version: Version = 'light';
export const versionReady: Promise<void> = choose().then((v) => void (version = v));

const upright = matchMedia('(orientation: portrait)');
/** Everything that is a key of the game, and nothing that belongs to the browser or to the keyboard itself. */
const DRIVES = /^(Key[A-Z]|Digit\d|Arrow\w+|Space|Enter|Backspace|Comma|Period|Slash)$/;

export function playFilm(map: string, options: FilmOptions): Film {
  const video = el('video');
  // Named as what it is: a file server may hand it out as plain data, which Safari may otherwise not take for a film.
  const source = el('source');
  source.type = 'video/mp4';
  video.append(source);
  let shown = version;
  let silent = false;
  let over = false;

  // --- the camera's text ---
  const time = new CharLine();
  const lap = new CharLine();
  const note = new CharLine();
  const text = el('div', 'pv-text', el('div', '', time.element, el('span', 'pv-lamp'), chars(clipName(1))), lap.element, note.element);
  text.setAttribute('aria-hidden', 'true');
  const origin = new Date();
  origin.setHours(1, 12, 0, 0); // It is always night here: as in src/ui/osd.ts.
  const write = (): void => {
    const t = video.currentTime;
    time.set(stamp(new Date(origin.getTime() + Math.floor(t) * 1000)));
    lap.set(t < LINE_AT ? '' : `LAP 1  ${clock(t - LINE_AT, 1)}`);
    const hint = silent ? (handheld ? 'Tap for sound' : 'Click for sound') : handheld ? (upright.matches ? 'Turn the phone sideways' : '') : 'Any driving key to drive';
    note.set('DEMO  ', [hint, 'dim']);
  };

  const layer = el('div', 'pv-film', video, text);
  layer.setAttribute('role', 'region');
  layer.setAttribute('aria-label', 'Demo');
  if (options.back) layer.append(button(options.back, () => close('left'), chars([`> ${options.back}`, 'dim'])));

  // --- the film ---
  let impatience = 0;
  const waitFor = (ms: number): void => {
    window.clearTimeout(impatience);
    impatience = window.setTimeout(giveUp, ms);
  };
  function load(from = 0): void {
    source.src = `${FILMS}${map}-${FILE[shown]}.mp4`;
    video.load();
    if (from > 0) video.currentTime = from;
    waitFor(PATIENCE_MS);
    play();
  }
  /** Sound needs a tap or a key somewhere before; without one the film starts silent and says so. */
  function play(): void {
    video.play().catch((e: DOMException) => {
      if (over || e.name !== 'NotAllowedError') return; // Whatever else is wrong, `error` reports it.
      if (video.muted) return window.clearTimeout(impatience); // Not even silent, as an iPhone saving power: wait for a tap.
      video.muted = silent = true;
      write();
      play();
    });
  }
  /** An address may be good for an hour only (GitHub's are): a film that ran and then broke off is fetched again. */
  let fetchedAt = performance.now();
  function brokeOff(): void {
    if (over) return;
    if (video.currentTime === 0 || performance.now() - fetchedAt < 60_000) return giveUp();
    fetchedAt = performance.now();
    load(video.currentTime);
  }
  function giveUp(): void {
    if (over) return;
    if (shown === 'light') return close('failed');
    shown = 'light';
    load(video.currentTime);
  }
  video.loop = true;
  video.volume = VOLUME;
  // An iPhone lets no page fill the screen, but its own player does, and opens by itself unless told to stay inside.
  const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: unknown };
  video.playsInline = !(options.tapped && handheld && !root.requestFullscreen && !root.webkitRequestFullscreen);
  video.poster = `${FILMS}${map}-poster.jpg`;
  video.disableRemotePlayback = true;
  video.addEventListener('error', brokeOff);
  source.addEventListener('error', giveUp);
  video.addEventListener('playing', () => window.clearTimeout(impatience));
  video.addEventListener('waiting', () => video.currentTime > 0 && waitFor(shown === 'hq' ? STALL_MS : PATIENCE_MS));
  video.addEventListener('webkitendfullscreen', () => close('left'));

  const unmute = (): void => {
    if (!silent) return;
    video.muted = silent = false;
    play();
    write();
  };
  layer.addEventListener('pointerup', unmute);
  const clockwork = window.setInterval(write, 100);
  const visibility = (): void => {
    window.clearTimeout(impatience); // Nobody is waiting.
    if (document.hidden) video.pause();
    else play();
  };
  document.addEventListener('visibilitychange', visibility);

  function close(how: Ending): void {
    if (over) return;
    over = true;
    window.clearTimeout(impatience);
    window.clearInterval(clockwork);
    document.removeEventListener('visibilitychange', visibility);
    video.pause();
    source.remove();
    video.load(); // Lets go of the decoder and of the download.
    layer.remove();
    options.onEnd(how);
  }

  document.body.append(layer);
  write();
  // A film started by the address alone (?demo=1) can begin before the device has answered which
  // version it can play, and would then get the light one. Wait for the answer. A film started by
  // a tap must not wait: the browser would no longer count the tap, and there would be no sound.
  if (options.tapped) load();
  else {
    void versionReady.then(() => {
      if (over) return;
      shown = version;
      load();
    });
  }

  return {
    video,
    close,
    key(e) {
      if (over || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.code === 'KeyM') {
        if (!e.repeat) {
          if (silent) unmute();
          else video.muted = !video.muted;
        }
      } else if (e.code === 'Escape' || e.code === 'KeyP') close('left');
      else if (DRIVES.test(e.code)) return close('drive'); // The same press goes on to the car.
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
  };
}
