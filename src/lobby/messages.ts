/** What the lobby says to the player when something does not work: what happened, and what to try. Plain words. */
import type { LobbyError } from './coordination';

type Failure = { error: LobbyError; message?: string };

const BLOCKED = 'one of the two networks does not allow direct connections. ';
const TRY = 'Try another network, such as a phone hotspot, or switch off a VPN. ';

/** The answer to a request for a new seat. */
export function refused({ error, message }: Failure): string {
  switch (error) {
    case 'missing': return 'Nobody is waiting with this code. Check it with the host. The host has to have the game open, and a room ends when everybody has left it.';
    case 'full': return 'Both seats in this room are taken.';
    case 'mismatch': return 'Your games do not match. Choose the course, handling and gearbox the host has. If they are the same, reload the page, both of you: one may have an older version of the game.';
    case 'invalid': return 'The two games do not understand each other. Reload the page, both of you, to get the latest version.';
    case 'unavailable': return 'None of the public relays that bring two players together can be reached. Check your connection. Some office and school networks block them. Try again in a minute, or from another network.';
    case 'clock': return 'The clock of this device is wrong, and the public relays refuse it. Set the date and time to automatic, then try again.';
    case 'blocked': return 'The two of you found each other, but cannot connect: ' + BLOCKED + TRY + 'The code still works.';
    default: return message || 'The lobby is busy. Try again in a minute.';
  }
}

/** The answer that ends a seat somebody already has. */
export function ended(failure: Failure): string {
  if (failure.error === 'missing') return 'The room was closed.';
  if (failure.error === 'denied') return 'Your seat was given up while the two games had no contact. Join again: the code is filled in.';
  return refused(failure);
}

/** No answer at all. */
export const silent = (online: boolean): string =>
  import.meta.env.MODE === 'lobby' ? 'The lobby service does not answer. Start the game with pnpm lobby.'
  : online ? 'No answer. Check the code and your connection, then try again.'
  : 'You are offline. Connect to the internet and try again.';

/** The seat could not be renewed in time. `away`: the page was asleep or out of sight. `kept`: the room goes on without this driver. */
export function expired(away: boolean, kept: boolean): string {
  const why = away ? 'The game was out of sight for too long' : 'The two games had no contact for six seconds';
  return why + (kept ? ', so the other driver has the room now. Join again: the code is filled in.' : ', so the room was closed. Create a new one.');
}

/** The direct connection never came about, seen from either end. */
export const unreached = (host: boolean): string => host
  ? 'The other driver could not connect: ' + BLOCKED + 'One of you can try another network, such as a phone hotspot, or switch off a VPN. The code still works.'
  : 'You and the host cannot connect: ' + BLOCKED + TRY + 'The code is filled in.';
