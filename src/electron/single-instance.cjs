/* =========================================================================
   The single-instance lock, and the one case it must not swallow
   -------------------------------------------------------------------------
   Electron's lock is a platform primitive: a named mutex and a shared
   window on Windows, a socket in the runtime directory on macOS and Linux.
   The operating system releases it when the owning process ends, so a lock
   left by a copy that crashed or was killed cannot block the next launch.

   What can block one is a copy that is alive but slow to quit. The second
   launch asks for the lock, is refused, and quits at once — while the first
   copy is already past the point where it can show a window, or is holding
   its teardown for the NDI blanking burst. The operator sees an icon that
   does nothing, which is the "it does not open any more" report.

   So a refusal is not final. Ask again for a few seconds: if the holder is
   dead or finishing, the lock comes free and the launch carries on; if it
   is alive and well, it stays refused every time and the second copy steps
   aside, which is what the lock is for. There is no time limit on a lock a
   live copy holds — only on how long this launch is willing to try.
   ========================================================================= */
'use strict';

/** The longest a launch waits for a copy that is on its way out. */
const RETRY_WINDOW_MS = 4000;
const RETRY_STEP_MS = 250;

/** Startup runs before any window or event loop work, so the wait is a
    blocking one. Atomics.wait is exact; the spin is a last resort for a
    runtime without shared memory and lasts the same short time. */
function blockFor(ms) {
  if (ms <= 0) return;
  try {
    const cell = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(cell, 0, 0, ms);
    return;
  } catch (_) { /* no Atomics.wait here */ }
  const end = Date.now() + ms;
  while (Date.now() < end) { /* spin the short window */ }
}

/**
 * Asks for the lock until it is granted or the window passes.
 *
 * `request` is Electron's app.requestSingleInstanceLock, which answers the
 * owner test for us: a live copy keeps it false, a dead or finished one lets
 * it come true. The result says what happened, and how long it took, so a
 * launch that steps aside can log why rather than look like a crash.
 */
function acquireSingleInstance({
  request,
  wait = blockFor,
  retryWindowMs = RETRY_WINDOW_MS,
  stepMs = RETRY_STEP_MS,
  now = Date.now,
} = {}) {
  if (typeof request !== 'function') throw new TypeError('acquireSingleInstance needs a request function');
  const started = now();
  let attempts = 0;
  for (;;) {
    attempts += 1;
    if (request()) {
      return { acquired: true, waitedMs: now() - started, attempts };
    }
    const waitedMs = now() - started;
    if (waitedMs + stepMs > retryWindowMs) {
      return { acquired: false, waitedMs, attempts };
    }
    wait(stepMs);
  }
}

module.exports = { acquireSingleInstance, RETRY_WINDOW_MS, RETRY_STEP_MS };
