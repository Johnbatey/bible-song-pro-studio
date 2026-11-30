/* ── Putting the audience-close check into one chosen setup failure ─────────
 *
 * The check treats a failed setup in two ways: a runner whose operator window
 * never came up is reported as headless and exits 0, while a failure after that
 * window is on screen exits 1. Neither branch runs on a machine with a desktop,
 * so this probe arranges each one and lets the check itself decide.
 *
 * It does no checking of its own: it injects one failure, then hands over to
 * verify-audience-close.cjs unchanged, which is why the exit code below is the
 * check's own. The two scenarios are
 *
 *   no-window     the check never sees an operator window, which is all a
 *                 headless runner ever shows it. main.cjs still opens one, so
 *                 this hides it from the check, and runs the clock fast so the
 *                 check's own wait expires at once instead of spending its 90s.
 *                 A boot slow enough to miss the window still gets the fast
 *                 clock after WARP_AFTER_MS, so the runner's timeout is never
 *                 what ends the case.
 *   after-window  the top bar cannot be clicked, which happens after the
 *                 operator window is up.
 *
 * A real desktop is needed for the first scenario to hide anything, so this
 * probe proves the branch and not the runner detection: the reasons come from
 * here, and scripts/headless-desktop.test.cjs covers the real Windows evidence.
 *
 * Run through scripts/verify-audience-close-branches.cjs, never on its own:
 *   electron scripts/audience-close-branch-case.cjs <no-window|after-window>
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const { app, BrowserWindow } = require('electron');

const SCENARIOS = ['no-window', 'after-window'];
const scenario = process.argv[process.argv.length - 1];
if (!SCENARIOS.includes(scenario)) {
  console.error(`audience-close-branch: unknown scenario "${scenario}" — use ${SCENARIOS.join(' or ')}`);
  app.exit(2);
  return;
}

/* This machine has a desktop, so headlessReason() answers null and the skip
   would never fire. The probe answers for it, and keeps the gate: with
   BSP_CI_REQUIRE_DESKTOP=1 the check must still fail rather than skip. */
require('./headless-desktop.cjs').headlessReason = () => (
  process.env.BSP_CI_REQUIRE_DESKTOP === '1'
    ? null
    : 'injected by scripts/audience-close-branch-case.cjs: this run stands in for a headless runner'
);

const urlOf = (win) => { try { return win.webContents.getURL(); } catch { return ''; } };

if (scenario === 'no-window') {
  /* Only the check's view changes: main.cjs goes on opening its window, and the
     real one is watched for here. Once it is up, the clock runs 1000x, so the
     check's wait for a window it can no longer see times out in about a tenth
     of a second — the same "timed out ... waiting for the operator window" it
     reaches on a runner with no desktop, without spending the 90s on it. */
  const realAllWindows = BrowserWindow.getAllWindows.bind(BrowserWindow);
  BrowserWindow.getAllWindows = () => realAllWindows().filter((win) => !urlOf(win).includes('index.html'));

  /* A boot slower than WARP_AFTER_MS would otherwise leave the check inside its
     own 90s wait while the runner's timeout closes in, and the case would be
     killed instead of decided. Start the clock anyway: whichever wait has the
     check then expires in a fraction of a second and still says it timed out. */
  const WARP_AFTER_MS = 15000;
  let warped = false;
  const warpClock = () => {
    if (warped) return;
    warped = true;
    const realNow = Date.now;
    const at = realNow();
    Date.now = () => at + (realNow() - at) * 1000;
  };

  const poll = setInterval(() => {
    if (!realAllWindows().some((win) => urlOf(win).includes('index.html'))) return;
    clearInterval(poll);
    warpClock();
  }, 50);
  /* Not cancelled when the window shows up in time: warpClock() only ever runs
     once, so the late call changes nothing. */
  setTimeout(() => {
    clearInterval(poll);
    warpClock();
  }, WARP_AFTER_MS);
} else {
  /* The click, and only the click: the top bar probe before it stays real, so
     the failure lands where an operator would meet it — the button not working
     after the window is already on screen. */
  app.on('browser-window-created', (_event, win) => {
    const contents = win.webContents;
    const real = contents.executeJavaScript.bind(contents);
    contents.executeJavaScript = (code, ...rest) => {
      const isAudienceClick = String(code).includes('Audience Display') && String(code).includes('.click()');
      if (!isAudienceClick) return real(code, ...rest);
      return Promise.reject(new Error('injected failure: clicking the top bar Audience button failed'));
    };
  });
}

require('./verify-audience-close.cjs');
