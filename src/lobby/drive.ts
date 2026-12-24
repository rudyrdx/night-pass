import { SIM_HZ, type Assists, type Controls, type Pose, type SimEvent, type Track, type VehicleSim } from '../core/types';
import { POWER } from '../game/car';
import { copyPose, lerpPose, newPose } from '../game/maths';
import { copyControls, newControls } from '../game/recording';
import { createVehicleSim } from '../sim';
import { captureVehicle, matchesVehicleSettings, restoreVehicle } from '../sim/checkpoint';
import { Commands, RESET_GAP, WINDOW } from './commands';
import type { LobbyRole } from './coordination';
import { PoseBuffer } from './interpolation';
import type { OpponentPose } from './opponent';
import { correction, inputs, pose, readCorrection, readInputs, readPose, type Command, type Correction } from './packets';

const SEND_EVERY = SIM_HZ / 30;
const CONFIRM_EVERY = SIM_HZ / 10;
const COPY_TRIES = 10; // One second of confirmations.
/** Between two replays of the pending inputs. Confirmations come every 12 ticks unless something is wrong. */
const REPLAY_GAP = SIM_HZ / 20;
const LAST_TICK = 2 ** 31; // Leaves 200 days before the 32 bits on the wire are full.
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
  private replayAt = 0;
  private waiting = false;
  private resetAt = -RESET_GAP;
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
      // The next guest follows this count. A nearly full one from the old owner would end that drive early.
      this.tick = Math.min(this.checkpoint.tick, LAST_TICK);
      this.generation = this.checkpoint.generation;
      this.snap();
    }
    this.role = role;
    this.epoch = epoch;
    this.link = this.other = this.checkpoint = undefined;
    this.pending.length = 0;
    this.buffer.clear();
    this.commands = new Commands();
    this.sequence = this.otherGeneration = this.uncopied = this.cycle = this.replayAt = 0;
    this.waiting = false;
    this.resetAt = -RESET_GAP;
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
    // The owner drives two commands in a tick at most, and only a few that were never sent, to fill a gap.
    if (prev && (state.tick <= prev.tick || state.ack < prev.ack || state.generation < prev.generation ||
        state.ack - prev.ack > 2 * (state.tick - prev.tick))) return false;
    if (state.ack > this.sequence + WINDOW) return false;
    this.checkpoint = state;
    this.tick = state.tick;
    this.pending.splice(0, state.ack - (prev?.ack ?? 0));
    this.sequence = Math.max(state.ack, this.sequence);
    // A replay costs up to WINDOW steps of the car, several times that off the road. From a burst only the newest
    // state is worth it, once its turn has come. Without this a hostile owner could stop the guest's page.
    this.waiting = true;
    if (!prev || this.cycle >= this.replayAt) this.replay(!prev);
    return true;
  }

  /** Put the car where the owner confirmed it and repeat what the owner had not seen yet. */
  private replay(first = false) {
    const state = this.checkpoint!;
    this.waiting = false;
    this.replayAt = this.cycle + REPLAY_GAP;
    copyPose(this.car.state, this.old);
    const was = this.generation;
    this.generation = state.generation;
    // Only repeat unacknowledged commands. Never replay effects or transmit these commands again here.
    restoreVehicle(this.car, state.car);
    for (const cmd of this.pending) {
      this.stepCar(this.car, cmd, 'guest', this.silent);
      if (cmd.reset) this.generation++;
    }
    const pos = this.car.state.position;
    const delta = this.old.position.map((p, i) => p - pos[i]);
    this.error = Math.hypot(...delta);
    if (this.generation < was) this.resetAt = -RESET_GAP; // The reset never arrived. The driver may ask again at once.
    if (first || this.generation !== was || this.error > 2) this.snap();
    else {
      for (let i = 0; i < 3; i++) this.offset[i] += delta[i];
      if (Math.hypot(...this.offset) > 2) this.snap();
      else if (this.error > 1e-6) copyPose(this.car.state, this.before);
    }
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
    if (this.waiting && this.cycle >= this.replayAt) this.replay();
    // The same rule the owner applies to a guest, by the same count, so that both cars do the same.
    if (reset && this.role === 'guest') {
      if (this.sequence + 1 - this.resetAt < RESET_GAP) reset = false;
      else if (this.playable) this.resetAt = this.sequence + 1;
    }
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
      let respawned = false;
      for (const command of [this.commands.next(), this.commands.extra()]) {
        if (!command) continue;
        this.stepCar(this.other, command, 'guest', this.silent);
        if (!command.reset) continue;
        this.otherGeneration++;
        respawned = true;
      }
      if (this.cycle % SEND_EVERY === 0) this.send(pose(this.epoch, this.tick, this.generation, this.car.state));
      if (this.cycle % CONFIRM_EVERY === 0 || respawned) this.confirm();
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
