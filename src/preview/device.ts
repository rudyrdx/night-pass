/** What kind of device this is and what was asked for in the address. Loaded before anything else: keep it small. */

/** ?name or ?name=1; ?name=0 is off. Read when asked: choosing a map changes the address without loading the page again. */
export const asked = (name: string): boolean => {
  const value = new URLSearchParams(location.search).get(name);
  return value !== null && value !== '0';
};

/** A phone or a tablet: a touch screen, and neither keyboard nor mouse to be expected. */
export const handheld: boolean = (() => {
  const { userAgent, maxTouchPoints } = navigator;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)) return true;
  // An iPad says it is a Mac; no Mac has a touch screen.
  if (/Macintosh/.test(userAgent) && maxTouchPoints > 1) return true;
  return matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
})();

/**
 * What a phone draws. Chosen, not measured: no phone was at hand. The canvas is at most this many pixels long
 * (the browser scales it up to the screen) and the scene is drawn at half of that before the upscaler.
 */
const LONGEST_SIDE = 1024;
export const PHONE = {
  quality: 'low',
  scale: 0.5,
  /** Canvas pixels per CSS pixel. */
  pixelRatio: Math.min(devicePixelRatio || 1, LONGEST_SIDE / Math.max(screen.width, screen.height, 1)),
  /** Longest wait for one part of the game once nothing arrives any more, ms: a phone takes its time over each. */
  patience: 120_000,
} as const;

/** Set on the history entry of a demo that was picked on the page of choices. */
export const CHOSEN = 'np-chosen';

/** Where to go back to from the demo: the page of choices, or null when there was none. */
export function choicesAddress(): string | null {
  if (handheld) return import.meta.env.BASE_URL;
  return (history.state as unknown) === CHOSEN ? `${import.meta.env.BASE_URL}?preview=1` : null;
}

interface OldSafari {
  webkitRequestFullscreen?(): void;
  webkitFullscreenElement?: Element | null;
}

const isFull = (): boolean => !!(document.fullscreenElement ?? (document as OldSafari).webkitFullscreenElement);

/**
 * Take the whole screen, sideways, and keep it lit. Call it from inside a tap. Each part is refused somewhere: an
 * iPhone gives no page the full screen, and only Android turns the picture. Nothing depends on any of them.
 */
export async function takeScreen(): Promise<void> {
  if (isFull()) return;
  const page = document.documentElement;
  try {
    if (page.requestFullscreen) await page.requestFullscreen({ navigationUI: 'hide' });
    else (page as OldSafari).webkitRequestFullscreen?.();
  } catch {
    /* refused */
  }
  try {
    await (screen.orientation as ScreenOrientation & { lock?(o: string): Promise<void> }).lock?.('landscape');
  } catch {
    /* refused */
  }
  void stayAwake();
}

async function stayAwake(): Promise<void> {
  try {
    await navigator.wakeLock?.request('screen');
  } catch {
    /* refused, or the page is hidden */
  }
}

/** Calls back when the full screen has been left. */
export function onScreenLeft(then: () => void): void {
  let was = isFull();
  const changed = () => {
    const is = isFull();
    if (was && !is) then();
    was = is;
  };
  document.addEventListener('fullscreenchange', changed);
  document.addEventListener('webkitfullscreenchange', changed);
  // The browser drops the lock whenever the page is hidden.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void stayAwake();
  });
}
