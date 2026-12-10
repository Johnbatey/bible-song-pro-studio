#!/usr/bin/env electron
/* =========================================================================
   verify-fx-migration — a saved old default becomes the cut it was meant to be
   -------------------------------------------------------------------------
   The shipped takes moved from fades to cuts, but the store persists both fx
   settings objects whole, so every existing profile carries the old defaults
   whether or not anyone chose them. The migrate in appStore is what turns those
   saved values into the new default; without it only fresh installs would get
   the fix, and every church that has run the app would keep waiting out a
   dissolve it never asked for.

   That cannot be checked by reading the migrate: it has to be shown that the
   file on disk is what Zustand rehydrates, and that the version gate runs on
   it. So this boots the real main process on a throwaway profile, writes
   app-state.json in the shape an older build wrote, reloads, and reads the
   store back:

     - v1 + the old verse fade 0.8            -> verse cuts
     - v1 + the old slide fade 0.5            -> slide cuts
     - v2 (verse already moved) + slide fade 0.5 -> slide still cuts
     - v1 + a fade someone chose (other duration) -> left alone
     - v1 + a fade with animateBackground on   -> left alone, background included

   Run: npm run verify:fx-migration   (needs a build in dist/)

   No headless fallback: it drives the real renderer window.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('fx-migration: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}

/* A profile of this check's own. The store file lives in it, so the operator's
   real songs, settings and history are never touched. */
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-fx-migration-'));
app.setPath('userData', profile);
const STORE_FILE = path.join(profile, 'app-state.json');

require(path.resolve(__dirname, '../src/electron/main.cjs'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (name, ok, detail) => {
  if (ok) console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

const urlOf = (win) => (win && !win.isDestroyed() ? win.webContents.getURL() : '');
const liveWindows = () => BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
const run = (win, script) => win.webContents.executeJavaScript(script);

async function until(fn, timeoutMs, everyMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await wait(everyMs);
  }
  return null;
}

const operatorReady = () => until(async () => {
  for (const win of liveWindows()) {
    if (win.webContents.isLoading()) continue;
    if (!/index\.html/.test(urlOf(win))) continue;
    const bridge = await run(win, '!!(window.__BSP_TEST__ && window.__BSP_TEST__.store)').catch(() => false);
    if (bridge) return win;
  }
  return null;
}, 90000, 300);

const READING = `(() => {
  const s = window.__BSP_TEST__ && window.__BSP_TEST__.store.getState();
  if (!s) return null;
  const of = (fx) => fx ? { type: fx.transitionType, duration: fx.duration, animateBackground: Boolean(fx.animateBackground) } : null;
  return { verse: of(s.fxSettings), slide: of(s.slideFxSettings) };
})()`;

/** The shape an older build wrote: a version, and the slices it knew about. */
function writeStore(version, slices) {
  fs.writeFileSync(STORE_FILE, JSON.stringify({ state: slices, version }), 'utf8');
}

/** Reload so Zustand rehydrates from the file, then read what the store holds. */
async function afterLoad(win) {
  await win.webContents.reload();
  await wait(2000);
  return until(async () => {
    const reading = await run(win, READING);
    return reading && reading.verse && reading.slide ? reading : null;
  }, 20000, 300);
}

async function main() {
  const win = await operatorReady();
  if (!win) throw new Error('the operator window never exposed the store');
  await wait(1500);

  /* An unreleased v2 profile: the verse was already moved to the cut there. */
  writeStore(1, {
    fxSettings: { transitionType: 'fade', duration: 0.8, animateBackground: false, stageDisplayFxEnabled: true },
    slideFxSettings: { transitionType: 'fade', duration: 0.5, animateBackground: false, stageDisplayFxEnabled: true },
  });
  const oldProfile = await afterLoad(win);
  check(
    'a v1 profile with both old fades loads with both takes cutting',
    Boolean(oldProfile && oldProfile.verse.type === 'cut' && oldProfile.slide.type === 'cut'),
    oldProfile ? `verse ${oldProfile.verse.type} ${oldProfile.verse.duration}s, slide ${oldProfile.slide.type} ${oldProfile.slide.duration}s` : 'no reading',
  );
  check(
    'the durations survive, for when a fade is chosen again',
    Boolean(oldProfile && oldProfile.verse.duration === 0.8 && oldProfile.slide.duration === 0.5),
    oldProfile ? `${oldProfile.verse.duration}s / ${oldProfile.slide.duration}s` : 'no reading',
  );

  writeStore(2, {
    fxSettings: { transitionType: 'cut', duration: 0.8, animateBackground: false, stageDisplayFxEnabled: true },
    slideFxSettings: { transitionType: 'fade', duration: 0.5, animateBackground: false, stageDisplayFxEnabled: true },
  });
  const v2 = await afterLoad(win);
  check(
    'a v2 profile keeps its verse cut and gets the slide moved',
    Boolean(v2 && v2.verse.type === 'cut' && v2.slide.type === 'cut'),
    v2 ? `verse ${v2.verse.type}, slide ${v2.slide.type}` : 'no reading',
  );

  writeStore(1, {
    fxSettings: { transitionType: 'fade', duration: 1.4, animateBackground: false, stageDisplayFxEnabled: true },
    slideFxSettings: { transitionType: 'fade', duration: 1.2, animateBackground: false, stageDisplayFxEnabled: true },
  });
  const chosen = await afterLoad(win);
  check(
    'a fade the operator chose is left exactly as saved',
    Boolean(chosen && chosen.verse.type === 'fade' && chosen.verse.duration === 1.4 && chosen.slide.type === 'fade' && chosen.slide.duration === 1.2),
    chosen ? `verse ${chosen.verse.type} ${chosen.verse.duration}s, slide ${chosen.slide.type} ${chosen.slide.duration}s` : 'no reading',
  );

  writeStore(1, {
    fxSettings: { transitionType: 'fade', duration: 0.8, animateBackground: true, stageDisplayFxEnabled: true },
    slideFxSettings: { transitionType: 'fade', duration: 0.5, animateBackground: true, stageDisplayFxEnabled: true },
  });
  const backgroundFade = await afterLoad(win);
  check(
    'an old default with the background dissolve on was a choice, and is kept',
    Boolean(backgroundFade && backgroundFade.verse.type === 'fade' && backgroundFade.slide.type === 'fade'),
    backgroundFade ? `verse ${backgroundFade.verse.type}, slide ${backgroundFade.slide.type}, background ${backgroundFade.slide.animateBackground}` : 'no reading',
  );

  if (failures.length > 0) {
    console.log(`fx-migration: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('fx-migration: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
