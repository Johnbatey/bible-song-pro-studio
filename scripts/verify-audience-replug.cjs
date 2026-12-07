#!/usr/bin/env electron
/* ── The audience output follows its monitor out and back ───────────────────
 *
 * Reported from a service: the HDMI cable was pulled, and the Audience button
 * stayed lit for a screen that was no longer there. Plugging it back in did not
 * bring the output back either — the operator had to press the button off and
 * on again, because the button's flag was only ever set by the button itself and
 * nothing inside main.cjs reopened the window.
 *
 * Both halves are fixed in main.cjs (the display-removed handler records that
 * the output is still wanted and tells the operator window, and a returning
 * monitor reopens it after a short settle). This drives the real main process,
 * the real windows and the real top-bar button:
 *
 *   1. the top bar opens the output, and the button reads on;
 *   2. the monitor goes away — the window goes with it, the button goes off;
 *   3. the monitor comes back — the output returns by itself and the button
 *      reads on, without the button being pressed at all;
 *   4. an output the operator closed stays closed when a monitor is plugged in.
 *
 * A monitor coming and going is not something a harness can arrange on the
 * hardware, so the two `screen` events the app listens for are emitted with the
 * id of the display the output actually went to. Everything downstream of that
 * event is the app's own code, on real windows.
 *
 * Run: npm run verify:audience-replug   (needs dist/, which the script builds)
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const { headlessReason, reportHeadless } = require('./headless-desktop.cjs');

const dist = path.join(__dirname, '..', 'dist');
for (const page of ['index.html', 'audience-display.html']) {
  if (!fs.existsSync(path.join(dist, page))) {
    console.error(`audience-replug: dist/${page} is missing — run npm run build:renderer first`);
    process.exit(1);
  }
}

/* A profile of this check's own. Profiles from earlier runs go now; this run's
   goes on the next one, because the app is still writing its state as it
   quits. */
for (const entry of fs.readdirSync(os.tmpdir())) {
  if (!entry.startsWith('bsp-audience-replug-')) continue;
  try { fs.rmSync(path.join(os.tmpdir(), entry), { recursive: true, force: true }); } catch { /* best effort */ }
}
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-audience-replug-')));

/* The handlers main.cjs registers, held as they go in: this asks the same
   questions the preload's display.getActive / getStatus ask. */
const handlers = new Map();
const realHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => {
  handlers.set(channel, fn);
  return realHandle(channel, fn);
};

/* The name the OS hands the app for the monitor under test. Real screens label
   themselves in a dozen characters or so; a projector can be named more fully,
   and a notice has to hold the longest name it could ever be given without the
   card clipping it. The display list is the app's only source of names, so the
   real screen is dressed in this one — every other property is untouched. */
/* A projector name long enough to fill every line the notice card allows, so
   the card is measured at its limit rather than comfortably inside it. */
const LONG_MONITOR_LABEL = 'EPSON EB-PU2220B Crew Projector (Sanctuary main stage left)';

/* Electron refuses the screen module until the app is ready, so this is applied
   once it is up and before anything asks for the display list. */
function dressTheScreenInALongName() {
  const electronScreen = require('electron').screen;
  const realGetAllDisplays = electronScreen.getAllDisplays.bind(electronScreen);
  electronScreen.getAllDisplays = () => realGetAllDisplays()
    .map((display) => ({ ...display, label: LONG_MONITOR_LABEL }));
}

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

const audienceWindows = () => BrowserWindow.getAllWindows()
  .filter((win) => !win.isDestroyed() && urlOf(win).includes('audience-display.html'));
const visibleAudience = () => audienceWindows().find((win) => win.isVisible()) || null;

/* The top bar's own button, and the store flag it is drawn from. */
const CLICK_AUDIENCE = `document.querySelector('button[aria-label="Audience Display"]').click()`;
const BUTTON_ON = `(() => {
  const store = window.__BSP_TEST__ && window.__BSP_TEST__.store;
  return Boolean(store && store.getState().display.isExternalDisplayActive);
})()`;

const buttonOn = (win) => run(win, BUTTON_ON);

