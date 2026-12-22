// What else is this machine doing? Used by the benchmark to refuse or to mark a result unreliable.
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { ROOT, sleep } from './cli.mjs';

const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
const script = (name) => path.join(ROOT, 'tools', 'harness', 'lib', name);
export const windowTool = (...args) => execFileSync('powershell.exe', [...PS, '-File', script('window.ps1'), ...args.map(String)], { encoding: 'utf8' }).trim();

/** Every process: id, parent, name, CPU seconds so far, and for Chrome the command line. `at` is when it was read. */
export function processes() {
  const from = Date.now();
  const out = execFileSync('powershell.exe', [...PS, '-Command',
    // A Chrome that was ended can stay listed for minutes on a busy machine; HasExited tells.
    "$ErrorActionPreference='SilentlyContinue'; Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ id=$_.ProcessId; parent=$_.ParentProcessId; name=$_.Name; cpu=($_.KernelModeTime+$_.UserModeTime)/1e7; cmd=$(if ($_.Name -eq 'chrome.exe' -and $_.CommandLine -notlike '*--type=*' -and -not (Get-Process -Id $_.ProcessId).HasExited) {$_.CommandLine} else {''}) } } | ConvertTo-Json -Compress"],
    { encoding: 'utf8', maxBuffer: 1e8 });
  // Reading takes 0.3 s on a quiet machine and several seconds on a busy one.
  return Object.assign(JSON.parse(out).map((p) => ({ ...p, cmd: p.cmd ?? '' })), { at: (from + Date.now()) / 2 });
}

export function tree(list, root) {
  const ids = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of list) if (!ids.has(p.id) && ids.has(p.parent)) grew = !!ids.add(p.id);
  }
  return ids;
}

/** Chromes that belong to some other agent's test run (not the user's own browser windows). */
export const testChromes = (list, except = new Set()) =>
  list.filter((p) => p.cmd && !except.has(p.id) && /playwright_\w*profile|--night-pass-harness=|--headless/.test(p.cmd));

/** CPU share of each process between two snapshots, in percent of the whole machine. */
export function cpuUse(before, after, ours) {
  const seconds = (after.at - before.at) / 1000;
  const was = new Map(before.map((p) => [p.id, p.cpu]));
  const byName = {};
  let own = 0;
  for (const p of after) {
    if (p.id === 0) continue; // the idle process
    // A process that is new since then has used all its time since then.
    const pct = ((p.cpu - (was.get(p.id) ?? 0)) / seconds / os.cpus().length) * 100;
    if (ours.has(p.id)) own += pct;
    else if (pct > 0.2) byName[p.name] = (byName[p.name] ?? 0) + pct;
  }
  return { own, others: Object.values(byName).reduce((a, b) => a + b, 0), byName };
}

/** Streams GPU use per process and the card's own state until stop(). */
export function watchGpu() {
  const samples = [];
  const card = [];
  const mon = spawn('powershell.exe', [...PS, '-File', script('monitor.ps1')], { stdio: ['ignore', 'pipe', 'ignore'] });
  createInterface({ input: mon.stdout }).on('line', (l) => {
    try { samples.push({ t: Date.now(), ...JSON.parse(l) }); } catch { /* cut off by stop() */ }
  });
  const F = ['utilization.gpu', 'memory.used', 'clocks.gr', 'clocks.mem', 'pstate', 'temperature.gpu', 'power.draw', 'clocks_event_reasons.active'];
  const smi = spawn('nvidia-smi', [`--query-gpu=${F.join(',')}`, '--format=csv,noheader,nounits', '-lms', '1000'], { stdio: ['ignore', 'pipe', 'ignore'] });
  smi.on('error', () => {});
  createInterface({ input: smi.stdout }).on('line', (l) => {
    const v = l.split(',').map((x) => x.trim());
    if (v.length === F.length) card.push({ t: Date.now(), util: +v[0], vramMB: +v[1], clock: +v[2], memClock: +v[3], pstate: v[4], tempC: +v[5], watts: +v[6], reasons: v[7] });
  });
  return {
    samples,
    card,
    ready: async () => { for (let i = 0; i < 100 && (!samples.length || !card.length); i++) await sleep(100); },
    stop() { mon.kill(); smi.kill(); },
  };
}

/** GPU use of every process that is not ours, between two times. */
export function gpuUse(samples, from, to, ours) {
  const inside = samples.filter((s) => s.t >= from && s.t <= to);
  const byName = {};
  let own = 0, peakOthers = 0, desktop = 0;
  for (const s of inside) {
    let others = 0;
    for (const [id, pct] of Object.entries(s.use)) {
      const name = s.names[id] ?? 'a process that has ended';
      if (ours.has(+id)) own += pct;
      else if (name === 'dwm') desktop += pct; // puts our own window on the screen too
      else { others += pct; byName[name] = (byName[name] ?? 0) + pct; }
    }
    peakOthers = Math.max(peakOthers, others);
  }
  const n = inside.length || 1;
  for (const k in byName) byName[k] /= n;
  return { samples: inside.length, own: own / n, desktop: desktop / n, others: Object.values(byName).reduce((a, b) => a + b, 0), peakOthers, byName };
}

export function gpuName() {
  return execFileSync('nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader'], { encoding: 'utf8' }).trim();
}
