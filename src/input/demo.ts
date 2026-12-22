/**
 * The controls of the device in use, the live values and a log of presses,
 * sampled at the simulation rate; and every controller setting, to try with a
 * real controller in the hand.
 */

import { SIM_DT, type Controls } from '../core/types';
import { PAD_SETTINGS, createInput, padButtonLabel, type InputEvent, type PadSettings } from './index';

const input = createInput(window);
const events: InputEvent[] = [];
const log: string[] = [];
const totals = { shiftUp: 0, shiftDown: 0 };
let controls: Controls = input.sample();

const keyTable = document.querySelector('#keys')!;
const values = document.querySelector('#values')!;
const logView = document.querySelector('#log')!;
const status = document.createElement('p');
const settings = document.createElement('table');
document.querySelector('main')!.before(status);
values.after(settings);

function drawDevice(): void {
  keyTable.innerHTML = input
    .controlRows()
    .map(({ label, keys }) => `<tr><td>${label}</td><td>${keys.join(' / ')}</td></tr>`)
    .join('');
  const pad = input.getPad();
  status.textContent = !pad
    ? 'No controller. Connect one and press any button on it.'
    : !pad.usable
      ? `${pad.name}: this browser does not know its layout, so it cannot drive.`
      : `${pad.name}, ${pad.active ? 'in use' : 'not in use'}, ${pad.vibration ? 'can vibrate' : 'cannot vibrate'}.`;
}

function drawSettings(): void {
  const now = input.getPadSettings();
  settings.replaceChildren();
  for (const info of PAD_SETTINGS) {
    const row = settings.insertRow();
    row.title = info.help;
    row.insertCell().textContent = info.label;
    const control = document.createElement(info.kind === 'level' ? 'input' : 'select');
    const shown = document.createElement('span');
    if (info.kind === 'level') {
      Object.assign(control, { type: 'range', min: info.min, max: info.max, step: info.step });
      shown.textContent = ` ${Math.round(now[info.key] * 100)}%`;
    } else {
      control.append(...info.options.map(({ value, label }) => new Option(label, value)));
    }
    control.value = String(now[info.key]);
    control.addEventListener('input', () => {
      const value = info.kind === 'level' ? Number(control.value) : control.value;
      input.setPadSettings({ [info.key]: value } as Partial<PadSettings>);
      if (info.kind === 'level') shown.textContent = ` ${Math.round(input.getPadSettings()[info.key] * 100)}%`;
      drawDevice();
    });
    row.insertCell().append(control, shown);
  }
  const buttons = settings.insertRow().insertCell();
  buttons.colSpan = 2;
  buttons.append(
    button('Defaults', () => {
      input.resetPadSettings();
      drawSettings();
      drawDevice();
    }),
    button('Heavy thump', () => input.rumble({ low: 1, high: 0, ms: 200 })),
    button('Light buzz', () => input.rumble({ low: 0, high: 0.5, ms: 500 })),
    button('Triggers', () => input.rumble({ low: 0, high: 0, leftTrigger: 1, rightTrigger: 1, ms: 500 })),
  );
}

function button(label: string, action: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.textContent = label;
  element.addEventListener('click', action);
  return element;
}

input.onPadChange(({ type }) => {
  log.unshift(`controller ${type}`);
  drawDevice();
});
input.onPadButton((number) => void log.unshift(`button ${number}: ${padButtonLabel(number, input.getPad()?.style)}`));
drawDevice();
drawSettings();

let last = performance.now();
let owed = 0;
function frame(now: number): void {
  owed = Math.min(owed + (now - last) / 1000, 0.1);
  last = now;
  for (; owed >= SIM_DT; owed -= SIM_DT) {
    controls = input.sample();
    for (const edge of ['shiftUp', 'shiftDown'] as const) {
      if (!controls[edge]) continue;
      totals[edge]++;
      log.unshift(edge);
    }
  }
  input.drainEvents(events);
  for (const event of events) log.unshift(event.type);
  events.length = 0;
  log.length = Math.min(log.length, 20);

  values.innerHTML = Object.entries({ ...controls, horn: input.held('horn') })
    .map(([name, value]) => `<tr><td>${name}</td><td>${typeof value === 'number' ? value.toFixed(3) : value}</td></tr>`)
    .join('');
  logView.textContent = log.join('\n');
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

Object.assign(window, { __input: { input, totals, log, now: () => ({ ...controls }) } });
