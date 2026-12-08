/**
 * The pump between the microphone and the on-device transcriber.
 *
 * The capture worklet hands the panel 64 ms frames. A recogniser wants a
 * couple of seconds, so frames are collected until a chunk is ready and the
 * whole collection is transcribed as one pass.
 *
 * It lives here rather than inside LiveScripturePanel so the latency harness
 * (scripts/verify-live-scripture-latency.cjs) can drive the same code the
 * panel runs, with a simulated clock and a simulated recogniser.
 */
export interface LiveAudioPumpOptions {
  /** Sample rate of the frames, in Hz. */
  sampleRate: number;
  /** How much audio one pass gets, in seconds. */
  chunkSeconds: number;
  /** Runs one pass. Resolves when the transcript for that audio is back. */
  run: (audio: Float32Array) => Promise<void>;
}

export interface LiveAudioPumpStats {
  /** Passes that have finished. */
  passes: number;
  /** Whether a pass is running now. */
  busy: boolean;
  /** Audio waiting for the recogniser, in seconds. */
  pendingSeconds: number;
  /** The most audio that ever waited, in seconds. */
  maxPendingSeconds: number;
  /** The largest pass that was handed to the recogniser, in seconds. */
  maxPassSeconds: number;
  /** Audio discarded instead of transcribed, in seconds. */
  droppedSeconds: number;
}

export function createLiveAudioPump(options: LiveAudioPumpOptions) {
  const chunkSamples = Math.max(1, Math.round(options.sampleRate * options.chunkSeconds));
  let pending: Float32Array[] = [];
  let samples = 0;
  let busy = false;
  let passes = 0;
  let maxPending = 0;
  let maxPass = 0;
  let dropped = 0;

  /** Every waiting frame as one buffer, oldest first. */
  function merge(): Float32Array {
    const merged = new Float32Array(samples);
    let offset = 0;
    for (const frame of pending) {
      merged.set(frame, offset);
      offset += frame.length;
    }
    return merged;
  }

  /** One pass over everything waiting. Ignored while a pass is already running. */
  async function drain(): Promise<void> {
    if (busy || samples === 0) return;
    busy = true;
    const audio = merge();
    pending = [];
    samples = 0;
    passes += 1;
    if (audio.length > maxPass) maxPass = audio.length;
    try {
      await options.run(audio);
    } finally {
      busy = false;
    }
  }

  function push(frames: Float32Array): void {
    if (!frames || frames.length === 0) return;
    pending.push(frames);
    samples += frames.length;
    if (samples > maxPending) maxPending = samples;
    if (samples >= chunkSamples) void drain();
  }

  /** Throws away audio that was captured but never transcribed. */
  function reset(): void {
    pending = [];
    samples = 0;
  }

  function stats(): LiveAudioPumpStats {
    return {
      passes,
      busy,
      pendingSeconds: samples / options.sampleRate,
      maxPendingSeconds: maxPending / options.sampleRate,
      maxPassSeconds: maxPass / options.sampleRate,
      droppedSeconds: dropped / options.sampleRate,
    };
  }

  return { push, drain, reset, stats };
}
