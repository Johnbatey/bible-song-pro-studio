/**
 * The gate between a transcript and the verse detector.
 *
 * Interim transcripts arrive faster than a detection pass takes, and every one
 * of them asks the main process to look for a verse. This decides what is
 * asked and what is thrown away.
 *
 * It lives here rather than inside LiveScripturePanel so the latency harness
 * (scripts/verify-live-scripture-latency.cjs) can drive the same code the panel
 * runs, with a simulated clock and a simulated detector.
 */
export interface DetectionGateOptions {
  /**
   * Runs one detection. Resolves when the main process answers.
   * `text` is the utterance window, `isFinal` says whether the recogniser has
   * settled it.
   */
  run: (text: string, isFinal: boolean) => Promise<void>;
}

export interface DetectionGateStats {
  /** Jobs running now. */
  inFlight: number;
  /** The most jobs that ever ran at the same time. */
  maxInFlight: number;
  /** Jobs waiting for the one in flight to finish. */
  queued: number;
  /** The most jobs that ever waited. */
  maxQueued: number;
  /** Jobs started. */
  started: number;
}

export function createDetectionGate(options: DetectionGateOptions) {
  let inFlight = 0;
  let maxInFlight = 0;
  let started = 0;

  function request(text: string, isFinal: boolean): void {
    started += 1;
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    void options.run(text, isFinal).finally(() => {
      inFlight -= 1;
    });
  }

  function stats(): DetectionGateStats {
    return { inFlight, maxInFlight, queued: 0, maxQueued: 0, started };
  }

  return { request, stats };
}
