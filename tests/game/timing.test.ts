import { describe, expect, it } from 'vitest';
import { LapTimer, traceTime, type TimedTrack } from '../../src/game/timing';

const DT = 1 / 120;
const LOOP: TimedTrack = {
  length: 1000,
  closed: true,
  startS: 100,
  finishS: 100,
  sectorS: [400, 700],
};

/** Moves a car along the course at given speeds and notes what the clock reports. */
function drive(track: TimedTrack, from: number) {
  const log: string[] = [];
  const laps: { time: number; sectors: number[] }[] = [];
  const splits: number[] = [];
  const timer = new LapTimer(track, {
    onStart: () => log.push('start'),
    onCancel: () => log.push('cancel'),
    onSplit: (i, time) => {
      log.push(`split${i}`);
      splits.push(time);
    },
    onFinish: (time, sectors) => {
      log.push('finish');
      laps.push({ time, sectors });
    },
  });
  let at = from;
  timer.place(from);
  /** To the nearest whole step, so that the speed is exact. */
  const go = (metres: number, speed: number) => {
    const steps = Math.round(Math.abs(metres / speed) / DT);
    for (let i = 0; i < steps; i++) {
      at += Math.sign(metres) * speed * DT;
      const s = track.closed ? ((at % track.length) + track.length) % track.length : at;
      timer.step(s, DT);
    }
  };
  return { timer, log, laps, splits, go };
}

describe('lap clock', () => {
  it('waits on the grid, then times the lap and its sectors to within a fraction of a step', () => {
    const { timer, log, laps, splits, go } = drive(LOOP, 77.3);
    go(20, 31);
    expect(timer.phase).toBe('waiting');
    expect(timer.time).toBe(0);
    go(1010, 31);
    expect(log).toEqual(['start', 'split0', 'split1', 'finish', 'start']);
    expect(laps[0]!.time).toBeCloseTo(1000 / 31, 3);
    expect(splits[0]).toBeCloseTo(300 / 31, 3);
    expect(splits[1]).toBeCloseTo(600 / 31, 3);
    expect(laps[0]!.sectors.map((t) => t * 31)).toEqual([
      expect.closeTo(300, 1),
      expect.closeTo(300, 1),
      expect.closeTo(400, 1),
    ]);
    // The next lap began at the line, not at the end of the step.
    expect(timer.time).toBeCloseTo(timer.distance / 31, 3);
  });

  it('gives sectors that add up to the lap', () => {
    const { laps, go } = drive(LOOP, 90);
    go(300, 20);
    go(400, 47);
    go(320, 33);
    expect(laps).toHaveLength(1);
    expect(laps[0]!.sectors.reduce((a, b) => a + b)).toBeCloseTo(laps[0]!.time, 9);
  });

  it('undoes the start when the car rolls back over the line', () => {
    const { timer, log, laps, go } = drive(LOOP, 90);
    go(20, 20);
    go(-20, 20);
    expect(log).toEqual(['start', 'cancel']);
    expect(timer.phase).toBe('waiting');
    expect(timer.time).toBe(0);
    go(1015, 40);
    expect(log.filter((e) => e === 'finish')).toHaveLength(1);
    expect(laps[0]!.time).toBeCloseTo(1000 / 40, 3);
  });

  it('does not count the finish line twice by going back and forth over it', () => {
    const { log, laps, go } = drive(LOOP, 90);
    go(1015, 40);
    for (let i = 0; i < 3; i++) {
      go(-10, 10);
      go(10, 10);
    }
    expect(laps).toHaveLength(1);
    expect(log.slice(-7)).toEqual(['start', 'cancel', 'start', 'cancel', 'start', 'cancel', 'start']);
  });

  it('does not give a lap for driving the wrong way round', () => {
    const { laps, log, go } = drive(LOOP, 110);
    go(-1000, 40);
    expect(laps).toHaveLength(0);
    go(30, 40);
    go(-2100, 40);
    go(200, 40);
    expect(laps).toHaveLength(0);
    expect(log).not.toContain('split0');
  });

  it('keeps the first crossing of a split line', () => {
    const { splits, go } = drive(LOOP, 90);
    go(330, 30);
    go(-40, 30);
    go(400, 30);
    expect(splits).toHaveLength(2);
    expect(splits[0]).toBeCloseTo(300 / 30, 3);
  });

  it('works when the lines lie across the end of the course', () => {
    const track = { ...LOOP, startS: 950, finishS: 950, sectorS: [300, 650] };
    const { laps, splits, go } = drive(track, 940);
    go(1020, 25);
    expect(laps[0]!.time).toBeCloseTo(40, 3);
    expect(splits[0]).toBeCloseTo(350 / 25, 3);
  });

  it('starts the clock for a car standing exactly on the line', () => {
    const { log, go } = drive(LOOP, 100);
    go(5, 10);
    expect(log).toEqual(['start']);
  });

  it('stops for good at the finish of a point-to-point stage', () => {
    const { timer, laps, go } = drive(
      { length: 1200, closed: false, startS: 50, finishS: 1050, sectorS: [500] },
      20,
    );
    go(1100, 50);
    expect(laps).toHaveLength(1);
    expect(laps[0]!.time).toBeCloseTo(20, 3);
    expect(timer.phase).toBe('finished');
    expect(timer.time).toBeCloseTo(20, 3);
  });

  it('notices a jump along the course', () => {
    const { timer, go } = drive(LOOP, 90);
    go(100, 40);
    expect(timer.jumped).toBe(false);
    timer.step(500, DT);
    expect(timer.jumped).toBe(true);
  });

  it('can put the clock back to the start of a sector', () => {
    const { timer, laps, splits, go } = drive(LOOP, 90);
    go(350, 40);
    timer.placeInLap(1, 7);
    expect(timer.distance).toBe(300);
    expect(timer.time).toBe(7);
    let s = 400;
    while (s < 1099) timer.step((s += 0.25) % 1000, DT);
    timer.step(99.9, DT);
    expect(splits[1]).toBeCloseTo(7 + 300 / 30, 3);
    expect(laps).toHaveLength(0);
    timer.step(100.1, DT);
    expect(laps[0]!.time).toBeCloseTo(7 + 700 / 30, 1);
  });

  it('traces time over distance for the live delta', () => {
    const { timer, go } = drive(LOOP, 90);
    go(510, 25);
    expect(traceTime(timer.trace, 200)).toBeCloseTo(8, 2);
    expect(traceTime(timer.trace, 333)).toBeCloseTo(333 / 25, 2);
  });
});
