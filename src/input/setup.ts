/**
 * Learning a controller by asking for one movement at a time and watching what
 * changes. Nothing here touches the layout in use: the answers are handed over
 * when the last step is done.
 */

import { hatStep, sameSource, sourceLabel, type AxisWatch, type PadKind, type RawPad, type Side, type Source, type SteerSource } from './device';

export const SETUP_STEPS = [
  { id: 'steerLeft', label: 'Steering', prompt: 'Steer fully left' },
  { id: 'steerRight', label: 'Steering', prompt: 'Steer fully right' },
  { id: 'throttle', label: 'Throttle', prompt: 'Press the throttle all the way' },
  { id: 'brake', label: 'Brake', prompt: 'Press the brake all the way' },
  { id: 'handbrake', label: 'Handbrake', prompt: 'Handbrake' },
  { id: 'shiftUp', label: 'Shift up', prompt: 'Shift up' },
  { id: 'shiftDown', label: 'Shift down', prompt: 'Shift down' },
  { id: 'pause', label: 'Pause', prompt: 'Pause' },
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number]['id'];
export type SetupAction = Exclude<SetupStep, 'steerLeft' | 'steerRight'>;

/** For drawing the set-up. */
export interface PadSetupStatus {
  /** From 1. */
  readonly step: number;
  readonly steps: number;
  /** What to do now, in plain words. */
  readonly prompt: string;
  /** Understood; waiting for it to be let go. */
  readonly release: boolean;
  /** How far the strongest movement goes, 0 to 1. */
  readonly moved: number;
  /** Why nothing happens, if there is a reason. */
  readonly note: string;
  /** What has been learned so far, in order. */
  readonly learned: readonly { readonly label: string; readonly source: string }[];
}

export interface SetupAnswers {
  steer?: SteerSource;
  actions: Partial<Record<SetupAction, Source>>;
}

export interface PadSetup {
  look(pad: RawPad, watch: AxisWatch, now: number): void;
  /** Leave this one as it was. */
  skip(): void;
  readonly status: PadSetupStatus;
  /** Null until the last step is done. */
  readonly result: SetupAnswers | null;
}

/** An axis has to move this far to be meant, on its scale from -1 to 1. */
const MEANT = 0.3;
/** Where a button is expected, an axis has to go further. */
const MEANT_AS_BUTTON = 0.5;
/** And stay there this long. Turning a wheel to its stop takes several grips. */
const HOLD_MS = { steer: 600, pedal: 400, button: 150 };
/** A stab at a pedal counts too, if it is longer than a spark. */
const STAB_MS = 80;
const STILL = 0.04;
/** An axis that trembles more than this cannot be told from a hand. */
const TOO_NOISY = 0.25;
/** A lever may stay where it was put. */
const LONGEST_RELEASE_MS = 4000;
const RELEASED_MS = 200;

