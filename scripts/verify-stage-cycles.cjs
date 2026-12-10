/* ── The stage screen, opened, closed and opened again ──────────────────────
 *
 * The same cycle the audience display was fixed for, on the other output the
 * top bar opens: the Stage button puts the confidence monitor on a screen, the
 * window is closed, and the button puts it back.
 *
 * Closing a stage screen hides its window instead of destroying it, and a hide
 * during the leave-full-screen transition is undone when the transition lands —
 * measured here on a real window before this file existed: the closed stage
 * screen was back on the wall at ~800ms, and the panel's lamp with it. The hide
 * now waits for the transition, and the reopen cancels it.
 *
 * Three cycles, back to back, driving the real app: the top bar's own button,
 * the real window, the real handlers in src/electron/main.cjs.
 *
 * Run: npm run verify:stage-cycles   (needs dist/, which the script builds)
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const dist = path.join(__dirname, '..', 'dist');
if (!fs.existsSync(path.join(dist, 'stage-display.html'))) {
  console.error('stage-cycles: dist/stage-display.html is missing — run npm run build:renderer first');
  process.exit(1);
}

for (const entry of fs.readdirSync(os.tmpdir())) {
  if (!entry.startsWith('bsp-stage-cycles-')) continue;
  try { fs.rmSync(path.join(os.tmpdir(), entry), { recursive: true, force: true }); } catch { /* best effort */ }
}
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-stage-cycles-'));
app.setPath('userData', userData);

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

async function did(fn, ms) {
  try { await until(fn, ms); return true; } catch { return false; }
}

const CLICK_STAGE = `document.querySelector('button[aria-label="Stage Display"]').click()`;
const STAGE_BUTTON_ON = `document.querySelector('button[aria-label="Stage Display"]')?.getAttribute('aria-pressed') === 'true'`;
const STAGE_BUTTON_OFF = `document.querySelector('button[aria-label="Stage Display"]')?.getAttribute('aria-pressed') === 'false'`;
const STAGE_TEXT = `(() => {
  const root = document.getElementById('root');
  return { text: (document.body.innerText || '').replace(/\\s+/g, ' ').trim(), children: root ? root.childElementCount : 0 };
})()`;

const stageWin = () => BrowserWindow.getAllWindows().find(
  (win) => !win.isDestroyed() && urlOf(win).includes('stage-display.html') && !win.webContents.isLoading(),
) || null;

require(path.join(__dirname, '..', 'src', 'electron', 'main.cjs'));

