/** What the loading line says about the download. Plain words and capitals: a player reads this. */
import { net } from './net';

/** Files are asked for in bursts. When no other one has followed for this long, the total is known, ms. */
const SETTLED = 5000;
/** The speed is taken over this long, and nothing is said about it before half of it has passed, ms. */
const WINDOW = 20_000;
/** A download that has at least this long to go is called slow, seconds. */
const SLOW = 30;
/** Nothing at all for this long is worth a word, ms. */
const SILENT = 6000;

const mb = (bytes: number): string => (bytes / 1e6).toFixed(1);

/** Rounded up: nobody minds when it goes faster. */
function timeLeft(seconds: number): string {
  if (seconds < 45) return 'LESS THAN A MINUTE LEFT';
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? 'ABOUT A MINUTE LEFT' : `ABOUT ${minutes} MINUTES LEFT`;
}

/**
 * Returns a function to call a few times a second, which gives the text: up to two lines, empty while there is
 * nothing to tell. `sceneAt` is when the last big burst of downloads was about to begin, Infinity before.
 */
export function createProgress(record: Omit<typeof net, 'lost'> = net): (now: number, sceneAt: number) => string {
  /** Time and bytes of the calls of the last WINDOW. */
  const past: [number, number][] = [];
  let total = false;
  let slow = false;
  let { moves } = record;
  let last = 0;
  let silent = 0;
  return (now, sceneAt) => {
    const { arrived, expected, asked, done, askedAt } = record;
    // As in `whenQuiet`: a page that was busy has not looked at what has arrived.
    silent = record.moves === moves ? silent + Math.min(now - last, 500) : 0;
    ({ moves } = record);
    last = now;
    if (arrived < 1e5) return '';

    const busy = done < asked;
    total ||= askedAt > sceneAt && now - askedAt > SETTLED && record.unsized === 0;
    const amount = `DOWNLOADED ${mb(arrived)}${busy && total ? ` OF ${mb(expected)}` : ''} MB`;

    past.push([now, arrived]);
    while (now - past[0]![0] > WINDOW) past.shift();
    if (!busy) return amount;
    if (silent > SILENT) return `${amount}\nWAITING FOR THE CONNECTION`;
    const [from, before] = past[0]!;
    if (!total || now - from < WINDOW / 2 || arrived <= before) return amount;
    const seconds = ((expected - arrived) / (arrived - before)) * ((now - from) / 1000);
    slow ||= seconds > SLOW;
    return slow ? `${amount}\nSLOW CONNECTION, ${timeLeft(seconds)}` : amount;
  };
}
