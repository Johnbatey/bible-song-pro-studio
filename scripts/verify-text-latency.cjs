#!/usr/bin/env electron
/* =========================================================================
   verify-text-latency — how long a clicked Bible verse takes to be readable
   -------------------------------------------------------------------------
   verify:media-latency answers this for a picture and a clip; this asks the
   same question of the other thing an operator clicks all day: a verse. It
   boots the real app on a throwaway profile, opens the real audience display
   the way the TitleBar opens it, opens the Bible dock, and double-clicks a
   verse row exactly as an operator does.

   The reading is the same probe, with the same meaning of "visible": every
   layer from the verse up to the program surface at full opacity, none of them
   running an opacity animation. That matters more here than anywhere else,
   because a verse take is the one that carries an animation: under a fade the
   verse is in the DOM in single-digit milliseconds and unreadable for the whole
   of the dissolve, which a reading taken at the commit reports as instant.

   So it measures both paths:

     shipped — whatever the fx settings default to, which is now a cut: this is
               what a church sees on first launch;
     fade    — the same take behind a 0.8 s fade, as a control: the reading has
               to see that dissolve, or none of these numbers can be trusted.

   The walls below are set on the shipped path, where the app's own work is all
   there is to measure.

   Run: npm run verify:text-latency   (needs a build in dist/)

   No headless fallback: without a display there is no screen to measure.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const { probe, READING } = require('./lib/latency-probe.cjs');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'artifacts', 'text-latency');

for (const page of ['index.html', 'audience-display.html']) {
  if (!fs.existsSync(path.join(DIST, page))) {
    console.error(`text-latency: dist/${page} is missing — run npm run build:renderer first`);
    process.exit(1);
  }
}

/* A profile of this check's own: the operator's Bible version, dock layout and
   saved prefs must not decide the result. The translations ship with the app,
   so a plain click has a verse to click. */
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-text-latency-'));
app.setPath('userData', profile);

/* The duration the fx settings keep for a fade — the look the shipped default
   used to apply to every verse take, and the control this check dissolves
   through. */
const FADE_SECONDS = 0.8;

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

async function until(fn, timeoutMs, everyMs = 100) {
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
    const bridge = await run(win, '!!(window.BSP && window.BSP.display)').catch(() => false);
    if (bridge) return win;
  }
  return null;
}, 90000, 300);

const audienceReady = () => until(async () => {
  for (const win of liveWindows()) {
    if (win.webContents.isLoading()) continue;
    if (!/audience-display\.html/.test(urlOf(win))) continue;
    const surface = await run(win, `Boolean(document.querySelector('.program-surface'))`).catch(() => false);
    if (surface) return win;
  }
  return null;
}, 60000, 200);

/* The verse text before the take came down, or the next take is measured
   against a surface that already carried it. */
async function clearScreen(op, display, marker) {
  await run(op, `(() => {
    const el = document.querySelector('.titlebar-clear-btn');
    if (el) el.click();
    return Boolean(el);
  })()`);
  await until(() => run(display, `(() => {
    const surface = document.querySelector('.program-surface');
    if (!surface) return true;
    return !(surface.textContent || '').includes(${JSON.stringify(marker)});
  })()`).catch(() => false), 8000, 100);
  await run(display, `window.__bspLatency = null`).catch(() => {});
}

