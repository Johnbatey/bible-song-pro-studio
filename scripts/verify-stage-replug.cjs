#!/usr/bin/env electron
/* ── The stage screen follows its monitor out and back ──────────────────────
 *
 * The audience output was reported doing this first: the projector's cable came
 * out, the button stayed lit, and plugging it back in did not bring the output
 * back. The stage screen is the same kind of output on a second monitor, and it
 * had the same gap — worse in one way, because nothing in main.cjs reacted to
 * its display leaving at all, so the operating system dropped the stranded
 * full-screen window onto whatever screen was left: a confidence monitor on the
 * operator's own desk.
 *
 * This drives the real main process, the real stage window and the real top-bar
 * button:
 *
 *   1. the Stage button puts the screen up, and the lamp reads on;
 *   2. the monitor goes away — the screen comes off, the lamp goes off;
 *   3. the monitor comes back — the screen returns to it by itself, unlamped
 *      button and all, without the button being pressed;
 *   4. a stage screen the operator closed stays closed when a monitor is
 *      plugged in.
 *
 * The phone's stage card rides along: it is the same stageSummary() the REST
 * endpoint answers with, so each step also asks the endpoint what the phone
 * would be drawing. A hidden window kept for reuse is still a window, and the
 * card used to call that a stage that is up.
 *
 * The display is worked out from the window's own bounds against the monitor
 * list, so the check uses the display the screen actually landed on rather than
 * assuming index 1. A monitor coming and going is not something a harness can
 * arrange on the hardware, so the two `screen` events the app listens for are
 * emitted with that display's id; everything downstream is the app's own code,
 * on real windows.
 *
 * Run: npm run verify:stage-replug   (needs dist/, which the script builds)
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const { headlessReason, reportHeadless } = require('./headless-desktop.cjs');

const dist = path.join(__dirname, '..', 'dist');
for (const page of ['index.html', 'stage-display.html']) {
  if (!fs.existsSync(path.join(dist, page))) {
    console.error(`stage-replug: dist/${page} is missing — run npm run build:renderer first`);
    process.exit(1);
  }
}

/* A profile of this check's own. Profiles from earlier runs go now; this run's
   goes on the next one, while the app is still writing its state as it quits. */
for (const entry of fs.readdirSync(os.tmpdir())) {
  if (!entry.startsWith('bsp-stage-replug-')) continue;
  try { fs.rmSync(path.join(os.tmpdir(), entry), { recursive: true, force: true }); } catch { /* best effort */ }
}
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-stage-replug-')));

/* The handlers main.cjs registers, held as they go in: this asks the same
   questions the renderer asks through the preload. */
const handlers = new Map();
const realHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => {
  handlers.set(channel, fn);
  return realHandle(channel, fn);
};

