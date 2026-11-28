/* ── The audience output closes cleanly from full screen ────────────────────
 *
 * The reported symptom was the Stage button closing its window properly while
 * Audience only cleared its lamp: the window stayed. The cause is that the
 * audience page can double-click itself into native macOS full screen
 * (src/display/main.tsx), and a window in that state is not hidden by `hide()`
 * — the full-screen space stays, so the projector holds black.
 *
 * Two things were measured on a real window before this file existed, and both
 * shape the check below:
 *
 *   - `setFullScreen(false); hide()` reads as hidden at ~50ms and then macOS
 *     finishes the return-from-full-screen transition and puts the window back
 *     on screen. That is the bug, and it is why the close waits for the
 *     `leave-full-screen` event (hideOutputWindow in src/electron/main.cjs).
 *   - the transition takes 0.6-2s depending on the machine, so a check that
 *     samples once will either miss the return or catch the wrong moment. The
 *     window is watched for four seconds instead.
 *
 * It boots the real main process and drives real windows: the operator page's
 * own top-bar button opens the output, the audience page's own double-click
 * takes it into full screen, and the same button closes it. Nothing here stubs
 * Electron, so a stubbed close that "works" cannot pass this.
 *
 * A runner with no interactive desktop is reported as such: Electron starts, its
 * operator window never comes up, and the check says the runner was headless
 * instead of reading as the close failing. BSP_CI_REQUIRE_DESKTOP=1 turns it
 * back into a failure for a runner that is supposed to have a desktop.
 *
 * Run: npm run verify:audience-close   (needs dist/, which the script builds)
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const dist = path.join(__dirname, '..', 'dist');
for (const page of ['index.html', 'audience-display.html']) {
  if (!fs.existsSync(path.join(dist, page))) {
    console.error(`audience-close: dist/${page} is missing — run npm run build:renderer first`);
    process.exit(1);
  }
}

/* The operator's own profile is not this check's to read or write. Profiles
   left by earlier runs go now; this one goes on the next run, because the app
   is still writing its own state as it quits and pulling the folder out from
   under that only produces an error in the log. */
