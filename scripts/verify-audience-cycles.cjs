/* ── The audience output, opened, closed and opened again ───────────────────
 *
 * The report from the room: the audience display is turned on and works, the
 * window is closed, and the next time it is turned on the window comes back
 * empty — no projected content — while the top bar's Audience button turns
 * itself off with the window still on screen.
 *
 * Closing the audience output does not destroy its window; it hides it, so the
 * next open can reuse it instead of reloading a page during a service. That is
 * the right design and it is where the fault lives, so this check drives the
 * exact sequence in the real app: the top bar's own button, the real window,
 * the real handlers in src/electron/main.cjs. Nothing is stubbed.
 *
 * Per cycle, the assertions are the two the operator can see:
 *
 *   - the window that is on screen draws the passage the desk projected;
 *   - the Audience button reads as on while the window is up, and as off once
 *     it is gone.
 *
 * Three cycles, back to back, because a first open passes even when the fault
 * is there: the first open is the one that works.
 *
 * Run: npm run verify:audience-cycles   (needs dist/, which the script builds)
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const dist = path.join(__dirname, '..', 'dist');
for (const page of ['index.html', 'audience-display.html']) {
  if (!fs.existsSync(path.join(dist, page))) {
    console.error(`audience-cycles: dist/${page} is missing — run npm run build:renderer first`);
    process.exit(1);
  }
}

/* The operator's own profile is not this check's to read or write. */
for (const entry of fs.readdirSync(os.tmpdir())) {
  if (!entry.startsWith('bsp-audience-cycles-')) continue;
  try { fs.rmSync(path.join(os.tmpdir(), entry), { recursive: true, force: true }); } catch { /* best effort */ }
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-audience-cycles-'));
app.setPath('userData', userData);

/* The handlers main.cjs registers, held as they go in: the preload's
   display.open / display.close reach these same functions. */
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

/* For a step whose failure is itself one of the checks: a miss must not throw
   before the rest of the cycle is reported. */
async function did(fn, ms) {
  try { await until(fn, ms); return true; } catch { return false; }
}

const CLICK_AUDIENCE = `document.querySelector('button[aria-label="Audience Display"]').click()`;
const BUTTON_TITLE = `(document.querySelector('button[aria-label="Audience Display"]')?.getAttribute('title') || '')`;
const BUTTON_ON = `${BUTTON_TITLE}.includes('Active')`;
const BUTTON_OFF = `${BUTTON_TITLE}.startsWith('Open')`;

/* The passage this check projects, through the desk's own projection path so
   the payload the audience page receives is the one a service sends. Made
   distinctive so it cannot be confused with the app's standby card. */
const MARKER = 'Audience cycle check 7K';
const PROJECT = `window.__BSP_TEST__.store.getState().projectScene({
  id: 'audience-cycle-check',
  type: 'verse',
  name: 'Cycle check',
  content: { text: ${JSON.stringify(MARKER)}, reference: 'Cycle 1:1', version: 'KJV' },
}, { direct: true })`;

const PAGE_TEXT = `(() => {
  const surface = document.querySelector('.audience-program-surface');
  return {
    text: (document.body.innerText || ''),
    surface: Boolean(surface),
    rootChildren: document.getElementById('root')?.childElementCount ?? 0,
  };
})()`;

require(path.join(__dirname, '..', 'src', 'electron', 'main.cjs'));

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

    /* What the desk is projecting. The audience page takes the same state over
       the same channel a service does. */
    await operator.webContents.executeJavaScript(PROJECT);

    /* The button reads its state from the store, and PROJECT is a state push:
       wait for the button to say off rather than for 500 ms, so a push that
       never landed is reported as a button that never changed. */
    const buttonOffBefore = await did(
      () => operator.webContents.executeJavaScript(BUTTON_OFF).catch(() => false),
      10000,
    );
    const titleBefore = await operator.webContents.executeJavaScript(BUTTON_TITLE);
    check('the Audience button starts off with no window open', buttonOffBefore,
      buttonOffBefore
        ? `button title: ${titleBefore}`
        : `waited 10000 ms (limit) for the button to read as off; button title: ${titleBefore}`);

    const cycles = 3;
    let keptWindowId = null;

    for (let cycle = 1; cycle <= cycles; cycle += 1) {
      /* 1. On, from the top bar's own button. */
      await operator.webContents.executeJavaScript(CLICK_AUDIENCE);
      const display = await until(
        () => BrowserWindow.getAllWindows().find(
          (win) => !win.isDestroyed() && urlOf(win).includes('audience-display.html') && !win.webContents.isLoading(),
        ),
        30000,
        `a visible audience window on cycle ${cycle}`,
      ).catch(() => null);

      if (!display) {
        check(`cycle ${cycle}: the button puts an audience window on screen`, false, 'no audience window appeared');
        continue;
      }

      const visible = await did(() => display.isVisible(), 15000);
      check(`cycle ${cycle}: the window is on screen`, visible,
        `visible ${display.isVisible()}, destroyed ${display.isDestroyed()}`);

      /* 2. It draws what the desk projected. This is the fault the room saw:
         the second open came back empty. */
      let page = null;
      const drawn = await did(async () => {
        page = await display.webContents.executeJavaScript(PAGE_TEXT).catch(() => null);
        return Boolean(page && page.text.includes(MARKER));
      }, 20000);
      if (page === null) page = await display.webContents.executeJavaScript(PAGE_TEXT).catch(() => null);
      check(`cycle ${cycle}: the window draws the projected passage`, drawn,
        page
          ? `page text ${JSON.stringify(String(page.text).replace(/\s+/g, ' ').slice(0, 120))}, ` +
            `surface ${page.surface ? 'drawn' : 'missing'}, root children ${page.rootChildren}`
          : 'the page could not be read');

      /* 3. The button follows the window that is really there. */
      const buttonOn = await operator.webContents.executeJavaScript(BUTTON_ON).catch(() => false);
      const statusOpen = (await handlers.get('display:getStatus')({})).isOpen;
      check(`cycle ${cycle}: the button reads as on while the window is open`, buttonOn,
        `button title: ${await operator.webContents.executeJavaScript(BUTTON_TITLE).catch(() => '?')}, ` +
        `display:getStatus isOpen ${statusOpen}`);

      /* 4. Into native full screen, the way a projector output sits. This is
            the state the close has to leave, and leaving it is what the next
            open used to race. */
      await display.webContents.executeJavaScript(
        `(() => {
           const target = document.querySelector('.audience-program-surface') || document.querySelector('#root > div');
           if (target) target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
         })()`,
      );
      const fullScreen = await did(() => display.isFullScreen(), 20000);
      if (!fullScreen) {
        console.log(`       cycle ${cycle}: the page did not enter native full screen — the reopen below ` +
          'tests the plain hide/show path only');
      }

      /* 5. Closed the way the operator closes it: the window's own close, which
            is Cmd+W and the red button — not the top bar's button. */
      const windowId = display.webContents.id;
      if (keptWindowId !== null && windowId !== keptWindowId) {
        console.log(`       cycle ${cycle}: a new window was made (renderer ${keptWindowId} → ${windowId})`);
      }
      keptWindowId = windowId;
      display.close();
      const gone = await did(() => display.isDestroyed() || !display.isVisible(), 15000);
      check(`cycle ${cycle}: closing the window takes it off the screen`, gone,
        `visible ${display.isDestroyed() ? 'destroyed' : display.isVisible()}`);

      const buttonOff = await did(
        () => operator.webContents.executeJavaScript(BUTTON_OFF).catch(() => false),
        15000,
      );
      check(`cycle ${cycle}: the button reads as off once the window is closed`, buttonOff,
        `button title: ${await operator.webContents.executeJavaScript(BUTTON_TITLE).catch(() => '?')}`);

      /* 6. On again at once — the operator's own next click, close enough to
            the close that the leave-full-screen transition is still running.
            This is where the window came back empty with the button off. */
      await wait(300);
      await operator.webContents.executeJavaScript(CLICK_AUDIENCE);
      const backOn = await did(() => !display.isDestroyed() && display.isVisible(), 20000);
      check(`cycle ${cycle}: turning it on again at once puts the window back`, backOn,
        display.isDestroyed() ? 'the window was destroyed' : `visible ${display.isVisible()}`);

      let redrawn = null;
      const drewAgain = await did(async () => {
        redrawn = await display.webContents.executeJavaScript(PAGE_TEXT).catch(() => null);
        return Boolean(redrawn && redrawn.text.includes(MARKER));
      }, 20000);
      check(`cycle ${cycle}: the reopened window still draws the passage`, drewAgain,
        redrawn ? `page text ${JSON.stringify(String(redrawn.text).replace(/\s+/g, ' ').slice(0, 120))}` : 'the page could not be read');

      const buttonBackOn = await did(
        () => operator.webContents.executeJavaScript(BUTTON_ON).catch(() => false),
        20000,
      );
      check(`cycle ${cycle}: the button reads as on again`, buttonBackOn,
        `button title: ${await operator.webContents.executeJavaScript(BUTTON_TITLE).catch(() => '?')}`);

      /* 7. And it stays: the close that was taken back must not hide it a
            moment later, once the transition it was waiting for has landed. */
      /* This asks the window to STAY up and drawn for three seconds, so the
         three seconds are the subject and not a wait for a paint. The read is
         still a wait on the state: it watches for the whole window and reports
         the first moment the window went away or came back blank. */
      const heldFrom = Date.now();
      let heldUp = true;
      let lastSeen = null;
      while (Date.now() - heldFrom < 3000) {
        const up = !display.isDestroyed() && display.isVisible();
        const drawnNow = up
          ? await display.webContents.executeJavaScript(`(document.body.innerText || '').includes(${JSON.stringify(MARKER)})`).catch(() => false)
          : false;
        lastSeen = { up, drawn: drawnNow, atMs: Date.now() - heldFrom };
        if (!up || !drawnNow) { heldUp = false; break; }
        await wait(100);
      }
      check(`cycle ${cycle}: the reopened window is still on screen and drawn three seconds later`,
        heldUp,
        heldUp
          ? `up and drawn for the whole ${lastSeen.atMs} ms`
          : `it changed at ${lastSeen.atMs} ms: visible ${lastSeen.up}, drawn ${lastSeen.drawn}`);

      /* 8. Close for the next cycle, and check the close holds. */
      await operator.webContents.executeJavaScript(CLICK_AUDIENCE);
      const closedAgain = await did(() => display.isDestroyed() || !display.isVisible(), 15000);
      await wait(1200);
      const stayedClosed = display.isDestroyed() || !display.isVisible();
      check(`cycle ${cycle}: the close holds`, closedAgain && stayedClosed,
        closedAgain ? 'it came back on screen after the close' : 'the close did not take it off the screen');
    }

    const after = await operator.webContents.executeJavaScript(BUTTON_OFF).catch(() => false);
    check('the button reads as off after the last close', after,
      `button title: ${await operator.webContents.executeJavaScript(BUTTON_TITLE).catch(() => '?')}`);

    if (failures === 0) console.log(`audience-cycles: all checks passed (${cycles} on → close → on cycles)`);
    else console.error(`audience-cycles: ${failures} check(s) failed`);
    app.exit(failures === 0 ? 0 : 1);
  } catch (error) {
    console.error(`audience-cycles: setup failed — ${error && error.message ? error.message : error}`);
    console.error('  nothing about the open/close cycles was tested here.');
    app.exit(1);
  }
})();
