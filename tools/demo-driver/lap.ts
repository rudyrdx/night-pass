/** Drives a found lap from its start pose without a break, notes the controls and measures the lap. */
import { SIM_DT } from '../../src/core/types';
import { DemoDriver } from '../../src/game/demo-driver';
import { hashState, mod } from '../../src/game/maths';
import { ControlRecorder, newControls } from '../../src/game/recording';
import { LapTimer } from '../../src/game/timing';
import { LapMeter } from './meter';
import type { Stage } from './search';
import type { Trial } from './trial';

/** The round that is stored begins this far after the start line, when nothing is left of the start. */
export const ROUND_FROM = 60;

export interface Lap {
  meter: LapMeter;
  /** Between two crossings of the start line, seconds. NaN: never got round. */
  time: number;
  startStep: number;
  endStep: number;
  /** Speed at the start of the lap and at its end, m/s. */
  start: number;
  arrival: number;
  /** From the start pose over a whole lap and on to where the stored round ends. */
  recorder: ControlRecorder;
  endHash: string;
}

export function driveLap(trial: Trial, stages: readonly Stage[]): Lap {
  const { sim, track, course } = trial;
  const { length } = track;
  let stage = 0;
  let driver = new DemoDriver(course, stages[0]!.plan);
  let left = stages[0]!.distance;
  const { s, speed } = stages[0]!.plan.seam;
  const pose = { s, d: 0, speed };
  sim.reset(pose);
  const v = sim.state;
  const recorder = new ControlRecorder();
  recorder.begin(pose, sim.getAssists());
  let time = NaN;
  let startStep = -1;
  let endStep = 0;
  let arrival = NaN;
  const timer = new LapTimer(track, {
    onStart: () => startStep < 0 && (startStep = recorder.steps - 1),
    onFinish: (t) => {
      time = t;
      endStep = recorder.steps;
      arrival = v.speed;
    },
  });
  timer.place(pose.s);
  const meter = new LapMeter(track, sim, course.bends);
  const c = newControls();
  for (let gone = 0; gone < length + ROUND_FROM + 3 && recorder.steps < 400 / SIM_DT; ) {
    // The search went from saved state to saved state: change plans exactly where it did.
    if (left <= 0 && stage + 1 < stages.length) {
      const next = new DemoDriver(course, stages[++stage]!.plan);
      Object.assign(next.memory, driver.memory);
      driver = next;
      left = stages[stage]!.distance;
    }
    const from = v.s;
    driver.drive(v, c);
    recorder.add(c);
    sim.step(c);
    const by = mod(v.s - from + length / 2, length) - length / 2;
    left -= by;
    gone += by;
    meter.add(c);
    timer.step(v.s, SIM_DT);
    if (!meter.clean && v.speed < 2) break;
  }
  return { meter, time, startStep, endStep, start: speed, arrival, recorder, endHash: hashState(v) };
}
