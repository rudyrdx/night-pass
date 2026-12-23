/**
 * The car stereo. Two tapes of original electronic music, written as Strudel
 * pattern code and synthesised while they play. No audio files.
 *
 *   const music = await createMusic({ context, tape: 'synthwave' });
 *   music.output.connect(carStereoInput);
 *   music.play();
 *
 * Licence: Strudel is AGPL-3.0-or-later, so any build that contains this
 * module is AGPL-3.0-or-later as a whole.
 */
import { addWorklet, PAUSES } from '../core/net.ts';
import type { FromBaker, ToBaker } from './bake.worker.ts';
import { Deck, TAPE_NAMES } from './deck.ts';
import type { TapeName, TrackInfo } from './song.ts';
import type { FromWorklet, ToWorklet } from './worklet.ts';
import workletUrl from './worklet.ts?worker&url';

export type { TapeName, TrackInfo } from './song.ts';

export interface MusicOptions {
  /** The game's AudioContext. Without one, the module makes its own. */
  context?: BaseAudioContext;
  /** 0..1, default 1. The knob on the stereo; the mix level belongs to the audio module. */
  volume?: number;
  /** Which tape is in the deck, default `trance`. */
  tape?: TapeName;
  /** Which track of that tape comes first, default 0. */
  track?: number;
}

export interface Music {
  /** Stereo, about -14 LUFS, peaks at or under -1 dB. One AudioWorkletNode. Not connected to anything. */
  readonly output: AudioNode;
  /** The tapes there are: `trance` (the mountain) and `synthwave` (the city). */
  readonly tapes: readonly TapeName[];
  /** The tape in the deck. */
  readonly tape: TapeName;
  /**
   * Swap the tape. The new one starts at its first track; if the music was
   * playing it keeps playing. Asking for the tape already in does nothing.
   */
  setTape(tape: TapeName): void;
  /** The tracks of any tape, in the deck or not. */
  tracksOf(tape: TapeName): readonly TrackInfo[];
  /** The tracks of the tape in the deck. */
  readonly tracks: readonly TrackInfo[];
  /** The track in the deck: one of `tracks`. */
  readonly current: TrackInfo;
  /** Where the tape is; `index` counts within `tracks`. Updated in place, once a bar. */
  readonly position: Readonly<{ playing: boolean; index: number; bar: number; section: string }>;
  /** Resolves once the first track can sound. play() may be called earlier; it starts when ready. */
  readonly ready: Promise<void>;
  /** Carries on where stop() left off. */
  play(): void;
  stop(): void;
  /** The next track on the same tape; after the last, the first. */
  next(): void;
  /** 0..1. */
  setVolume(volume: number): void;
  /**
   * Optional link to the driving: 0 at a standstill .. 1 at speed. Opens a
   * gentle low-pass from about 4 kHz to fully open. Leave it alone and the
   * music is simply open. Safe to call every frame.
   */
  setOpen(open: number): void;
  dispose(): void;
}

export async function createMusic(opts: MusicOptions = {}): Promise<Music> {
  const deck = new Deck(opts.tape, opts.track);
  const context = opts.context ?? new AudioContext();
  await addWorklet(context, workletUrl);
  const node = new AudioWorkletNode(context, 'night-pass-music', { numberOfInputs: 0, outputChannelCount: [2] });
  const send = (m: ToWorklet, transfer: Transferable[] = []) => node.port.postMessage(m, transfer);
  const volume = node.parameters.get('volume')!;
  const open = node.parameters.get('open')!;
  volume.value = Math.max(0, Math.min(1, opts.volume ?? 1));

  let settle!: { resolve(): void; reject(e: Error): void };
  const ready = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
  // The game runs without music; whoever cares can still await it.
  ready.catch(() => {});

  // One worker at a time, for the one track that is wanted next.
  let baking: { id: number; worker: Worker; hurry: boolean } | null = null;
  let haveKit = false;
  /** Times in a row that the worker's script did not arrive. */
  let missed = 0;
  const prepare = (): void => {
    const id = deck.wanted;
    if (id < 0) return;
    const hurry = id === deck.id;
    if (baking) {
      if (baking.id === id) {
        if (hurry && !baking.hurry) {
          baking.hurry = true;
          baking.worker.postMessage({ type: 'hurry' } satisfies ToBaker);
        }
        return;
      }
      // Busy with something no longer needed first. Only a silent deck is worth dropping it for.
      if (!hurry) return;
      baking.worker.terminate();
      baking = null;
    }
    const worker = new Worker(new URL('./bake.worker.ts', import.meta.url), { type: 'module' });
    baking = { id, worker, hurry };
    worker.onmessage = (e: MessageEvent<FromBaker>) => {
      const m = e.data;
      missed = 0;
      if (m.type === 'kit') {
        haveKit = true;
        // Handed over, not copied: the copy would be made on the audio thread and cost it several blocks.
        send(m, [...new Set(Object.values(m.kit).flatMap((d) => [d.l.buffer, d.r.buffer]))]);
        return;
      }
      send(m, [m.song.events.buffer]);
      deck.setBaked(m.id);
      worker.terminate();
      baking = null;
      prepare();
    };
    worker.onerror = (e) => {
      // Without a message it was the script that did not arrive. Code that fails would fail the same way again.
      const pause = e.message ? undefined : PAUSES[missed++];
      if (pause !== undefined) {
        baking = null;
        setTimeout(prepare, pause);
        return;
      }
      console.error('music: could not prepare a track:', e.message ?? 'its script did not arrive');
      settle.reject(new Error(e.message));
    };
    worker.postMessage({ type: 'bake', id, hurry, ...(haveKit ? {} : { drums: context.sampleRate }) } satisfies ToBaker);
  };

  const select = (): void => {
    send({ type: 'select', id: deck.id, order: deck.order });
    prepare();
  };
  node.port.onmessage = (e: MessageEvent<FromWorklet>) => {
    const m = e.data;
    if (m.type === 'song') {
      settle.resolve();
      return;
    }
    deck.heard(m.id, m.bar);
    prepare();
  };
  select();

  let lastOpen = 1;
  return {
    output: node,
    tapes: TAPE_NAMES,
    get tape() {
      return deck.tape;
    },
    setTape(tape) {
      if (deck.setTape(tape)) select();
    },
    tracksOf: (tape) => deck.tracksOf(tape),
    get tracks() {
      return deck.tracks;
    },
    get current() {
      return deck.current;
    },
    position: deck.position,
    ready,
    play() {
      deck.position.playing = true;
      send({ type: 'play' });
    },
    stop() {
      deck.position.playing = false;
      send({ type: 'stop' });
    },
    next() {
      deck.next();
      select();
    },
    setVolume(v) {
      volume.value = Math.max(0, Math.min(1, v));
    },
    setOpen(v) {
      const x = Math.max(0, Math.min(1, v));
      if (Math.abs(x - lastOpen) < 0.02 && !(x === 1 && lastOpen !== 1)) return;
      lastOpen = x;
      open.value = x;
    },
    dispose() {
      baking?.worker.terminate();
      node.disconnect();
      node.port.close();
    },
  };
}
