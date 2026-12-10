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

/* Waits for a real event in the page, not for a fixed stretch of time. The limit
   is only there so a hang ends the run instead of holding it. */
async function waitForInPage(win, expression, what, guardMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < guardMs) {
    let value;
    try {
      value = await win.webContents.executeJavaScript(expression, true);
    } catch (_) {
      value = null;
    }
    if (value) return value;
    await wait(150);
  }
  console.log(`[CI] waited ${Date.now() - started}ms for ${what} and did not see it`);
  return null;
}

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
     prove nothing about blanking. Wait for the bridge itself. */
  const bridge = await waitForInPage(main, 'Boolean(window.BSP && window.BSP.ndi && window.BSP.ndi.startFeed)', 'the renderer bridge');
  if (!bridge) throw new Error('the renderer bridge never reached the main window');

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

  /* The real event is frames on the wire, not a fixed pause: the feed must be
     genuinely live when the quit starts, and a busy machine takes longer to get
     there. */
  const live = await waitForInPage(main,
    'window.BSP.ndi.status().then((s) => ((s && s.framesSent) || 0) > 0)',
    'the first frames of the feed');
  if (!live) throw new Error('the feed never sent a frame, so the quit below had nothing to blank');

  console.log('[CI] closing main window with the feed live');
  main.close();
  /* macOS keeps the app alive with no windows by design, so this asks for the
     quit its Windows handler sends itself. Where the app is already quitting,
     the extra quit is ignored — as it is in Electron. */
  setTimeout(() => { try { app.quit(); } catch (_) {} }, 600);
}

run().catch((err) => {
  const message = err && err.message ? err.message : err;
  console.error('[CI] quit probe failed:', message);
  app.exit(2);
});
