import { describe, expect, it } from 'vitest';
import type { Track } from '../../src/core/types';
import type { GameSettings } from '../../src/game';
import { Environment, RainSensor, Wiper, enclosedAt } from '../../src/game/env';
import { makeTrack } from './setup';

const withZones = (zones: Track['zones']): Track => ({ ...makeTrack(), length: 1000, closed: true, zones });
const settings = (rain: number) => ({ rain, mist: 0.5 }) as GameSettings;

describe('tunnels', () => {
  const track = withZones([
    { kind: 'tunnel', startS: 200, endS: 300 },
    { kind: 'gallery', startS: 500, endS: 600 },
    { kind: 'bridge', startS: 700, endS: 800 },
  ]);

  it('closes in smoothly at the portal', () => {
    expect(enclosedAt(track, 150)).toBe(0);
    expect(enclosedAt(track, 200)).toBeCloseTo(0.5, 5);
    expect(enclosedAt(track, 250)).toBe(1);
    let last = 0;
    for (let s = 180; s < 220; s += 0.25) {
      const now = enclosedAt(track, s);
      expect(now).toBeGreaterThanOrEqual(last);
      expect(now - last).toBeLessThan(0.03);
      last = now;
    }
    expect(enclosedAt(track, 550)).toBeGreaterThan(0.3);
    expect(enclosedAt(track, 550)).toBeLessThan(1);
    expect(enclosedAt(track, 750)).toBe(0);
  });

  it('handles a tunnel across the start of the course', () => {
    const seam = withZones([{ kind: 'tunnel', startS: 950, endS: 60 }]);
    expect(enclosedAt(seam, 999.9)).toBe(1);
    expect(enclosedAt(seam, 0)).toBe(1);
    expect(enclosedAt(seam, 500)).toBe(0);
    expect(enclosedAt(seam, 60)).toBeCloseTo(0.5, 5);
  });

  it('keeps the rain out', () => {
    const env = new Environment(track);
    env.update(settings(0.6), 100, 1 / 60, true);
    expect(env.state.rain).toBeCloseTo(0.6);
    const outside = env.state.mist;
    env.update(settings(0.6), 250, 1 / 60, true);
    expect(env.state.rain).toBe(0);
    // Haze gathers inside.
    expect(env.state.mist).toBeGreaterThan(outside);
    expect(env.state.mist).toBeLessThan(outside * 1.5);
  });
});

describe('wipers', () => {
  it('sweep out and back, and always finish a sweep', () => {
    const wiper = new Wiper();
    wiper.set('slow');
    let top = 0;
    for (let t = 0; t < 0.5; t += 1 / 60) {
      wiper.update(1 / 60);
      top = Math.max(top, wiper.position);
    }
    expect(wiper.direction).toBe(1);
    wiper.set('off');
    for (let t = 0; t < 3; t += 1 / 60) {
      const before = wiper.position;
      wiper.update(1 / 60);
      top = Math.max(top, wiper.position);
      expect(Math.abs(wiper.position - before)).toBeLessThan(0.08);
    }
    expect(top).toBeGreaterThan(0.99);
    expect(wiper).toMatchObject({ position: 0, direction: 0, mode: 'off' });
  });

  it('rest between sweeps when intermittent', () => {
    const wiper = new Wiper();
    wiper.set('intermittent');
    let parked = 0;
    for (let i = 0; i < 6000; i++) {
      wiper.update(1 / 60);
      if (wiper.direction === 0) parked++;
    }
    expect(parked / 6000).toBeGreaterThan(0.5);
    expect(parked / 6000).toBeLessThan(0.8);
  });

  it('go faster in heavier rain without dithering', () => {
    const sensor = new RainSensor();
    expect([0, 0.2, 0.5, 0.9, 0.5, 0.2, 0].map((r) => sensor.read(r))).toEqual([
      'off',
      'intermittent',
      'slow',
      'fast',
      'slow',
      'intermittent',
      'off',
    ]);
    sensor.read(0.5);
    expect(sensor.read(0.31)).toBe(sensor.read(0.29));
  });

  it('park in a tunnel after a sweep or two and start again in the rain', () => {
    const track = withZones([{ kind: 'tunnel', startS: 200, endS: 400 }]);
    const env = new Environment(track);
    const sweeps = (from: number, to: number) => {
      let count = 0;
      let was = env.state.wiperDirection;
      for (let s = from; s < to; s += 25 / 60) {
        env.update(settings(0.5), s, 1 / 60, true);
        if (was !== 1 && env.state.wiperDirection === 1) count++;
        was = env.state.wiperDirection;
      }
      return count;
    };
    expect(sweeps(0, 200)).toBeGreaterThan(4);
    expect(sweeps(200, 300)).toBeLessThanOrEqual(2);
    expect(sweeps(300, 395)).toBe(0);
    expect(env.state.wiper).toBe(0);
    expect(sweeps(395, 500)).toBeGreaterThan(1);
  });
});
