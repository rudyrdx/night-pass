import { SIM_HZ, type Assists, type Controls, type Pose, type SimEvent, type Track, type VehicleSim } from '../core/types';
import { POWER } from '../game/car';
import { copyPose, lerpPose, newPose } from '../game/maths';
import { copyControls, newControls } from '../game/recording';
import { createVehicleSim } from '../sim';
import { captureVehicle, matchesVehicleSettings, restoreVehicle } from '../sim/checkpoint';
import { Commands, WINDOW } from './commands';
import type { LobbyRole } from './coordination';
import { PoseBuffer } from './interpolation';
import type { OpponentPose } from './opponent';
import { correction, inputs, pose, readCorrection, readInputs, readPose, type Command, type Correction } from './packets';

const SEND_EVERY = SIM_HZ / 30;
const CONFIRM_EVERY = SIM_HZ / 10;
const COPY_TRIES = 10; // One second of confirmations.
const IDLE = newControls();
export interface Link {
  sendFast(bytes: ArrayBuffer): boolean;
  sendReliable(bytes: ArrayBuffer): boolean;
}

/** Two-car free drive. Only the host simulates the other seat. Guests never send poses. */
export class Drive {
  private other?: VehicleSim;
  private link?: Link;
  private commands = new Commands();
  private readonly pending: Command[] = [];
  private checkpoint?: Correction;
  private readonly buffer = new PoseBuffer();
  private readonly before = newPose();
  private readonly old = newPose();
  private readonly offset = [0, 0, 0];
  private readonly silent: SimEvent[] = [];
  private otherGeneration = 0;
  private uncopied = 0;
  private sequence = 0;
  private generation = 0;
  private cycle = 0;
  private epoch = 0;
  private role: LobbyRole;
  private tick = 0;
  private drops = 0;
  private resets = 0;
  private bytesSent = 0;
  private bytesReceived = 0;
  private error = 0;
  readonly controls = newControls();
  readonly events: SimEvent[] = [];
  cut = true;

  constructor(private readonly track: Track, readonly car: VehicleSim, private readonly rules: Assists, role: LobbyRole) {
    this.role = role;
    this.initialize(car, role);
    copyPose(car.state, this.before);
  }

  private grid(role: LobbyRole) {
    return role === 'host' ? { s: this.track.gridS + 8, d: -0.6 } : { s: this.track.gridS, d: 0.6 };
  }

  private initialize(sim: VehicleSim, role: LobbyRole) {
    sim.setPower?.(POWER.standard);
    sim.setAssists(this.rules);
    sim.reset(this.grid(role));
    sim.drainEvents(this.silent);
    this.silent.length = 0;
  }

  /** Every new pairing gets new channels, command numbers and presentation history. */
  membership(epoch: number, role: LobbyRole) {
    if (epoch <= this.epoch) return;
    if (role !== this.role) {
      if (role !== 'host' || !this.checkpoint) throw new Error('No confirmed car to take over.');
      // Only the surviving seat matters in free drive. Never promote speculative input.
      restoreVehicle(this.car, this.checkpoint.car);
      this.tick = this.checkpoint.tick;
      this.generation = this.checkpoint.generation;
      this.snap();
    }
    this.role = role;
    this.epoch = epoch;
    this.link = this.other = this.checkpoint = undefined;
    this.pending.length = 0;
    this.buffer.clear();
    this.commands = new Commands();
    this.sequence = this.otherGeneration = this.uncopied = this.cycle = 0;
  }

  connect(link: Link) {
    this.link = link;
    if (this.role === 'host') {
      this.other = createVehicleSim(this.track);
      this.initialize(this.other, 'guest');
      this.confirm();
    }
  }

  disconnect() {
    this.link = this.other = undefined;
    this.buffer.clear();
  }

  private send(bytes: ArrayBuffer, reliable = false) {
    const ok = reliable ? this.link?.sendReliable(bytes) : this.link?.sendFast(bytes);
    if (ok) this.bytesSent += bytes.byteLength;
    else this.drops++;
    return ok;
  }

  /** A guest's car that cannot be copied must not cost the owner the room. Skip that confirmation and drive on. */
  private copyOther(other: VehicleSim) {
    try {
      const car = captureVehicle(other);
      this.uncopied = 0;
      return car;
    } catch (error) {
      if (this.uncopied++ === 0) console.warn('[lobby] could not copy the guest car, trying again', error);
      if (this.uncopied < COPY_TRIES) {
        this.drops++;
        return;
      }
    }
    // The guest is waiting for a confirmation by now. The grid is the one state that can always be copied.
    this.initialize(other, 'guest');
    this.otherGeneration++;
    this.uncopied = 0;
    return captureVehicle(other);
  }

  private confirm() {
    if (!this.other) return;
    const car = this.copyOther(this.other);
    if (!car) return;
    const state = { tick: this.tick, ack: this.commands.ack, generation: this.otherGeneration, car };
    if (this.send(correction(this.epoch, state), true)) return this.tick;
  }

  finalTick() {
    return this.role === 'host' ? this.confirm() : this.checkpoint?.tick;
  }

  private snap() {
    this.cut = true;
    this.events.length = 0;
    this.offset.fill(0);
    copyPose(this.car.state, this.before);
  }

