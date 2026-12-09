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

export function passOutcome(result: PassResultLike | null | undefined): PassOutcome {
  if (!result) return { kind: 'fault', error: 'The speech model gave no answer.' };
  if (result.ok === false) return { kind: 'fault', error: result.error || 'The speech model failed this pass.' };
  const text = typeof result.text === 'string' ? result.text.trim() : '';
  if (!text) return { kind: 'silence' };
  return { kind: 'text', text };
}
