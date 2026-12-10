/* =========================================================================
   The single-instance lock, both ways round
   -------------------------------------------------------------------------
   Two cases have to hold at once:

     a lock left by a dead copy is taken over at once — the operating system
     releases it with the process, so the first request succeeds;

     a lock held by a live copy still blocks, however long the launch is
     willing to wait.

   The third case is the one the operator met: a copy that is alive but
   finishing its quit. It refuses the first request and lets go a moment
   later, and the launch must take it then rather than step aside.

   Electron's request function is replaced here, so the logic is checked
   without a second copy of the app. What a fake cannot prove — that Windows
   really releases a killed copy's lock — is a person's five-minute test.
   ========================================================================= */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  acquireSingleInstance,
  RETRY_WINDOW_MS,
  RETRY_STEP_MS,
} = require('../../src/electron/single-instance.cjs');

/** A clock that only moves when the code under test waits. */
function harness(answer: (attempt: number) => boolean) {
  let clock = 0;
  const waits: number[] = [];
  const result = acquireSingleInstance({
    request: () => answer(waits.length + 1),
    wait: (ms: number) => { waits.push(ms); clock += ms; },
    now: () => clock,
  });
  return { result, waits };
}

describe('the single-instance lock', () => {
  it('takes a lock that nobody holds at once, without waiting', () => {
    const { result, waits } = harness(() => true);

    expect(result.acquired).toBe(true);
    expect(result.attempts).toBe(1);
    expect(result.waitedMs).toBe(0);
    expect(waits).toHaveLength(0);
  });

  it('takes over a lock left by a dead copy as soon as the system frees it', () => {
    /* Two refusals then a grant is a lock that is already gone: no waiting
       rule, no user action, no timeout to expire. */
    const { result } = harness((attempt) => attempt > 2);

    expect(result.acquired).toBe(true);
    expect(result.attempts).toBe(3);
    expect(result.waitedMs).toBe(RETRY_STEP_MS * 2);
  });

  it('starts during a slow quit instead of failing', () => {
    /* The holder is finishing: it refuses for 1.5s, then lets go. */
    const { result } = harness((attempt) => attempt > 6);

    expect(result.acquired).toBe(true);
    expect(result.waitedMs).toBeLessThanOrEqual(RETRY_WINDOW_MS);
    expect(result.waitedMs).toBeGreaterThan(0);
  });

  it('still steps aside for a copy that is alive and holding', () => {
    const { result, waits } = harness(() => false);

    expect(result.acquired).toBe(false);
    expect(result.attempts).toBeGreaterThan(1);
    /* Bounded by the window, so a live holder is not hammered for ever. */
    expect(result.waitedMs).toBeGreaterThanOrEqual(RETRY_WINDOW_MS - RETRY_STEP_MS);
    expect(result.waitedMs).toBeLessThanOrEqual(RETRY_WINDOW_MS);
    expect(waits.every((ms) => ms === RETRY_STEP_MS)).toBe(true);
  });
});