for (const entry of fs.readdirSync(os.tmpdir())) {
  if (!entry.startsWith('bsp-audience-close-')) continue;
  try { fs.rmSync(path.join(os.tmpdir(), entry), { recursive: true, force: true }); } catch { /* best effort */ }
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-audience-close-'));
app.setPath('userData', userData);

/* The handlers main.cjs registers, held as they go in: this drives the very
   same code the preload's display.open / display.close / getStatus reach. */
const handlers = new Map();
const realHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => {
  handlers.set(channel, fn);
  return realHandle(channel, fn);
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const urlOf = (win) => { try { return win.webContents.getURL(); } catch { return ''; } };

let failures = 0;
function check(label, ok, detail) {
  if (ok) {
    console.log(`  ok   ${label}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
}

async function until(fn, ms, label = 'the condition') {
  const started = Date.now();
  while (Date.now() - started < ms) {
    let value = null;
    try { value = await fn(); } catch { value = null; }
    if (value) return value;
    await wait(100);
  }
  throw new Error(`timed out after ${ms}ms waiting for ${label}`);
}

/* For the conditions that decide which steps can run at all: whether the page
   went full screen is itself a check, so a miss must not throw. */
async function did(fn, ms) {
  try { await until(fn, ms); return true; } catch { return false; }
}

/* The top bar's own button, clicked the way a mouse clicks it. */
const CLICK_AUDIENCE = `document.querySelector('button[aria-label="Audience Display"]').click()`;

/* Windows is the only platform whose session can be non-interactive here, and a
   service session has no desktop to put a window on. Positively identified, so a
   startup failure on a machine that does have a desktop stays a failure. */
function headlessEvidence() {
  if (process.platform !== 'win32') return null;
  const session = String(process.env.SESSIONNAME || '').trim();
  if (!session) return 'SESSIONNAME is not set, so this process has no interactive desktop';
  if (/^services?$/i.test(session)) return `SESSIONNAME is "${session}", the non-interactive service session`;
  return null;
}

function reportHeadless(reason) {
  console.warn('::warning::Headless runner: the audience close check needs an interactive desktop, and this machine has none.');
  console.warn('Headless runner: this check needs an interactive desktop, and this machine has none.');
  console.warn('  evidence: ' + reason);
  console.warn('  the operator window never came up, so no close behaviour was tested here.');
  console.warn('  run this on a machine with a desktop session, or set BSP_CI_REQUIRE_DESKTOP=1 to fail instead.');
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        '### Audience close\n\n'
        + '**Skipped: headless runner.** ' + reason + '. The operator window never came up, '
        + 'so no close behaviour was tested here.\n',
      );
    } catch (_) {}
  }
  app.exit(0);
}

require(path.join(__dirname, '..', 'src', 'electron', 'main.cjs'));

/* Four seconds of samples: long enough to see a window that hid come back. */
const SAMPLE_MS = 100;
const SAMPLE_COUNT = 40;

/** Watch the window for a while: what it does is the assertion, not one sample. */
async function watch(win) {
  const states = [];
  for (let i = 0; i < SAMPLE_COUNT; i += 1) {
    states.push({ visible: win.isVisible(), fullScreen: win.isFullScreen() });
    await wait(SAMPLE_MS);
  }
  return states;
}

(async () => {
  try {
    await app.whenReady();
    await until(
      () => ['display:open', 'display:close', 'display:getStatus'].every((channel) => handlers.has(channel)),
      90000,
      'the display handlers',
    );

    const operator = await until(
      () => BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && urlOf(win).includes('index.html')),
      90000,
      'the operator window',
    );
    await until(
      () => operator.webContents.executeJavaScript(`!!document.querySelector('button[aria-label="Audience Display"]')`).catch(() => false),
      60000,
      'the top bar to draw its Audience button',
    );

    /* 1. Open it from the top bar. */
    await operator.webContents.executeJavaScript(CLICK_AUDIENCE);
    const display = await until(
      () => BrowserWindow.getAllWindows().find(
        (win) => !win.isDestroyed() && urlOf(win).includes('audience-display.html') && !win.webContents.isLoading(),
      ),
      45000,
      'the audience window',
    );
    await wait(400);
    check('the top bar puts the audience output on screen', display.isVisible() && !display.isFullScreen(),
      `visible ${display.isVisible()}, full screen ${display.isFullScreen()}`);

    /* 2. Into native full screen through the page's own double-click — the way
          an operator gets there, and the state the close used to fail in. */
    await display.webContents.executeJavaScript(
      `(() => {
         const target = document.querySelector('.audience-program-surface') || document.querySelector('#root > div');
         if (target) target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
       })()`,
    );
    const wentFull = await did(() => display.isFullScreen(), 20000);
    check('the page can take the output into native full screen', wentFull,
      'the double-click never reached display:toggleFullScreen');

    if (wentFull) {
      /* 3. Close it from the top bar while it is full screen. */
      await operator.webContents.executeJavaScript(CLICK_AUDIENCE);
      const states = await watch(display);
      const firstHidden = states.findIndex((state) => !state.visible);
      const cameBack = firstHidden !== -1 && states.slice(firstHidden).some((state) => state.visible);
      const settled = states[states.length - 1];
      check('closing a full-screen output leaves the window hidden', settled.visible === false && !cameBack,
        firstHidden === -1
          ? 'the window never went away at all'
          : `hidden at ~${firstHidden * SAMPLE_MS}ms, then visible again — this is the reported bug`);
      check('and leaves it out of full screen', settled.fullScreen === false,
        `still full screen after ${states.length * SAMPLE_MS}ms`);
      check('and reports the output as closed', (await handlers.get('display:getStatus')({})).isOpen === false,
        'display:getStatus still says open');
    }

    /* 4. The close left a window that can be used again, and a windowed close
          still hides straight away — the usual path, which must not slow down. */
    await operator.webContents.executeJavaScript(CLICK_AUDIENCE);
    const reopened = await did(
      () => display.isVisible() && !display.isDestroyed() && !display.isFullScreen(),
      20000,
    );
    check('the same button opens it again after a close', reopened,
      'the kept window did not come back on screen');

    if (reopened) {
      const startedAt = Date.now();
      await operator.webContents.executeJavaScript(CLICK_AUDIENCE);
      const hid = await did(() => !display.isVisible(), 5000);
      check('closing a windowed output hides it at once', hid && Date.now() - startedAt < 2000,
        hid ? `took ${Date.now() - startedAt}ms` : 'the window never hid');
    }

    if (failures === 0) console.log('audience-close: all checks passed');
    else console.error(`audience-close: ${failures} check(s) failed`);
    app.exit(failures === 0 ? 0 : 1);
  } catch (error) {
    /* A harness that could not arrange its own scene has tested nothing, and
       says so rather than reading as the close failing. A runner without a
       desktop is named as such; anything else is a broken check. */
    const reason = error && error.message ? error.message : String(error);
    const headless = headlessEvidence();
    if (headless && process.env.BSP_CI_REQUIRE_DESKTOP !== '1') {
      reportHeadless(`${headless} (and the setup failed: ${reason})`);
      return;
    }
    console.error(`audience-close: setup failed — ${reason}`);
    console.error('  nothing about the audience close was tested here.');
    app.exit(1);
  }
})();
