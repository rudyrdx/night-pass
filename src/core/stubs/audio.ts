/** Silent stand-ins for the audio and music modules. */
import type { FrameContext, GameAudio, GameMusic, SimEvent } from '../types';

export function createStubAudio(): GameAudio {
  return {
    async resume(): Promise<void> {},
    update(_frame: FrameContext): void {},
    events(_list: SimEvent[]): void {},
    setVolume(_v: number): void {},
  };
}

/** A stereo that plays nothing. `output` is a silent gain node when a context is available. */
export function createStubMusic(context?: AudioContext): GameMusic {
  const output = (context ? context.createGain() : null) as unknown as AudioNode;
  return {
    output,
    play(): void {},
    stop(): void {},
    next(): void {},
    tracks: [],
    current: null,
  };
}