export function createPadSetup(kind: PadKind): PadSetup {
  let step = 0;
  let result: SetupAnswers | null = null;
  const actions: SetupAnswers['actions'] = {};
  let steer: { axis: number; left: number; right: number; rest: number; complete: boolean } | null = null;

  /** How everything lay when this step began; null until the first look. */
  let base: { axes: number[]; heard: boolean[]; down: boolean[] } | null = null;
  /** The axis that has moved most, the furthest it got, and where it is resting. */
  let axis = -1;
  let peak = 0;
  let movedAt = 0;
  let still = 0;
  let stillAt = 0;
  let button = -1;
  let buttonAt = 0;

  /** The answer of this step while it is still held down. */
  let held: { source: Source; since: number; at: number; stillAt: number } | null = null;
  let moved = 0;
  let note = '';

  const id = (): SetupStep => SETUP_STEPS[step]!.id;

  function begin(): void {
    base = null;
    axis = button = -1;
    held = null;
    moved = 0;
    note = '';
  }

  function next(): void {
    step++;
    begin();
    if (step < SETUP_STEPS.length) return;
    step = SETUP_STEPS.length - 1;
    result = { actions, ...(steer?.complete && { steer: steerSource() }) };
  }

  function steerSource(): SteerSource {
    const { axis: from, left, right, rest } = steer!;
    const middle = (left + right) / 2;
    // A wheel may have been turned a little when we began; a stick was let go.
    const off = Math.abs(rest - middle) / Math.abs(right - left);
    return { axis: from, left, right, centre: kind === 'wheel' || off > 0.2 ? middle : rest };
  }

  const usedBy = (source: Source): string => {
    for (const { id: other, label } of SETUP_STEPS) {
      if (other !== id() && sameSource(actions[other as SetupAction], source)) return label;
    }
    return '';
  };

  function accept(source: Source, now: number, at: number): void {
    const other = usedBy(source);
    if (other) {
      note = `Already used: ${other}`;
      axis = button = -1;
      return;
    }
    actions[id() as SetupAction] = source;
    note = '';
    held = { source, since: now, at, stillAt: now };
  }

  /** Follow the axis that is furthest from where it lay. True when it has done what a hand does. */
  function followAxes(pad: RawPad, watch: AxisWatch, now: number, meant: number, hold: number, allowed: (i: number, value: number) => boolean): boolean {
    let most = 0;
    let best = -1;
    for (let i = 0; i < pad.axes.length; i++) {
      const value = pad.axes[i]!;
      const from = base!.axes[i];
      if (watch.hat[i] || !Number.isFinite(value) || !Number.isFinite(from) || watch.noise(i, now) > TOO_NOISY) continue;
      const far = Math.abs(value - from!);
      if (far <= most || !allowed(i, value)) continue;
      most = far;
      best = i;
    }
    if (best >= 0) moved = Math.min(most / Math.max(1 - base!.axes[best]!, 1 + base!.axes[best]!), 1);
    // Let go already? Then the furthest point counts.
    if (axis >= 0 && Math.abs(peak - base!.axes[axis]!) >= MEANT_AS_BUTTON) {
      const left = Math.abs(pad.axes[axis]! - base!.axes[axis]!);
      if (left < 0.3 * Math.abs(peak - base!.axes[axis]!) && now - movedAt >= STAB_MS) return true;
    }
    if (best < 0 || most < meant) {
      if (axis >= 0 && Math.abs(pad.axes[axis]! - base!.axes[axis]!) < meant / 2) axis = -1;
      return false;
    }
    const value = pad.axes[best]!;
    if (best !== axis) {
      axis = best;
      peak = still = value;
      movedAt = stillAt = now;
      return false;
    }
    if (Math.abs(value - base!.axes[axis]!) > Math.abs(peak - base!.axes[axis]!)) peak = value;
    if (Math.abs(value - still) > STILL + watch.noise(axis, now)) {
      still = value;
      stillAt = now;
    }
    return now - stillAt >= hold;
  }

  /** The button that has just gone down, remembered for as long as this step lasts. */
  function followButtons(pad: RawPad, now: number): void {
    for (let i = 0; i < pad.buttons.length; i++) {
      const down = pad.buttons[i]!.pressed === true;
      if (!down) base!.down[i] = false;
      else if (button < 0 && !base!.down[i]) {
        button = i;
        buttonAt = now;
        base!.down[i] = true;
      }
    }
  }

  function followHat(pad: RawPad, watch: AxisWatch, now: number): void {
    for (let i = 0; i < pad.axes.length; i++) {
      if (!watch.hat[i]) continue;
      const side = hatStep(pad.axes[i]!);
      const value = pad.axes[i]!;
      if (side < 0 || side % 2 === 1 || value === base!.axes[i]) {
        if (axis === i) axis = -1;
      } else if (axis !== i || value !== still) {
        axis = i;
        still = value;
        stillAt = now;
      } else if (now - stillAt >= HOLD_MS.button) accept({ axis: i, hat: side as Side }, now, value);
    }
  }

  function lookForSteering(pad: RawPad, watch: AxisWatch, now: number): void {
    const left = id() === 'steerLeft';
    const from = steer;
    const other = (i: number, value: number): boolean =>
      left || (i === from!.axis && (value - from!.rest) * (from!.left - from!.rest) < 0);
    // Coming back from the left, the wheel is still further from the middle than it is meant to be.
    if (!left) base!.axes[from!.axis] = from!.rest;
    if (!followAxes(pad, watch, now, MEANT, HOLD_MS.steer, other)) return;
    if (left) steer = { axis, left: peak, right: peak, rest: base!.axes[axis]!, complete: false };
    else {
      steer!.right = peak;
      steer!.complete = true;
    }
    next();
  }

  function lookForPress(pad: RawPad, watch: AxisWatch, now: number): void {
    const pedal = id() === 'throttle' || id() === 'brake';
    followButtons(pad, now);
    if (!pedal && button >= 0) return accept({ button }, now, 1);

    if (axis < 0 || !watch.hat[axis]) {
      const free = (i: number, value: number): boolean => {
        if (steer?.complete && i === steer.axis) return false;
        const source: Source = { axis: i, rest: base!.axes[i]!, full: value };
        const user = usedBy(source);
        if (user && Math.abs(value - base!.axes[i]!) >= MEANT_AS_BUTTON) note = `Already used: ${user}`;
        return !user;
      };
      const hold = pedal ? HOLD_MS.pedal : HOLD_MS.button;
      if (followAxes(pad, watch, now, pedal ? MEANT : MEANT_AS_BUTTON, hold, free)) {
        return accept({ axis, rest: base!.axes[axis]!, full: peak }, now, pad.axes[axis]!);
      }
    }
    // Triggers often press a button as well: the axis is the better one, so give it time to show.
    if (pedal && button >= 0 && (axis < 0 || watch.hat[axis])) {
      const down = pad.buttons[button]?.pressed === true;
      if (down) moved = 1;
      if (!down || now - buttonAt >= HOLD_MS.pedal) return accept({ button }, now, 1);
    }
    followHat(pad, watch, now);
  }

  function waitForRelease(pad: RawPad, watch: AxisWatch, now: number): void {
    const { source } = held!;
    const action = id() as SetupAction;
    moved = 1;
    if ('button' in source) {
      if (pad.buttons[source.button]?.pressed !== true || now - held!.since > LONGEST_RELEASE_MS) next();
      return;
    }
    const value = pad.axes[source.axis]!;
    if ('hat' in source) {
      if (hatStep(value) !== source.hat) next();
      return;
    }
    // A d-pad gives itself away by where it goes when it is let go.
    if (watch.hat[source.axis]) {
      const side = hatStep(source.full);
      if (side >= 0 && side % 2 === 0) actions[action] = { axis: source.axis, hat: side as Side };
      else delete actions[action];
      next();
      return;
    }
    let { rest, full } = source;
    if ((value - full) * (full - rest) > 0) full = value; // It went further after all.
    if (Math.abs(value - held!.at) > STILL + watch.noise(source.axis, now)) {
      held!.at = value;
      held!.stillAt = now;
    }
    const back = Math.abs(value - full) >= 0.6 * Math.abs(rest - full);
    const settled = back && now - held!.stillAt >= RELEASED_MS;
    // Before its first report an axis reads 0; only now do we see where it really rests.
    if (settled && Math.abs(value - full) > Math.abs(rest - full)) rest = value;
    actions[action] = held!.source = { axis: source.axis, rest, full };
    if (settled || now - held!.since > LONGEST_RELEASE_MS) next();
  }

  return {
    look(pad, watch, now) {
      if (result) return;
      base ??= {
        axes: Array.from(pad.axes),
        heard: Array.from(pad.axes, (_, i) => watch.heard(i)),
        down: Array.from(pad.buttons, (b) => b.pressed === true),
      };
      if (steer) {
        // Whoever turns further after we have moved on meant that as the end.
        const value = pad.axes[steer.axis]!;
        const toLeft = Math.sign(steer.left - steer.rest);
        if ((value - steer.left) * toLeft > 0) steer.left = value;
        if (steer.complete && (value - steer.right) * toLeft < 0) steer.right = value;
      }
      // An axis reads 0 until the device first reports it. Only then do we see where a pedal lies.
      for (let i = 0; i < base.axes.length; i++) {
        if (base.heard[i] || !watch.heard(i)) continue;
        base.heard[i] = true;
        if (watch.atEnd(i) && step > 1) base.axes[i] = watch.rest[i]!;
      }
      moved = 0;
      if (held) waitForRelease(pad, watch, now);
      else if (id() === 'steerLeft' || id() === 'steerRight') lookForSteering(pad, watch, now);
      else lookForPress(pad, watch, now);
    },

    skip() {
      if (result) return;
      // One side alone is of no use.
      if (id() === 'steerLeft') step++;
      if (steer && !steer.complete) steer = null;
      next();
    },

    get status() {
      const learned = SETUP_STEPS.flatMap(({ id: of, label }) => {
        if (of === 'steerRight') return steer?.complete ? [{ label, source: `Axis ${steer.axis + 1}` }] : [];
        const source = actions[of as SetupAction];
        return source ? [{ label, source: sourceLabel(source) }] : [];
      });
      return {
        step: step + 1,
        steps: SETUP_STEPS.length,
        prompt: held ? 'Now let go' : SETUP_STEPS[step]!.prompt,
        release: held !== null,
        moved,
        note,
        learned,
      };
    },
    get result() { return result; },
  };
}
