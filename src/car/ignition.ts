/**
 * Warning lamps and rev needle around starting the engine: before it runs
 * every warning lamp is lit and the needle rests; when it catches the lamps go
 * out one after the other within half a second and the needle climbs to idle.
 * The dial lighting itself stays constant throughout.
 */
import type { FrameContext, VehicleInfo } from '../core/types';

export class Electrics {
  /** Warning lamps the start-up check wants on, 0 or 1. */
  battery = 0;
  oil = 0;
  brake = 0;
  abs = 0;
  traction = 0;
  /** What the rev counter should show, rpm, and how fast its needle follows, 1/s. */
  revs = 0;
  needleRate = 16;
  /** The engine is turning by itself: things buzz. */
  alive = true;

  constructor(private readonly info: VehicleInfo) {}

  update(frame: FrameContext): void {
    const engine = frame.vehicle.engine;
    const ignition = frame.ignition;
    const started = ignition ? ignition.state === 'running' : engine.running;
    // Seconds since the engine caught. Without ignition data: long ago.
    const time = !started ? 0 : ignition ? ignition.time : 60;
    this.alive = started && engine.running;
    this.battery = !this.alive || time < 0.04 ? 1 : 0;
    this.brake = time < 0.1 ? 1 : 0;
    // Oil pressure takes a moment to build; the ABS box finishes its self-test last.
    this.oil = !this.alive || engine.rpm < this.info.idleRpm * 0.55 || time < 0.28 ? 1 : 0;
    this.traction = time < 0.34 ? 1 : 0;
    this.abs = time < 0.42 ? 1 : 0;
    this.revs = started ? engine.rpm : 0;
    this.needleRate = started && time < 1 ? 5 + 11 * time : 16;
  }
}
