/** Listening page: every control the game would drive, on sliders. */
import type { SimEvent } from '../core/types.ts';
import { exposeChecks } from './checks.ts';
import { createAudio } from './index.ts';
import { DEMO_INFO, neutralFrame, scriptedRun, setWheels, setWiper, testTone, type Script } from './script.ts';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const query = new URLSearchParams(location.search);
const audio = await createAudio({ info: DEMO_INFO, forceStandIns: query.has('standins') });
exposeChecks(audio);

$('status').textContent = audio.standIns.length === 0
  ? 'All sounds are recordings.'
  : `Still generated stand-ins: ${audio.standIns.join(', ')}.`;

const values: Record<string, number> = {};
const slider = (id: string, label: string, min: number, max: number, value: number, unit: string, onInput?: (v: number) => void): void => {
  const row = document.createElement('div');
  row.className = 'row';
  const name = document.createElement('label');
  name.textContent = label;
  name.htmlFor = `s-${id}`;
  const input = document.createElement('input');
  Object.assign(input, { type: 'range', id: `s-${id}`, min: String(min), max: String(max), step: String((max - min) / 200), value: String(value) });
  const out = document.createElement('output');
  const set = (): void => {
    values[id] = Number(input.value);
    out.textContent = `${Number(input.value).toFixed(max - min > 20 ? 0 : 2)} ${unit}`;
    onInput?.(values[id]!);
  };
  input.addEventListener('input', set);
  row.append(name, input, out);
  $('sliders').append(row);
  set();
};
slider('rpm', 'Engine speed', DEMO_INFO.idleRpm, DEMO_INFO.limiterRpm + 60, DEMO_INFO.idleRpm, 'rpm');
slider('load', 'Engine load', -1, 1, 0, '');
slider('speed', 'Road speed', 0, 180, 0, 'km/h');
slider('front', 'Front tyre slide', 0, 1.6, 0, '');
slider('rear', 'Rear tyre slide', 0, 1.6, 0, '');
slider('rain', 'Rain', 0, 1, 0.6, '');
slider('wet', 'Wet road', 0, 1, 0.55, '');
slider('tunnel', 'Tunnel', 0, 1, 0, '');
slider('music', 'Car stereo', 0, 1, 0, '', (v) => audio.setMusicVolume(v));
slider('volume', 'Volume', 0, 1, 0.7, '', (v) => audio.setVolume(v));

const queue: SimEvent[] = [];
const frame = neutralFrame();
let shiftLeft = 0;
let scrapeLeft = 0;
/** Seconds since "Start the engine": 1 s of standby, 0.7 s of cranking, then running. */
let sinceKey = 99;
const shots: [string, () => void][] = [
  ['Shift', () => { queue.push({ type: 'shift', from: 2, to: 3 }); shiftLeft = 0.22; }],
  ['Light hit', () => queue.push({ type: 'impact', speed: 3, position: [0, 0, 0], normal: [-1, 0, 0], barrier: 'guardrail' })],
  ['Hard hit', () => queue.push({ type: 'impact', speed: 11, position: [0, 0, 0], normal: [-1, 0, 0], barrier: 'wall' })],
  ['Scrape the rail', () => { scrapeLeft = 1.2; }],
  ['Bottom out', () => queue.push({ type: 'bottomOut', wheel: 0, speed: 2 })],
  ['Landing', () => queue.push({ type: 'landing', speed: 3 })],
  ['Split', () => audio.gameEvent({ type: 'sector', index: 0, time: 40, delta: null })],
  ['Close lap', () => audio.gameEvent({ type: 'lapEnd', result: { rating: 'close' } })],
  ['Best lap', () => audio.gameEvent({ type: 'lapEnd', result: { rating: 'best' } })],
  ['Start the engine', () => { sinceKey = 0; }],
];
for (const [label, run] of shots) {
  const b = document.createElement('button');
  b.textContent = label;
  b.addEventListener('click', run);
  $('shots').append(b);
}

let script: Script | null = null;
let scriptTime = 0;
let scriptIndex = 0;
const auto = $<HTMLButtonElement>('auto');
auto.addEventListener('click', () => {
  script = script ? null : scriptedRun();
  scriptTime = 0;
  scriptIndex = 0;
  auto.setAttribute('aria-pressed', String(script !== null));
  void start();
});

let started = false;
async function start(): Promise<void> {
  await audio.resume();
  if (started) return;
  started = true;
  $('start').textContent = 'Sound is on';
  audio.connectMusic(testTone(audio.context));
}
$<HTMLButtonElement>('start').disabled = false;
$('start').addEventListener('click', () => void start());

let last = performance.now();
const tick = (now: number): void => {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (script) {
    // The script advances in its own fixed steps; play as many as have come due.
    scriptTime += dt;
    let f = null;
    while (scriptIndex / 72 <= scriptTime) {
      f = script.frameAt(scriptIndex, scriptIndex / 72);
      scriptIndex++;
      if (!f) break;
      audio.update(f);
      if (f.events?.length) audio.events(f.events);
    }
    if (!f && scriptTime >= script.seconds) auto.click();
  } else {
    const v = frame.vehicle;
    shiftLeft = Math.max(0, shiftLeft - dt);
    scrapeLeft = Math.max(0, scrapeLeft - dt);
    sinceKey += dt;
    const state = sinceKey < 1 ? 'standby' : sinceKey < 1.7 ? 'cranking' : 'running';
    frame.ignition = { state, time: 0 };
    v.engine.running = state === 'running';
    frame.dt = Math.max(dt, 1e-3);
    v.time += dt;
    v.speed = values['speed']! / 3.6;
    v.gear = values['speed']! > 1 ? 3 : 0;
    v.clutch = v.gear === 0 ? 0 : 1;
    v.shifting = shiftLeft > 0;
    v.engine.limiter = values['rpm']! >= DEMO_INFO.limiterRpm;
    v.engine.rpm = Math.min(values['rpm']!, DEMO_INFO.limiterRpm);
    v.engine.load = values['load']!;
    frame.controls.throttle = Math.max(0, values['load']!);
    v.scrape = scrapeLeft > 0 ? 0.7 : 0;
    v.scrapeBarrier = 'guardrail';
    setWheels(frame, { wetness: values['wet']! * (1 - values['tunnel']!) });
    setWheels(frame, { slide: values['front']!, slideSpeed: 4 * values['front']! ** 2 }, 'front');
    setWheels(frame, { slide: values['rear']!, slideSpeed: 4 * values['rear']! ** 2 }, 'rear');
    frame.env.rain = values['rain']! * (1 - values['tunnel']!);
    frame.env.enclosed = values['tunnel']!;
    frame.env.time = v.time;
    setWiper(frame, v.time);
    audio.update(frame);
    if (queue.length > 0) audio.events(queue.splice(0));
  }
  const m = audio.meter();
  $('meter').textContent = `Camera microphone: level ${m.levelDb.toFixed(1)} dB, automatic gain ${m.gainDb.toFixed(1)} dB`;
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
