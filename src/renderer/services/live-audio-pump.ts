/**
 * The pump between the microphone and the on-device transcriber.
 *
 * The capture worklet hands the panel 64 ms frames. A recogniser wants a
 * couple of seconds, so frames are collected until a chunk is ready and the
 * whole collection is transcribed as one pass.
 *
 * What waits is bounded on purpose. A pass costs time, and the microphone
 * does not pause for it, so audio always arrives while one is running. Keeping
 * all of it is how the first pass after a cold model load came to carry eight
 * seconds of speech, and how a pass that is slower than the microphone came to
 * carry a hundred: each pass is longer than the last, and the answer arrives
 * minutes after the words. So the newest chunks are kept and the oldest are
 * dropped, which loses the tail end of a speech that was already stale and
 * never loses what the speaker is saying now.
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
  /**
   * How many chunks may wait for the pass in flight. Audio older than that is
   * dropped rather than queued. Infinity disables the bound, which is the
   * behaviour this replaced and what scripts/verify-live-scripture-latency.cjs
   * runs as its control.
   */
  maxPendingChunks?: number;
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
  const pendingChunks = Math.max(1, options.maxPendingChunks ?? 2);
  /* A frame boundary, not a sample boundary: dropping part of a 64 ms frame
     buys nothing, and a whole frame is the unit the capture hands over. */
  const capSamples = Number.isFinite(pendingChunks) ? pendingChunks * chunkSamples : Infinity;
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

  /** Drops the oldest waiting audio until the backlog is inside its bound. */
  function trim(): void {
    if (!Number.isFinite(capSamples)) return;
    while (samples > capSamples && pending.length > 0) {
      const oldest = pending.shift() as Float32Array;
      samples -= oldest.length;
      dropped += oldest.length;
    }
  }

  /**
   * One pass over everything waiting, then another if the microphone has since
   * filled a chunk. Ignored while a pass is already running: that pass runs
   * this loop when it returns, so a second one can never start beside it.
   */
  async function drain(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      while (samples >= chunkSamples) {
        const audio = merge();
        pending = [];
        samples = 0;
        passes += 1;
        if (audio.length > maxPass) maxPass = audio.length;
        await options.run(audio);
      }
    } finally {
      busy = false;
    }
  }

  function push(frames: Float32Array): void {
    if (!frames || frames.length === 0) return;
    pending.push(frames);
    samples += frames.length;
    trim();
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
