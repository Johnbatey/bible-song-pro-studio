/* ── The launch partner for verify-ndi-quit-blank.cjs ───────────────────────
 *
 * An Electron entry of its own, the way scripts/verify-app-exit-probe.cjs is: it
 * boots the real main process and then does what an operator does — starts an
 * NDI feed through the renderer's own bridge, waits for frames to flow, closes
 * the main window and (on a platform that keeps the app alive without windows)
 * asks for the quit.
 *
 * Nothing in src/electron knows this file exists, and `scripts/` is not in the
 * packaged `files` list, so neither a normal launch nor a shipped build carries
 * any test code.
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const { app, BrowserWindow } = require('electron');

require('../src/electron/main.cjs');

/* A tiny feed: only its existence matters, and a smaller frame keeps the burst
   quick on a busy machine. */
const FEED = { id: 'quit-live', name: 'BSP Quit Live Test', width: 1280, height: 720, fps: 30 };

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function urlOf(win) {
  try { return win.webContents.getURL(); } catch (_) { return ''; }
}

async function waitForWindow(needle, timeout = 60000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeout) {
    const win = BrowserWindow.getAllWindows()
      .find((candidate) => !candidate.isDestroyed() && urlOf(candidate).includes(needle));
    if (win) return win;
    await wait(150);
  }
  return null;
}

async function run() {
  await app.whenReady();

  const main = await waitForWindow('index.html');
  if (!main) throw new Error('the main window never opened');
  console.log('[CI] main window up');

  /* The preload bridge arrives with the renderer's first paint; a startFeed sent
     before it exists would never reach main.cjs, and the quit below would then
     prove nothing about blanking. */
  await wait(4000);

  const result = await main.webContents.executeJavaScript(
    `window.BSP && window.BSP.ndi ? window.BSP.ndi.startFeed(${JSON.stringify(FEED)}) : 'no bridge'`,
    true,
  );
  if (result === 'no bridge') throw new Error('the renderer bridge is not on the main window');
  if (!result || result.ok === false) {
    console.log('[CI] ndi unavailable: ' + ((result && result.error) || 'no reason given'));
    app.exit(0);
    return;
  }

  /* Let frames reach the sender, so the feed is genuinely live when the quit
     starts rather than starting and stopping inside one tick. */
  await wait(1500);
  console.log('[CI] feed live');

  console.log('[CI] closing main window with the feed live');
  main.close();
  /* macOS keeps the app alive with no windows by design, so this asks for the
     quit its Windows handler sends itself. Where the app is already quitting,
     the extra quit is ignored — as it is in Electron. */
  setTimeout(() => { try { app.quit(); } catch (_) {} }, 600);

  /* If the process is still here later, say so with the window count: a held
     quit that never resumes looks exactly like this line. */
  setTimeout(() => {
    const open = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
    console.log(`[CI] still running 5s after the quit; ${open.length} window(s) open`);
  }, 5000).unref();
}

run().catch((err) => {
  const message = err && err.message ? err.message : err;
  console.error('[CI] quit probe failed:', message);
  app.exit(2);
});
