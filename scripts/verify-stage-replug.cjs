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
 * The phone rides along too, in both forms. The stage card's own page is loaded
 * in a real window and read at each step — up, closed, up again — because the
 * payload being right and the card being right are different claims. And the
 * desk hears about the unplug: a suspended output is a notice, not a dark
 * projector to be discovered.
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

const stageWindows = () => BrowserWindow.getAllWindows()
  .filter((win) => !win.isDestroyed() && urlOf(win).includes('stage-display.html'));
const visibleStage = () => stageWindows().find((win) => win.isVisible()) || null;

/* The Stage button carries the lamp it is drawn from in aria-pressed. */
const CLICK_STAGE = `document.querySelector('button[aria-label="Stage Display"]').click()`;
const STAGE_LAMP = `document.querySelector('button[aria-label="Stage Display"]').getAttribute('aria-pressed')`;
const lampOn = (win) => run(win, STAGE_LAMP);

/* Where the phone's page lives, and the port its API is on. The display's own
   token is in the status payload, so this is the authorization a phone that
   opened the link would present. */
async function remoteLocation() {
  const status = await handlers.get('display:getStatus')({});
  if (!status || !status.port || !status.browserUrl) return null;
  const token = new URL(status.browserUrl).searchParams.get('token');
  return {
    port: status.port,
    token,
    page: `http://127.0.0.1:${status.port}/remote.html?token=${encodeURIComponent(token)}`,
  };
}

/* What the phone's stage card says, from the endpoint it fetches. */
async function stageCard() {
  const where = await remoteLocation();
  if (!where) return null;
  const res = await fetch(`http://127.0.0.1:${where.port}/api/stage/state?token=${encodeURIComponent(where.token)}`);
  return res.ok ? res.json() : null;
}

/* The card the phone actually draws: the strip's stage card carries `open` as
   its class and names the state in its title. */
const PHONE_CARD = `(() => {
  const el = document.querySelector('.scr.stage');
  if (!el) return null;
  const title = el.querySelector('.title');
  return { open: el.classList.contains('open'), title: (title && title.textContent || '').trim() };
})()`;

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
  let phone = null;
  const phoneCard = async () => (phone && !phone.isDestroyed() ? run(phone, PHONE_CARD).catch(() => null) : null);

  try {
    await app.whenReady();
    dressTheScreenInALongName();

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

    /* The phone's page, opened the way the link in Settings opens it. */
    const where = await remoteLocation();
    check('the local server offers the phone page', Boolean(where), 'display:getStatus named no port');
    if (where) {
      phone = new BrowserWindow({
        width: 390,
        height: 844,
        show: false,
        /* The page is read while hidden, and a throttled renderer would leave
           the card a beat behind the state it was just sent. */
        webPreferences: { backgroundThrottling: false },
      });
      await phone.loadURL(where.page);
      await until(() => run(phone, `!!document.querySelector('.scr.stage')`).catch(() => false), 30000,
        'the phone to draw its stage card').catch(() => false);
    }

    /* 1. On, from the button, the way an operator starts a service. */
    await run(operator, CLICK_STAGE);
    const first = await until(() => visibleStage(), 45000, 'the stage window');
    check('the top bar puts the stage screen on screen', Boolean(first));
    check('and the lamp reads as on', (await lampOn(operator)) === 'true', `aria-pressed came back ${await lampOn(operator)}`);
    const cardUp = await stageCard();
    check('and the phone card says the stage is up', cardUp?.open === true, `the card answered ${JSON.stringify(cardUp)}`);
    const drawnUp = await until(async () => { const c = await phoneCard(); return c && c.open ? c : null; }, 12000,
      'the phone to draw the stage as up').catch(() => null);
    check("and the phone's stage card reads up", Boolean(drawnUp), `the card reads ${JSON.stringify(await phoneCard())}`);

    const display = await displayOf(first);
    check('the stage screen is placed on a display', Boolean(display?.id), 'no monitor matched the window bounds');

    /* What the monitor picker calls that screen. The notice has to use this
       wording, not one of its own. */
    const pickerName = (await handlers.get('display:getDisplays')({}) || [])
      .find((entry) => entry.id === String(display?.id))?.name || '';
    check(
      'and the picker reports the long monitor name the harness put on the screen',
      pickerName === LONG_MONITOR_LABEL,
      `the picker called it ${JSON.stringify(pickerName)}; the harness asked for ${JSON.stringify(LONG_MONITOR_LABEL)}`,
    );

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
    const told = await until(
      async () => (await notices(operator)).some((text) => /Stage display suspended/.test(text)),
      8000,
      'the desk to be told the stage screen went',
    ).catch(() => false);
    check('and the desk is told the stage screen is suspended', Boolean(told),
      `no notice mentioned the unplug: ${JSON.stringify(await notices(operator))}`);
    const suspendedNotice = (await notices(operator)).find((text) => /Stage display suspended/.test(text)) || '';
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
    const drawnDown = await until(async () => {
      const c = await phoneCard();
      return c && !c.open && c.title === 'Stage closed' ? c : null;
    }, 12000, 'the phone to draw the stage as closed').catch(() => null);
    check("and the phone's stage card reads closed", Boolean(drawnDown), `the card reads ${JSON.stringify(await phoneCard())}`);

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
      const drawnBack = await until(async () => { const c = await phoneCard(); return c && c.open ? c : null; }, 12000,
        'the phone to draw the stage as up again').catch(() => null);
      check("and the phone's stage card reads up again", Boolean(drawnBack), `the card reads ${JSON.stringify(await phoneCard())}`);
      const toldBack = await until(
        async () => (await notices(operator)).some((text) => /Stage display is back on/.test(text)),
        8000,
        'the desk to be told the stage screen returned',
      ).catch(() => false);
      check('and the desk is told when it comes back', Boolean(toldBack),
        `no notice mentioned the return: ${JSON.stringify(await notices(operator))}`);
      const backNotice = (await notices(operator)).find((text) => /Stage display is back on/.test(text)) || '';
      check(
        'and the return notice names the screen the way the monitor picker does',
        Boolean(pickerName) && backNotice.includes(pickerName) && !/its monitor/.test(backNotice),
        `the picker calls it ${JSON.stringify(pickerName)}; the notice said ${JSON.stringify(backNotice)}`,
      );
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

    if (phone && !phone.isDestroyed()) phone.destroy();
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
