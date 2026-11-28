/* ── A runner with no interactive desktop ───────────────────────────────────
 *
 * Several checks here launch the real app and drive real windows, so they need
 * a desktop to put those windows on. A Windows CI runner can be that machine
 * with no desktop, and the app then never gets as far as opening a window —
 * which, left alone, reads exactly like the bug the check exists to catch.
 *
 * Both checks that meet this (verify-app-exit.cjs, verify-audience-close.cjs)
 * report it the same way: a warning, a job summary, and exit 0 meaning "not
 * tested here" rather than "passed". The exit is configurable because one of
 * them already runs inside Electron and leaves through app.exit.
 *
 * The report deliberately does not say which window failed to appear. The two
 * checks stop in different places on a headless runner — the shutdown check
 * never gets the app to a window at all, while the audience-close check can
 * stop at the operator window or later, with that window up and its top bar
 * still empty — so naming one window here would be wrong for the other. The
 * reason says where this particular run stopped instead.
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const fs = require('node:fs');

/* Windows is the only platform here whose session can be non-interactive, and a
   service session has no desktop to put a window on. Positively identified, so a
   crash during startup on a machine that does have a desktop stays a failure. */
function headlessEvidence() {
  if (process.platform !== 'win32') return null;
  const session = String(process.env.SESSIONNAME || '').trim();
  if (!session) return 'SESSIONNAME is not set, so this process has no interactive desktop';
  if (/^services?$/i.test(session)) return `SESSIONNAME is "${session}", the non-interactive service session`;
  return null;
}

/* The evidence to report, or null when this run has to stand as a failure: a
   runner that is supposed to have a desktop sets BSP_CI_REQUIRE_DESKTOP=1. */
function headlessReason() {
  if (process.env.BSP_CI_REQUIRE_DESKTOP === '1') return null;
  return headlessEvidence();
}

function reportHeadless({ title, reason, output, exit = process.exit }) {
  console.warn(`::warning::Headless runner: ${title} needs an interactive desktop, and this machine has none.`);
  console.warn('Headless runner: this check needs an interactive desktop, and this machine has none.');
  console.warn('  evidence: ' + reason);
  console.warn('  nothing was tested here.');
  console.warn('  run this on a runner with a desktop session, or set BSP_CI_REQUIRE_DESKTOP=1 to fail instead.');
  if (output) console.warn('--- app output ---\n' + output.trim().slice(-2000));
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### ${title}\n\n`
        + '**Skipped: headless runner.** ' + reason + '. Nothing was tested here.\n',
      );
    } catch (_) {}
  }
  exit(0);
}

module.exports = { headlessReason, reportHeadless };
