import { describe, it, expect } from 'vitest';
import { passOutcome } from '../../src/renderer/services/live-pass';

/**
 * The live path with Parakeet chosen: a two-second pass that heard nothing.
 *
 * Parakeet returns ok with an empty string on a quiet pass. The panel must do
 * nothing with that — no detection, no blank verse — so the last good verse
 * stays on screen. That rule is passOutcome, and this is it, tested.
 */
describe('a live pass with no words', () => {
  it('asks for nothing to change when the recogniser heard nothing', () => {
    expect(passOutcome({ ok: true, text: '' })).toEqual({ kind: 'silence' });
  });

  it('treats whitespace as nothing heard', () => {
    expect(passOutcome({ ok: true, text: '   \n\t ' })).toEqual({ kind: 'silence' });
  });

  it('hands over the words when there are words', () => {
    expect(passOutcome({ ok: true, text: '  Psalm forty six verse one  ' }))
      .toEqual({ kind: 'text', text: 'Psalm forty six verse one' });
  });

  it('reports a failed pass as a fault, which leaves the verse alone', () => {
    expect(passOutcome({ ok: false, error: 'Parakeet is not downloaded' }))
      .toEqual({ kind: 'fault', error: 'Parakeet is not downloaded' });
  });

  it('reports a pass that never answered as a fault rather than as silence', () => {
    expect(passOutcome(null)).toEqual({ kind: 'fault', error: 'The speech model gave no answer.' });
  });
});
