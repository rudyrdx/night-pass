/** One process that measures what it is given until it is told to stop. */
import { work, type Job, type Setting } from './jobs.ts';

let setting: Setting | null = null;
process.on('message', (m: { setting?: Setting; job?: Job }) => {
  if (m.setting) setting = m.setting;
  if (!m.job) return;
  const { job } = m;
  const t0 = performance.now();
  work(setting!, job).then(
    (value) => process.send!({ id: job.id, value, seconds: (performance.now() - t0) / 1000 }),
    (e: Error) => process.send!({ id: job.id, error: String(e.stack ?? e).slice(0, 1500), seconds: (performance.now() - t0) / 1000 }),
  );
});
// Without the one who started it there is nothing to measure for.
process.on('disconnect', () => process.exit(0));