  fast(bytes: ArrayBuffer, now: number) {
    if (!this.link) return;
    this.bytesReceived += bytes.byteLength;
    if (this.role === 'host') {
      const batch = readInputs(bytes, this.epoch);
      if (batch) this.commands.add(batch.first, batch.commands);
    } else {
      const remote = readPose(bytes, this.epoch);
      if (remote) this.buffer.push(remote, now);
    }
  }

  /** True only on acceptance of a usable recovery checkpoint. */
  reliable(bytes: ArrayBuffer): boolean {
    if (!this.link) return false;
    this.bytesReceived += bytes.byteLength;
    if (this.role === 'host') {
      const copy = readInputs(bytes, this.epoch);
      if (copy?.commands.length === 1) {
        const [cmd] = copy.commands;
        if (cmd.reset || cmd.shiftDown || cmd.shiftUp) this.commands.add(copy.first, copy.commands);
      }
      return false;
    }
    const state = readCorrection(bytes, this.epoch);
    const prev = this.checkpoint;
    if (!state || !matchesVehicleSettings(state.car, this.rules, POWER.standard)) return false;
    if (prev && (state.tick <= prev.tick || state.ack < prev.ack || state.generation < prev.generation ||
        state.ack - prev.ack > state.tick - prev.tick)) return false;
    copyPose(this.car.state, this.old);
    const was = this.generation;
    this.checkpoint = state;
    this.tick = state.tick;
    this.generation = state.generation;
    this.pending.splice(0, state.ack - (prev?.ack ?? 0));
    this.sequence = Math.max(state.ack, this.sequence);
    // Only repeat unacknowledged commands. Never replay effects or transmit these commands again here.
    restoreVehicle(this.car, state.car);
    for (const cmd of this.pending) {
      this.stepCar(this.car, cmd, 'guest', this.silent);
      if (cmd.reset) this.generation++;
    }
    const pos = this.car.state.position;
    const delta = this.old.position.map((p, i) => p - pos[i]);
    this.error = Math.hypot(...delta);
    if (!prev || this.generation !== was || this.error > 2) this.snap();
    else {
      for (let i = 0; i < 3; i++) this.offset[i] += delta[i];
      if (Math.hypot(...this.offset) > 2) this.snap();
      else if (this.error > 1e-6) copyPose(this.car.state, this.before);
    }
    return true;
  }

  private stepCar(sim: VehicleSim, command: Command, role: LobbyRole, events: SimEvent[]) {
    if (command.reset) sim.reset(this.grid(role));
    sim.step(command);
    sim.drainEvents(events);
    if (events === this.silent) events.length = 0;
  }

  get playable() {
    return this.role === 'host' || !!(this.link && this.checkpoint && this.pending.length < WINDOW);
  }

  step(controls: Controls, reset: boolean) {
    this.cycle++;
    if (this.playable) {
      const command = { ...copyControls(controls, this.controls), reset };
      copyPose(this.car.state, this.before);
      this.stepCar(this.car, command, this.role, this.events);
      if (reset) {
        this.generation++;
        this.resets++;
        this.snap();
      }
      if (this.role === 'guest') {
        this.sequence++;
        this.pending.push(command);
        // Duplicate isolated edges immediately. Both channels share the same deadline and deduplication.
        if (reset || command.shiftUp || command.shiftDown) this.send(inputs(this.epoch, this.sequence, [command]), true);
      }
    } else {
      // The draw clock keeps cycling while prediction waits. Hold the current
      // pose instead of repeatedly interpolating the last step. Keep pending inputs.
      copyPose(this.car.state, this.before);
      copyControls(IDLE, this.controls);
    }
    if (this.role === 'host') {
      this.tick++;
      if (!this.other) return;
      const command = this.commands.next();
      if (command) {
        this.stepCar(this.other, command, 'guest', this.silent);
        if (command.reset) this.otherGeneration++;
      }
      if (this.cycle % SEND_EVERY === 0) this.send(pose(this.epoch, this.tick, this.generation, this.car.state));
      if (this.cycle % CONFIRM_EVERY === 0 || command?.reset) this.confirm();
    } else if (this.link && this.pending.length && this.cycle % SEND_EVERY === 0) {
      this.send(inputs(this.epoch, this.sequence, this.pending));
    }
  }

  present(alpha: number, dt: number, out: Pose) {
    lerpPose(this.before, this.car.state, alpha, out);
    const decay = Math.exp(-dt * 20);
    for (let i = 0; i < 3; i++) {
      out.position[i] += this.offset[i];
      this.offset[i] *= decay;
    }
  }

  opponent(now: number): OpponentPose | null {
    if (this.role === 'guest') return this.buffer.sample(now);
    const car = this.other?.state;
    if (!car) return null;
    const { position, orientation, wheels, brake } = car;
    return { position, orientation, brake, steerAngle: (wheels[0].steerAngle + wheels[1].steerAngle) / 2 };
  }

  stats() {
    return {
      tick: this.tick, ack: this.checkpoint?.ack ?? this.commands.ack, pending: this.pending.length,
      missing: this.commands.gaps, resets: this.resets, generation: this.generation,
      checkpoint: this.checkpoint?.tick ?? null, correctionMetres: this.error, skipped: this.drops,
      bytesSent: this.bytesSent, bytesReceived: this.bytesReceived,
    };
  }
}
