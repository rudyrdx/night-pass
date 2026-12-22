import { smoothstep } from '../core/math';
import {
  SIM_DT,
  type Assists,
  type Controls,
  type GhostState,
  type Pose,
  type StartPose,
} from '../core/types';
import type { ControlRecording, Driver, PathRecording, RecordedOp, RespawnPoint } from './api';
import { copyPose, lerpPose, newPose } from './maths';

type Run = ControlRecording['runs'][number];

const UP = 1;
const DOWN = 2;
const ANALOG = 4;

export const newControls = (): Controls => ({
  steer: 0,
  throttle: 0,
  brake: 0,
  handbrake: 0,
  shiftUp: false,
  shiftDown: false,
  analog: false,
});

/** Adding 0 turns -0 into 0: JSON cannot tell them apart, but the simulation might. */
export function copyControls(from: Controls, out: Controls): Controls {
  out.steer = from.steer + 0;
  out.throttle = from.throttle + 0;
  out.brake = from.brake + 0;
  out.handbrake = from.handbrake + 0;
  out.shiftUp = from.shiftUp;
  out.shiftDown = from.shiftDown;
  out.analog = from.analog;
  return out;
}

const flagsOf = (c: Controls): number =>
  (c.shiftUp ? UP : 0) | (c.shiftDown ? DOWN : 0) | (c.analog ? ANALOG : 0);

/** Notes the controls of every step since the last restart. */
export class ControlRecorder {
  steps = 0;
  private runs: Run[] = [];
  private ops: RecordedOp[] = [];
  private start: StartPose = { s: 0, d: 0, speed: 0 };
  private assists!: Assists;

  begin(start: StartPose, assists: Assists): void {
    this.steps = 0;
    this.runs = [];
    this.ops = [];
    this.start = { ...start };
    this.assists = { ...assists };
  }

  add(c: Controls): void {
    this.steps++;
    const flags = flagsOf(c);
    const last = this.runs[this.runs.length - 1];
    if (
      last &&
      last[1] === c.steer &&
      last[2] === c.throttle &&
      last[3] === c.brake &&
      last[4] === c.handbrake &&
      last[5] === flags
    ) {
      last[0]++;
    } else {
      this.runs.push([1, c.steer, c.throttle, c.brake, c.handbrake, flags]);
    }
  }

  respawn(to: RespawnPoint): void {
    this.ops.push({ step: this.steps, type: 'respawn', to: { ...to, pose: { ...to.pose } } });
  }

  setAssists(assists: Assists): void {
    this.ops.push({ step: this.steps, type: 'assists', assists: { ...assists } });
  }

  snapshot(
    trackId: string,
    key: string,
    driver: Driver,
    endHash: string,
    lap: ControlRecording['lap'],
  ): ControlRecording {
    return {
      version: 1,
      trackId,
      key,
      driver,
      start: { ...this.start },
      assists: { ...this.assists },
      steps: this.steps,
      runs: this.runs.map((r) => [...r] as Run),
      ops: structuredClone(this.ops),
      lap,
      endHash,
    };
  }
}

/** Gives a recording's controls back one step at a time. */
export class ControlPlayer {
  step = 0;
  private run = 0;
  private used = 0;
  private op = 0;

  constructor(readonly recording: ControlRecording) {}

  get done(): boolean {
    return this.step >= this.recording.steps;
  }

  /** The next thing that happened before the coming step, or null. Call until null. */
  nextOp(): RecordedOp | null {
    const op = this.recording.ops[this.op];
    if (!op || op.step > this.step) return null;
    this.op++;
    return op;
  }

  next(out: Controls): Controls {
    const r = this.recording.runs[this.run]!;
    out.steer = r[1];
    out.throttle = r[2];
    out.brake = r[3];
    out.handbrake = r[4];
    out.shiftUp = (r[5] & UP) !== 0;
    out.shiftDown = (r[5] & DOWN) !== 0;
    out.analog = (r[5] & ANALOG) !== 0;
    this.step++;
    if (++this.used >= r[0]) {
      this.run++;
      this.used = 0;
    }
    return out;
  }
}

export const PATH_HZ = 30;
const STRIDE = 10;
/** A lap longer than this keeps only its first part. */
const MAX_PATH_SECONDS = 600;

/** Records the path of the current lap, 30 poses a second at exact lap times. */
export class PathRecorder {
  private readonly data = new Float32Array(MAX_PATH_SECONDS * PATH_HZ * STRIDE);
  private count = 0;
  private readonly before = newPose();
  private readonly at = newPose();
  private timeBefore = 0;
  private distanceBefore = 0;

  begin(): void {
    this.count = 0;
    this.timeBefore = 0;
    this.distanceBefore = 0;
  }

  /** `previous` and `now` are the poses at the ends of the step just taken. */
  step(previous: Pose, now: Pose, time: number, distance: number, brake: number, gear: number): void {
    const span = time - this.timeBefore;
    // The clock of a lap starts part-way through its first step.
    if (this.count === 0) lerpPose(previous, now, 1 - time / SIM_DT, this.before);
    while (this.count / PATH_HZ <= time && (this.count + 1) * STRIDE <= this.data.length) {
      const f = span > 0 ? (this.count / PATH_HZ - this.timeBefore) / span : 1;
      lerpPose(this.before, now, f, this.at);
      const o = this.count * STRIDE;
      this.data.set(this.at.position, o);
      this.data.set(this.at.orientation, o + 3);
      this.data[o + 7] = this.distanceBefore + (distance - this.distanceBefore) * f;
      this.data[o + 8] = brake;
      this.data[o + 9] = gear;
      this.count++;
    }
    copyPose(now, this.before);
    this.timeBefore = time;
    this.distanceBefore = distance;
  }

  snapshot(duration: number): PathRecording {
    return {
      hz: PATH_HZ,
      duration,
      count: this.count,
      data: this.data.slice(0, this.count * STRIDE),
    };
  }
}

/** Seconds over which the step from the end of a lap to its beginning is smoothed out. */
const JOIN = 2;

const a = newPose();
const b = newPose();

/**
 * Where a lap was at a lap time. After its end it goes round again, so that it
 * can be followed across the line. Not visible when there is nothing recorded.
 */
export function samplePath(path: PathRecording, time: number, out: GhostState): void {
  const again = time - path.duration;
  out.visible = path.count >= 2 && time >= 0 && again <= path.duration;
  if (!out.visible) return;
  if (again <= 0) return samplePoint(path, time, out);

  // The lap ended a little beside where it began: start from the end and drift over.
  samplePoint(path, path.duration, out);
  const { position } = out.pose;
  const [x, y, z] = position;
  read(path.data, 0, a);
  const left = 1 - smoothstep(0, JOIN, again);
  const dx = (x - a.position[0]) * left;
  const dy = (y - a.position[1]) * left;
  const dz = (z - a.position[2]) * left;
  samplePoint(path, again, out);
  position[0] += dx;
  position[1] += dy;
  position[2] += dz;
}

function samplePoint(path: PathRecording, time: number, out: GhostState): void {
  // The very end lies a little after the last sample: carry on in a straight line.
  const at = time * path.hz;
  const i = Math.min(Math.floor(at), path.count - 2);
  read(path.data, i, a);
  read(path.data, i + 1, b);
  lerpPose(a, b, at - i, out.pose);
  out.brake = path.data[i * STRIDE + 8]!;
}

function read(data: Float32Array, i: number, out: Pose): void {
  const o = i * STRIDE;
  for (let k = 0; k < 3; k++) out.position[k] = data[o + k]!;
  for (let k = 0; k < 4; k++) out.orientation[k] = data[o + 3 + k]!;
}