/* Every notice the desk has been given, newest last. */
const NOTICES = `(() => {
  const store = window.__BSP_TEST__ && window.__BSP_TEST__.store;
  return store ? store.getState().notices.map((n) => n.text) : [];
})()`;
const notices = (win) => run(win, NOTICES);

/* A notice can be in the store and still be cut off on the desk: the card clamps
   its text. Read the drawn element, not the string, so wording that grows past
   the card fails here rather than on a projector night. `needed` is how many
   lines the text wants, so a failure says how far past the clamp it went. */
const NOTICE_CARD = (needle) => `(() => {
  const rows = [...document.querySelectorAll('.notice')].map((card) => ({
    card,
    text: card.querySelector('.notice__text'),
  }));
  const found = rows.find((row) => row.text && (row.text.textContent || '').includes(${JSON.stringify(needle)}));
  if (!found) return null;
  const style = getComputedStyle(found.text);
  return {
    text: (found.text.textContent || '').trim(),
    clamped: found.text.scrollHeight - found.text.clientHeight > 1,
    lines: Math.round(found.text.clientHeight / parseFloat(style.lineHeight || '0')),
    needed: Math.round(found.text.scrollHeight / parseFloat(style.lineHeight || '0')),
  };
})()`;
const noticeCard = (win, needle) => run(win, NOTICE_CARD(needle));

/* Both handlers answer synchronously; the awaits here are so callers can treat
   them like the preload's promises. */
const activeDisplay = async () => (await handlers.get('display:getActive')({})) || {};
const outputOpen = async () => Boolean((await handlers.get('display:getStatus')({}))?.isOpen);