(async () => {
  try {
    await app.whenReady();

    const operator = await until(
      () => BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && urlOf(win).includes('index.html')),
      90000,
      'the operator window',
    );
    await until(
      () => operator.webContents.executeJavaScript(`!!document.querySelector('button[aria-label="Stage Display"]')`).catch(() => false),
      60000,
      'the top bar to draw its Stage button',
    );

    const buttonOffBefore = await operator.webContents.executeJavaScript(STAGE_BUTTON_OFF).catch(() => false);
    check('the Stage button starts off with no window open', buttonOffBefore,
      `aria-pressed: ${await operator.webContents.executeJavaScript(`String(document.querySelector('button[aria-label="Stage Display"]')?.getAttribute('aria-pressed'))`).catch(() => '?')}`);

    const cycles = 3;
    for (let cycle = 1; cycle <= cycles; cycle += 1) {
      await operator.webContents.executeJavaScript(CLICK_STAGE);
      const display = await until(() => stageWin(), 30000, `a stage window on cycle ${cycle}`).catch(() => null);
      if (!display) {
        check(`cycle ${cycle}: the button puts a stage window on screen`, false, 'no stage window appeared');
        continue;
      }

      const visible = await did(() => display.isVisible(), 15000);
      const page = await display.webContents.executeJavaScript(STAGE_TEXT).catch(() => null);
      check(`cycle ${cycle}: the window is on screen and drawn`, visible && Boolean(page && page.text.length > 0 && page.children > 0),
        `visible ${display.isVisible()}, text ${JSON.stringify(page ? page.text.slice(0, 60) : null)}, root children ${page ? page.children : '?'}`);

      const buttonOn = await operator.webContents.executeJavaScript(STAGE_BUTTON_ON).catch(() => false);
      check(`cycle ${cycle}: the button reads as on while the window is open`, buttonOn,
        `aria-pressed: ${await operator.webContents.executeJavaScript(`String(document.querySelector('button[aria-label="Stage Display"]')?.getAttribute('aria-pressed'))`).catch(() => '?')}`);

      /* Native full screen, the state a confidence monitor sits in, and the
         state the close has to leave before it can hide. */
      display.setFullScreen(true);
      const fullScreen = await did(() => display.isFullScreen(), 20000);
      if (!fullScreen) {
        console.log(`       cycle ${cycle}: the window did not enter native full screen — the close below ` +
          'tests the plain hide path only');
      }

      /* Closed with the window's own close, which is Cmd+W and the red button. */
      display.close();
      const hid = await did(() => display.isDestroyed() || !display.isVisible(), 15000);
      /* The transition takes a moment; the window must stay gone once it lands. */
      let cameBack = false;
      for (let i = 0; i < 10; i += 1) {
        await wait(400);
        if (!display.isDestroyed() && display.isVisible()) { cameBack = true; break; }
      }
      check(`cycle ${cycle}: the close takes the stage off the screen and keeps it off`, hid && !cameBack,
        cameBack ? 'it was hidden, then came back on screen' : (hid ? 'stayed hidden' : 'it never hid'));

      const buttonOff = await did(
        () => operator.webContents.executeJavaScript(STAGE_BUTTON_OFF).catch(() => false),
        15000,
      );
      check(`cycle ${cycle}: the button reads as off once the window is closed`, buttonOff,
        `aria-pressed: ${await operator.webContents.executeJavaScript(`String(document.querySelector('button[aria-label="Stage Display"]')?.getAttribute('aria-pressed'))`).catch(() => '?')}`);

      /* On again at once: the operator's next click, while the close is still
         finishing. It must come back, and stay. */
      /* Also a window, not a settle: the next click must come while the close
         is still finishing, which is the case this check exists for. */
      await wait(300);
      await operator.webContents.executeJavaScript(CLICK_STAGE);
      const backOn = await did(() => !display.isDestroyed() && display.isVisible(), 20000);
      check(`cycle ${cycle}: turning it on again at once puts the window back`, backOn,
        display.isDestroyed() ? 'the window was destroyed' : `visible ${display.isVisible()}`);

      /* Kept as it is: the elapsed three seconds are the claim. The check is
         that the reopened window is still on screen and drawn after them, so
         there is no state to wait for that would not make it true. */
      await wait(3000);
      const stillUp = !display.isDestroyed() && display.isVisible();
      const stillDrawn = stillUp
        ? await display.webContents.executeJavaScript(`Boolean(document.getElementById('root')?.childElementCount) && (document.body.innerText || '').trim().length > 0`).catch(() => false)
        : false;
      check(`cycle ${cycle}: the reopened window is still on screen and drawn three seconds later`,
        Boolean(stillUp && stillDrawn),
        stillUp ? (stillDrawn ? 'up and drawn' : 'up but empty') : 'it was hidden again after the reopen');

      /* Close for the next cycle. */
      await operator.webContents.executeJavaScript(CLICK_STAGE);
      const closedAgain = await did(() => display.isDestroyed() || !display.isVisible(), 15000);
      await wait(1200);
      const stayedClosed = display.isDestroyed() || !display.isVisible();
      check(`cycle ${cycle}: the close holds`, closedAgain && stayedClosed,
        closedAgain ? 'it came back on screen after the close' : 'the close did not take it off the screen');
    }

    const after = await operator.webContents.executeJavaScript(STAGE_BUTTON_OFF).catch(() => false);
    check('the button reads as off after the last close', after, 'the Stage button is still lit');

    if (failures === 0) console.log(`stage-cycles: all checks passed (${cycles} on → close → on cycles)`);
    else console.error(`stage-cycles: ${failures} check(s) failed`);
    app.exit(failures === 0 ? 0 : 1);
  } catch (error) {
    console.error(`stage-cycles: setup failed — ${error && error.message ? error.message : error}`);
    console.error('  nothing about the open/close cycles was tested here.');
    app.exit(1);
  }
})();
