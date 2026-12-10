/**
 * What one finished pass of the on-device recogniser may do to the screen.
 *
 * A pass can come back with words, with no words at all, or with a fault. The
 * difference matters in a service: Parakeet returns an empty transcript on a
 * quiet two seconds (and on some speech it cannot align), and a pass with no
 * words must change nothing — no detection, no blank verse, no cleared card.
 * The last good verse stays where the congregation can still read it until
 * there is something new to show.
 *
 * It was a condition inside LiveScripturePanel's pump callback, where no check
 * could reach it. It is a rule about the live path, so it lives here and is
 * tested directly (tests/unit/live-pass.test.ts).
 */

export interface PassResultLike {
  ok?: boolean;
  text?: string;
  error?: string;
}

export type PassOutcome =
  /** Words were heard: they may be detected and shown. */
  | { kind: 'text'; text: string }
  /** No words came back. Nothing on screen may change. */
  | { kind: 'silence' }
  /** The pass failed. The notice may say so; the verse on screen stays. */
  | { kind: 'fault'; error: string };

/** What the passes have done so far, in the numbers that show a healthy
    recogniser from one that is dropping its audio. */
export interface PassTallyStats {
  /** Passes that finished. */
  passes: number;
  /** Passes that came back with no words at all. */
  empty: number;
  /** Passes with two words or fewer. */
  short: number;
  /** Words heard across every pass that carried words. */
  words: number;
  /** Mean words per pass, to one place. About five are spoken in two seconds. */
  wordsPerPass: number;
}

/**
 * Counts the passes, without changing what any of them does.
 *
 * Parakeet returns nothing for about a third of the two-second chunks (see
 * docs/asr-engines.md), and that was invisible: a silent pass simply changed
 * nothing on screen. These numbers make it visible wherever the live stats are
 * read, and they never touch the transcript.
 */
export function createPassTally() {
  let passes = 0;
  let empty = 0;
  let short = 0;
  let words = 0;

  return {
    /** One finished pass, counted by what it may do to the screen. */
    record(outcome: PassOutcome): void {
      passes += 1;
      if (outcome.kind === 'silence') {
        empty += 1;
        short += 1;
        return;
      }
      if (outcome.kind !== 'text') return;
      const heard = outcome.text.split(/\s+/).filter(Boolean).length;
      words += heard;
      if (heard <= 2) short += 1;
    },
    stats(): PassTallyStats {
      return {
        passes,
        empty,
        short,
        words,
        wordsPerPass: passes ? Number((words / passes).toFixed(2)) : 0,
      };
    },
    reset(): void {
      passes = 0;
      empty = 0;
      short = 0;
      words = 0;
    },
  };
}

export function passOutcome(result: PassResultLike | null | undefined): PassOutcome {
  if (!result) return { kind: 'fault', error: 'The speech model gave no answer.' };
  if (result.ok === false) return { kind: 'fault', error: result.error || 'The speech model failed this pass.' };
  const text = typeof result.text === 'string' ? result.text.trim() : '';
  if (!text) return { kind: 'silence' };
  return { kind: 'text', text };
}
