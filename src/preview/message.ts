/**
 * The messages that take the place of the game. They are a small part of their own, fetched ahead of the game:
 * when the connection has gone it is too late to ask for the page that says so.
 */
import { importing } from '../core/net';

type Page = typeof import('./page');
let page: Promise<Page | null> | undefined;

/** Null if they did not arrive; the next call asks again. */
export const readyMessages = (): Promise<Page | null> => (page ??= importing(() => import('./page')).catch(() => ((page = undefined), null)));

async function tell(message: (page: Page) => void): Promise<void> {
  const messages = await readyMessages();
  if (messages) return message(messages);
  const line = document.getElementById('boot-line');
  if (!line) return;
  line.hidden = false;
  line.textContent = 'NIGHT PASS\nTHE GAME DID NOT FINISH LOADING.\nRELOAD THE PAGE TO TRY AGAIN.';
}

/** The device cannot run the game. `detail`: what went wrong, for a report. */
export const cannotRun = (detail?: string): Promise<void> => tell((p) => p.showCannotRun(detail));

/** The game, or a part of it, did not arrive. */
export const notLoaded = (detail: string): Promise<void> => tell((p) => p.showNotLoaded(detail));
