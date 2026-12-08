/**
 * The gate between a transcript and the verse detector.
 *
 * Interim transcripts arrive faster than a detection pass takes, and every one
 * of them asks the main process to look for a verse. This decides what is
 * asked and what is thrown away.
 *
 * Only one detection runs at a time, and at most one waits behind it: the
 * newest window. The main process answers detections one after another on its
 * one thread, so asking about every interim built a queue that arrival beat
 * service into — a hundred requests waiting within a minute of speech, and the
 * answer the operator saw was minutes old while every answer was still
 * correct. A window that has been superseded by the next one is worth
 * nothing, because the panel only ever shows the newest result.
 *
 * It lives here rather than inside LiveScripturePanel so the latency harness
 * (scripts/verify-live-scripture-latency.cjs) can drive the same code the panel
 * runs, with a simulated clock and a simulated detector.
 */
export interface DetectionGateOptions {
  /**
   * How many windows may wait for the detection in flight. Only the newest are
   * kept. Infinity disables the bound, which is the behaviour this replaced
   * and what scripts/verify-live-scripture-latency.cjs runs as its control.
   */
  queueDepth?: number;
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
  /** Windows dropped because a newer one arrived first. */
  superseded: number;
}

export function createDetectionGate(options: DetectionGateOptions) {
  const queueDepth = Math.max(1, options.queueDepth ?? 1);
  const queued: Array<{ text: string; isFinal: boolean }> = [];
  let running = false;
  let inFlight = 0;
  let maxInFlight = 0;
  let maxQueued = 0;
  let started = 0;
  let superseded = 0;

  /** Answers windows one at a time until the queue is empty. */
  async function pump(): Promise<void> {
    if (running) return;
    running = true;
    inFlight = 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    try {
      for (;;) {
        const job = queued.shift();
        if (!job) break;
        started += 1;
        await options.run(job.text, job.isFinal);
      }
    } finally {
      running = false;
      inFlight = 0;
    }
  }

  function request(text: string, isFinal: boolean): void {
    queued.push({ text, isFinal });
    while (queued.length > queueDepth) {
      queued.shift();
      superseded += 1;
    }
    if (queued.length > maxQueued) maxQueued = queued.length;
    if (!running) void pump();
  }

  function stats(): DetectionGateStats {
    return { inFlight, maxInFlight, queued: queued.length, maxQueued, started, superseded };
  }

  return { request, stats };
}