(async () => {
  /* Declared outside the try: the catch below has to know whether the app ever
     put a window on screen before it can call a failure "headless". */
  let sawOperatorWindow = false;

  try {
    await app.whenReady();
    dressTheScreenInALongName();

    await until(
      () => ['display:open', 'display:close', 'display:getActive', 'display:getStatus'].every((channel) => handlers.has(channel)),
      90000,
      'the display handlers',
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
      () => run(operator, `!!document.querySelector('button[aria-label="Audience Display"]')`).catch(() => false),
      60000,
      'the top bar to draw its Audience button',
    );
    await until(
      () => run(operator, `!!(window.__BSP_TEST__ && window.__BSP_TEST__.store)`).catch(() => false),
      60000,
      'the store bridge',
    );

    /* 1. On, from the button, the way an operator starts a service. */
    await run(operator, CLICK_AUDIENCE);
    const firstWindow = await until(() => visibleAudience(), 45000, 'the audience window');
    check('the top bar puts the audience output on screen', Boolean(firstWindow));
    const litAtStart = await until(() => buttonOn(operator), 8000, 'the button to read on');
    check('and the button reads as on', Boolean(litAtStart));

    const opened = await activeDisplay();
    check('the output is placed on a display', Boolean(opened.displayId), 'display:getActive named no display');

    /* What the monitor picker calls the screen the output is on. The notice has
       to use this wording, not one of its own. */
    const pickerName = (await handlers.get('display:getDisplays')({}) || [])
      .find((entry) => entry.id === String(opened.displayId))?.name || '';
    check(
      'and the picker reports the long monitor name the harness put on the screen',
      pickerName === LONG_MONITOR_LABEL,
      `the picker called it ${JSON.stringify(pickerName)}; the harness asked for ${JSON.stringify(LONG_MONITOR_LABEL)}`,
    );

    /* 2. The cable comes out: the screen the output was on disappears. */
    screen.emit('display-removed', {}, { id: opened.displayId });
    const windowGone = await until(() => audienceWindows().length === 0, 8000, 'the audience window to go').catch(() => false);
    check('unplugging the monitor takes the output window with it', Boolean(windowGone), 'the window outlived its screen');
    const wentOff = await until(async () => (await buttonOn(operator)) === false, 8000, 'the button to stop reading on').catch(() => false);
    check('and the button stops claiming an output that is gone', Boolean(wentOff), 'the button stayed lit with no screen behind it');
    const warned = await until(
      async () => (await notices(operator)).some((text) => /Audience output suspended/.test(text)),
      8000,
      'the desk to be told the output went',
    ).catch(() => false);
    check('and the desk is told the output is suspended', Boolean(warned),
      `no notice mentioned the unplug: ${JSON.stringify(await notices(operator))}`);
    const suspendedNotice = (await notices(operator)).find((text) => /Audience output suspended/.test(text)) || '';
    check(
      'and the notice names the screen the way the monitor picker does',
      Boolean(pickerName) && suspendedNotice.includes(pickerName) && !/its monitor/.test(suspendedNotice),
      `the picker calls it ${JSON.stringify(pickerName)}; the notice said ${JSON.stringify(suspendedNotice)}`,
    );
    const drawn = await until(
      () => noticeCard(operator, 'suspended'),
      4000,
      'the suspended notice to be drawn on the desk',
    ).catch(() => null);
    check(
      'and the card shows the whole notice instead of clipping it',
      Boolean(drawn) && drawn.clamped === false,
      drawn
        ? `the card clamped the notice to ${drawn.lines} lines, needing ${drawn.needed}: ${JSON.stringify(drawn.text)}`
        : 'the suspended notice never reached the screen',
    );
    check(
      'and the name is long enough to fill every line the card allows',
      Boolean(drawn) && drawn.needed >= 3,
      drawn
        ? `the notice only needs ${drawn.needed} line(s), so the name is too short to test the clamp: ${JSON.stringify(drawn.text)}`
        : 'the suspended notice never reached the screen',
    );

    /* 3. The cable goes back in. Nothing is clicked: the output is still
          wanted, and this is the whole point of the check. */
    screen.emit('display-added', {}, { id: opened.displayId });
    const returned = await until(() => visibleAudience(), 12000, 'the output to return').catch(() => null);
    check('plugging the monitor back in returns the output on its own', Boolean(returned),
      'nothing reopened the output — the operator would have to cycle the button');
    if (returned) {
      const relit = await until(() => buttonOn(operator), 8000, 'the button to read on again').catch(() => false);
      check('and the button reads as on again', Boolean(relit));
      check('and the output reports itself open', await outputOpen(), 'display:getStatus says closed with the window on screen');
      check('and it is back on the display it was sent to', (await activeDisplay()).displayId === opened.displayId,
        'the output landed on a different display');
      const told = await until(
        async () => (await notices(operator)).some((text) => /Audience output is back on/.test(text)),
        8000,
        'the desk to be told the output returned',
      ).catch(() => false);
      check('and the desk is told when the output comes back', Boolean(told),
        `no notice mentioned the return: ${JSON.stringify(await notices(operator))}`);
      const backNotice = (await notices(operator)).find((text) => /Audience output is back on/.test(text)) || '';
      check(
        'and the return notice names the screen the way the monitor picker does',
        Boolean(pickerName) && backNotice.includes(pickerName) && !/its monitor/.test(backNotice),
        `the picker calls it ${JSON.stringify(pickerName)}; the notice said ${JSON.stringify(backNotice)}`,
      );
    }

    /* 4. A deliberate close stays closed. The button is full screen's way out
          here too, so this waits for the return-from-full-screen transition
          before asking whether the window went away. */
    await run(operator, CLICK_AUDIENCE);
    const closed = await until(() => outputOpen().then((open) => !open), 12000, 'the output to close').catch(() => false);
    check('the same button still closes the output', Boolean(closed), 'display:getStatus still says open');

    screen.emit('display-added', {}, { id: opened.displayId });
    await wait(1500);
    check(
      'an output the operator closed does not come back when a monitor is plugged in',
      !visibleAudience() && (await buttonOn(operator)) === false,
      'a closed output was reopened by a display event',
    );

    if (failures === 0) console.log('audience-replug: all checks passed');
    else console.error(`audience-replug: ${failures} check(s) failed`);
    app.exit(failures === 0 ? 0 : 1);
  } catch (error) {
    const reason = error && error.message ? error.message : String(error);
    const headless = headlessReason();
    if (headless && !sawOperatorWindow) {
      reportHeadless({
        title: 'Audience replug',
        reason: `${headless} (and the setup failed: ${reason})`,
        exit: (code) => app.exit(code),
      });
      return;
    }
    console.error(`audience-replug: setup failed — ${reason}`);
    console.error('  nothing about the replug behaviour was tested here.');
    app.exit(1);
  }
})();
