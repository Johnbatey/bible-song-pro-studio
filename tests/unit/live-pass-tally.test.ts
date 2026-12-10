/* =========================================================================
   The pass tally
   -------------------------------------------------------------------------
   Parakeet comes back with no words for about a third of the two-second
   chunks, and a silent pass changes nothing on screen, so the fault was
   invisible. These counters make it visible without touching the transcript:
   the test asks for the four numbers the live stats report and checks that a
   silent pass is counted as empty and short, and that the word count is right.

   A real pass is three or four words over two seconds; the tally must count
   that as one pass with words, not as a short pass.
   ========================================================================= */
import { describe, it, expect } from 'vitest';
import { createPassTally, passOutcome } from '../../src/renderer/services/live-pass';

const silence = passOutcome({ ok: true, text: '   ' });
const short = passOutcome({ ok: true, text: 'and he' });
const heard = {
  ok: true,
  text: 'the Lord is my shepherd I shall not want',
};

describe('the pass tally', () => {
  it('starts at zero and reports words per pass without dividing by zero', () => {
    expect(createPassTally().stats()).toEqual({ passes: 0, empty: 0, short: 0, words: 0, wordsPerPass: 0 });
  });

  it('counts a pass that came back empty as empty and short', () => {
    const tally = createPassTally();
    tally.record(silence);

    expect(tally.stats()).toEqual({ passes: 1, empty: 1, short: 1, words: 0, wordsPerPass: 0 });
  });

  it('counts two words or fewer as short, and a full pass as words', () => {
    const tally = createPassTally();
    tally.record(short);
    tally.record(passOutcome(heard));

    const stats = tally.stats();
    expect(stats.passes).toBe(2);
    expect(stats.empty).toBe(0);
    expect(stats.short).toBe(1);
    /* "and he" plus "the Lord is my shepherd I shall not want": eleven words
       over two passes. */
    expect(stats.words).toBe(11);
    expect(stats.wordsPerPass).toBe(5.5);
  });

  it('does not count a fault as an empty pass', () => {
    const tally = createPassTally();
    tally.record(passOutcome({ ok: false, error: 'model failed' }));

    expect(tally.stats()).toEqual({ passes: 1, empty: 0, short: 0, words: 0, wordsPerPass: 0 });
  });

  it('resets to zero when a run ends', () => {
    const tally = createPassTally();
    tally.record(passOutcome(heard));
    tally.reset();

    expect(tally.stats().passes).toBe(0);
  });
});
