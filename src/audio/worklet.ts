/**
 * The one AudioWorklet module. Two processors:
 *   np-engine  recorded engine cycles locked to rpm (dsp/engine.ts)
 *   np-camera  the camera microphone and its level control (dsp/camera.ts)
 */
import type { EngineBank } from './dsp/bank.ts';
import { CameraMic, type CameraMicSettings } from './dsp/camera.ts';
import { EngineSynth, type EngineInputs } from './dsp/engine.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: unknown): void;

type Params = Record<string, Float32Array>;
const last = (p: Float32Array): number => p[p.length - 1]!;

const kRate = (name: string, defaultValue: number, minValue: number, maxValue: number) => ({
  name, defaultValue, minValue, maxValue, automationRate: 'k-rate' as const,
});

class EngineProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      kRate('rpm', 850, 0, 12000),
      kRate('load', 0, -1, 1),
      kRate('limiter', 0, 0, 1),
      kRate('cut', 0, 0, 1),
      kRate('running', 0, 0, 1),
      kRate('free', 0, 0, 1),
    ];
  }
  private readonly synth: EngineSynth;
  private readonly input: EngineInputs = { rpm: 850, load: 0, limiter: 0, cut: 0, running: 0, free: 0 };

  constructor(options: { processorOptions: { bank: EngineBank; seed?: number } }) {
    super();
    this.synth = new EngineSynth(options.processorOptions.bank, sampleRate, options.processorOptions.seed);
  }

  process(_in: Float32Array[][], outputs: Float32Array[][], p: Params): boolean {
    const out = outputs[0]![0]!;
    this.input.rpm = last(p['rpm']!);
    this.input.load = last(p['load']!);
    this.input.limiter = last(p['limiter']!);
    this.input.cut = last(p['cut']!);
    this.input.running = last(p['running']!);
    this.input.free = last(p['free']!);
    this.synth.process(out, out.length, this.input);
    return true;
  }
}

class CameraProcessor extends AudioWorkletProcessor {
  private readonly mic: CameraMic;
  private readonly silence = new Float32Array(1024);
  private readonly meter: boolean;
  private blocks = 0;

  constructor(options: { processorOptions: { settings: CameraMicSettings; meter: boolean } }) {
    super();
    this.mic = new CameraMic(sampleRate, options.processorOptions.settings);
    this.meter = options.processorOptions.meter;
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]!;
    const out = outputs[0]!;
    const l = input[0] ?? this.silence;
    const r = input[1] ?? l;
    const tl = inputs[1]?.[0] ?? this.silence;
    const tr = inputs[1]?.[1] ?? tl;
    this.mic.process(l, r, tl, tr, out[0]!, out[1]!, out[0]!.length);
    if (this.meter && ++this.blocks % 24 === 0) this.port.postMessage([this.mic.levelDb, this.mic.gainDb]);
    return true;
  }
}

registerProcessor('np-engine', EngineProcessor);
registerProcessor('np-camera', CameraProcessor);