async function measure(op, display, verse) {
  const installed = await run(display, probe(verse.marker));
  if (!installed) return { error: 'the probe could not be installed' };

  /* Nothing of the previous verse may still be on the display, or its phrase is
     read as this click's take and the reading comes out early. */
  const cleared = await until(async () => {
    const present = await run(display, `(() => (document.body.innerText || '').includes(${JSON.stringify(verse.marker)}))()`).catch(() => true);
    return present === false;
  }, 5000, 50);
  if (!cleared) return { error: 'the display still held the previous verse when this one was clicked' };

  /* Arm the reading for this click, so nothing stamped before it counts. */
  const armed = await run(display, 'window.__bspArm ? window.__bspArm() : false');
  if (!armed) return { error: 'the probe could not be armed' };

  /* The clock starts inside the operator's own click, not in this harness: the
     hop to the operator window and the eval of the click are not the push.
     It is read before the dispatch, not after: the display is another process,
     and on a loaded machine it can take the frame and paint it before this
     renderer runs the next line, which stamped a click later than its own
     verse's paint and made the reading look like it never arrived. */
  const clickedAt = await run(op, `(() => {
    const row = Array.from(document.querySelectorAll('.row-hover'))
      .find((el) => (el.textContent || '').includes(${JSON.stringify(verse.marker)}));
    if (!row) return false;
    const opts = { bubbles: true, cancelable: true, view: window };
    const clickedAt = Date.now();
    row.dispatchEvent(new MouseEvent('click', opts));
    row.dispatchEvent(new MouseEvent('dblclick', opts));
    return clickedAt;
  })()`);
  if (!clickedAt) return { error: `no verse row carrying ${verse.marker}` };

  /* The display taking the frame this click handed over. A frame handed over
     long before the click is a leftover from the clear and is skipped. */
  const took = await until(async () => {
    const value = await run(display, READING);
    if (!value || !value.stateAt) return null;
    if (value.handedAt && value.handedAt < clickedAt - 250) return null;
    return value;
  }, 12000, 10);
  if (!took) return { error: 'the display never took the pushed verse' };

  const reading = await until(async () => {
    const value = await run(display, READING);
    if (!value || !value.visibleAt || value.visibleAt < clickedAt) return null;
    return value;
  }, 12000, 20);
  if (!reading) {
    const diagnostic = await run(display, `(async () => {
      const state = await window.BSP.display.getState().catch(() => null);
      const surface = document.querySelector('.program-surface');
      return JSON.stringify({
        scene: state && state.scene ? { type: state.scene.type, name: state.scene.name } : null,
        probe: window.__bspLatency || null,
        animation: surface ? getComputedStyle(surface).animationName : '',
        text: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 200),
      });
    })()`).catch(() => 'unreadable');
    return { error: `the verse never became visible — ${diagnostic}` };
  }

  return {
    /* The display taking the frame, counted from the moment it was handed over,
       and the click-to-handover wait next to it. */
    transport: took.handedAt ? took.stateAt - took.handedAt : took.stateAt - clickedAt,
    dispatch: took.handedAt ? Math.max(0, took.handedAt - clickedAt) : 0,
    /* Date.now counts whole milliseconds, so a stamp in the click's own
       millisecond can read one millisecond early. */
    applied: Math.max(0, reading.appliedAt - clickedAt),
    visible: Math.max(0, reading.visibleAt - clickedAt),
    via: reading.via,
  };
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });

  const op = await operatorReady();
  if (!op) throw new Error('the operator window never exposed the bridge');

  /* The bridge exists before the TitleBar has drawn, so clicking blind raced the
     first render here: a red run that measured nothing. Wait for the button. */
  const opened = await run(op, `(async () => {
    const deadline = Date.now() + 15000;
    let el = null;
    while (Date.now() < deadline) {
      el = document.querySelector('button[aria-label="Audience Display"]');
      if (el) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!el) return false;
    el.click();
    return true;
  })()`);
  check('the audience display opens from the TitleBar', opened);
  const display = await audienceReady();
  check('the audience display is up and drawing', Boolean(display));
  if (!display) throw new Error('no audience display window');

  await wait(700);

  /* A fresh profile opens on the welcome canvas, so the panels are opened the
     way a first-launch operator opens them. */
  const dockOpened = await run(op, `(() => {
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (restore) { restore.click(); return 'default layout'; }
    const chip = Array.from(document.querySelectorAll('.dock-empty__chip'))
      .find((el) => (el.textContent || '').trim() === 'Bible');
    if (chip) { chip.click(); return 'bible chip'; }
    return 'already open';
  })()`);
  check('the dock opens', Boolean(dockOpened), String(dockOpened));
  await wait(700);
  const tabbed = await run(op, `(() => {
    const tab = Array.from(document.querySelectorAll('.dv-tab'))
      .find((el) => (el.textContent || '').trim() === 'Bible');
    if (!tab) return false;
    tab.click();
    return true;
  })()`);
  check('the Bible tab draws its panel', tabbed);

  const verse = await until(() => run(op, `(() => {
    const rows = Array.from(document.querySelectorAll('.row-hover'))
      .filter((el) => el.offsetParent !== null)
      .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim())
      .filter((text) => text.length > 40);
    for (const text of rows) {
      const longest = text.split(' ')
        .map((word) => (word.match(/^[A-Za-z]+$/) || [''])[0])
        .filter((word) => word.length >= 6)
        .sort((a, b) => b.length - a.length)[0];
      if (longest) return { text, marker: longest };
    }
    return null;
  })()`), 25000, 250);
  check('the panel lists a verse to take', Boolean(verse), verse ? `${verse.marker} in “${verse.text.slice(0, 70)}…”` : 'none');
  if (!verse) {
    const text = await run(op, 'document.body.innerText.replace(/\\s+/g, " ").slice(0, 600)');
    console.log(`      operator body: ${text}`);
    throw new Error('the Bible panel never listed a verse');
  }

  const runs = { shipped: [], fade: [] };
  const paths = [
    { key: 'shipped', label: 'shipped default', settings: null, times: 3 },
    { key: 'fade', label: `fade ${FADE_SECONDS}s`, settings: `{ transitionType: 'fade', duration: ${FADE_SECONDS} }`, times: 3 },
  ];

  for (const path of paths) {
    if (path.settings) {
      await run(op, `window.__BSP_TEST__.store.getState().setFxSettings(${path.settings})`);
      await wait(150);
    }
    for (let i = 0; i < path.times; i += 1) {
      await clearScreen(op, display, verse.marker);
      /* Let the clear's own repaint finish, or the next take is measured
         against a renderer still drawing the one before it. */
      await wait(400);
      const reading = await measure(op, display, verse);
      if (reading.error) {
        check(`${path.label} take reaches the display (run ${i + 1})`, false, reading.error);
        continue;
      }
      runs[path.key].push(reading);
      console.log(
        `      ${path.label} run ${i + 1}: pushed ${reading.transport ?? '?'} ms, in the DOM ${reading.applied} ms, fully visible ${reading.visible} ms (${reading.via})`,
      );
    }
  }

  const visibleOf = (key) => runs[key].map((r) => r.visible);
  const appliedOf = (key) => runs[key].map((r) => r.applied);
  const transportOf = (key) => runs[key].map((r) => r.transport).filter((ms) => typeof ms === 'number');

  const shipped = visibleOf('shipped');
  const fade = visibleOf('fade');
  const fadeFloor = FADE_SECONDS * 1000 * 0.9;

  check(
    'a verse take is fully visible inside 250 ms of the click',
    shipped.length > 0 && median(shipped) <= 250,
    shipped.length ? `median ${median(shipped)} ms, worst ${Math.max(...shipped)} ms` : 'no reading',
  );
  check(
    'the verse is pushed to the display at once',
    transportOf('shipped').length > 0 && median(transportOf('shipped')) <= 50,
    transportOf('shipped').length
      ? `median ${median(transportOf('shipped'))} ms from the frame being handed to the display to its taking it`
      : 'no reading',
  );
  check(
    'the verse is in the display DOM well before it is readable',
    appliedOf('shipped').length > 0 && median(appliedOf('shipped')) <= 150,
    appliedOf('shipped').length ? `median ${median(appliedOf('shipped'))} ms` : 'no reading',
  );
  /* The control: a dissolve has to read as late, or a probe that stopped at the
     DOM commit would call every take instant and the numbers above would mean
     nothing. */
  check(
    `the measurement sees a ${FADE_SECONDS}s fade as late, not instant`,
    fade.length > 0 && median(fade) >= fadeFloor,
    fade.length
      ? `median ${median(fade)} ms against ${fadeFloor} ms of fade` +
        (runs.fade.length ? `, DOM at ${median(appliedOf('fade'))} ms` : '')
      : 'no reading',
  );
  check(
    'that fade is longer than the budget the shipped path is held to',
    fade.length > 0 && median(fade) > 250,
    fade.length ? `${median(fade)} ms against a 250 ms budget` : 'no reading',
  );

  fs.writeFileSync(path.join(OUT, 'timings.json'), JSON.stringify({
    verse: { marker: verse.marker, text: verse.text },
    fadeSeconds: FADE_SECONDS,
    medians: {
      shipped: shipped.length ? median(shipped) : null,
      fade: fade.length ? median(fade) : null,
      applied: appliedOf('shipped').length ? median(appliedOf('shipped')) : null,
    },
    runs,
  }, null, 2));

  if (failures.length > 0) {
    console.log(`text-latency: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('text-latency: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