require(path.join(__dirname, '..', 'src', 'electron', 'main.cjs'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (win, script) => win.webContents.executeJavaScript(script);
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

const stageWindows = () => BrowserWindow.getAllWindows()
  .filter((win) => !win.isDestroyed() && urlOf(win).includes('stage-display.html'));
const visibleStage = () => stageWindows().find((win) => win.isVisible()) || null;

/* The Stage button carries the lamp it is drawn from in aria-pressed. */
const CLICK_STAGE = `document.querySelector('button[aria-label="Stage Display"]').click()`;
const STAGE_LAMP = `document.querySelector('button[aria-label="Stage Display"]').getAttribute('aria-pressed')`;
const lampOn = (win) => run(win, STAGE_LAMP);

/* What the phone's stage card is drawing, straight from the endpoint the
   remote page calls. The display's own token is in the status payload, so this
   is the same authorization a display browser would present. */
async function stageCard() {
  const status = await handlers.get('display:getStatus')({});
  if (!status || !status.port || !status.browserUrl) return null;
  const token = new URL(status.browserUrl).searchParams.get('token');
  const res = await fetch(`http://127.0.0.1:${status.port}/api/stage/state?token=${encodeURIComponent(token)}`);
  return res.ok ? res.json() : null;
}

/* The monitor a window is on, by the bounds it was placed at against the list
   the main process reports — the same list the monitor picker shows. */
async function displayOf(win) {
  const bounds = win.getBounds();
  const displays = await handlers.get('display:getDisplays')({});
  const found = displays.find((d) => (
    Math.abs(d.bounds.x - bounds.x) <= 8
    && Math.abs(d.bounds.y - bounds.y) <= 8
    && Math.abs(d.bounds.width - bounds.width) <= 8
    && Math.abs(d.bounds.height - bounds.height) <= 8
  ));
  return found || displays[0] || null;
}

(async () => {
  /* Declared outside the try: the catch below has to know whether the app ever
     put a window on screen before it can call a failure "headless". */
  let sawOperatorWindow = false;

  try {
    await app.whenReady();

    await until(
      () => ['stage-display:open', 'stage-display:close', 'stage-display:isOpen', 'display:getDisplays']
        .every((channel) => handlers.has(channel)),
      90000,
      'the stage display handlers',
    );

    const operator = await until(
      () => BrowserWindow.getAllWindows().find(
        (win) => !win.isDestroyed() && urlOf(win).includes('index.html') && !win.webContents.isLoading(),
      ),
      90000,
      'the operator window',
    );
    sawOperatorWindow = true;

    await until(
      () => run(operator, `!!document.querySelector('button[aria-label="Stage Display"]')`).catch(() => false),
      60000,
      'the top bar to draw its Stage button',
    );

    /* 1. On, from the button, the way an operator starts a service. */
    await run(operator, CLICK_STAGE);
    const first = await until(() => visibleStage(), 45000, 'the stage window');
    check('the top bar puts the stage screen on screen', Boolean(first));
    check('and the lamp reads as on', (await lampOn(operator)) === 'true', `aria-pressed came back ${await lampOn(operator)}`);
    const cardUp = await stageCard();
    check('and the phone card says the stage is up', cardUp?.open === true, `the card answered ${JSON.stringify(cardUp)}`);

    const display = await displayOf(first);
    check('the stage screen is placed on a display', Boolean(display?.id), 'no monitor matched the window bounds');

    /* 2. The cable comes out: the monitor the stage screen is on disappears. */
    screen.emit('display-removed', {}, { id: display.id });
    const off = await until(async () => (await lampOn(operator)) === 'false', 8000, 'the lamp to go off').catch(() => false);
    check('unplugging the monitor takes the stage screen off the desk', Boolean(off),
      'the lamp stayed on, or the window was left on whatever screen was left');
    check('and the stage screen is no longer on any display', !visibleStage(), 'the stage window is still visible');
    const cardHidden = await stageCard();
    check(
      'and the phone card stops reporting a stage that is not on screen',
      cardHidden?.open === false,
      `the card answered ${JSON.stringify(cardHidden)} — a hidden window is still a window`,
    );

    /* 3. The cable goes back in. Nothing is clicked. */
    screen.emit('display-added', {}, { id: display.id });
    const back = await until(() => visibleStage(), 12000, 'the stage screen to return').catch(() => null);
    check('plugging the monitor back in returns the stage screen on its own', Boolean(back),
      'nothing reopened it — the operator would have to cycle the Stage button');
    if (back) {
      const relit = await until(async () => (await lampOn(operator)) === 'true', 8000, 'the lamp to read on again').catch(() => false);
      check('and the lamp reads as on again', Boolean(relit));
      const returned = await displayOf(back);
      check('and it is back on the display it was sent to', returned?.id === display.id,
        `landed on ${returned?.label || 'another display'}`);
      check('and the phone card says the stage is up again', (await stageCard())?.open === true,
        'the card still reports the stage as down with the screen on a monitor');
    }

    /* 4. A deliberate close stays closed. */
    await run(operator, CLICK_STAGE);
    const closed = await until(async () => (await lampOn(operator)) === 'false' && !visibleStage(), 12000, 'the stage screen to close')
      .catch(() => false);
    check('the same button still closes the stage screen', Boolean(closed));

    screen.emit('display-added', {}, { id: display.id });
    await wait(1500);
    check(
      'a stage screen the operator closed does not come back when a monitor is plugged in',
      !visibleStage() && (await lampOn(operator)) === 'false',
      'a closed stage screen was reopened by a display event',
    );

    if (failures === 0) console.log('stage-replug: all checks passed');
    else console.error(`stage-replug: ${failures} check(s) failed`);
    app.exit(failures === 0 ? 0 : 1);
  } catch (error) {
    const reason = error && error.message ? error.message : String(error);
    const headless = headlessReason();
    if (headless && !sawOperatorWindow) {
      reportHeadless({
        title: 'Stage replug',
        reason: `${headless} (and the setup failed: ${reason})`,
        exit: (code) => app.exit(code),
      });
      return;
    }
    console.error(`stage-replug: setup failed — ${reason}`);
    console.error('  nothing about the stage replug behaviour was tested here.');
    app.exit(1);
  }
})();
