#!/usr/bin/env electron
/* =========================================================================
   verify-slide-stage-latency — does a slide, or the stage, wait the way a
   verse used to?
   -------------------------------------------------------------------------
   The verse take now cuts, and verify:text-latency holds it to 250 ms. The
   same question was never asked of the other two animated surfaces:

     slides — slideFxSettings, which the presentation panel stamps on every
              slide it projects;
     stage  — the confidence display, which has no fx of its own: useStageSync
              hands it the active surface's settings, so a verse follows
              fxSettings and a slide follows slideFxSettings.

   This boots the real app on a throwaway profile, opens the audience display
   and the stage display the way the TitleBar opens them, projects a slide onto
   both, and reads the shared probe on each: the moment the slide's text is
   fully visible, not the moment it lands in the DOM. The shipped settings are
   read from the fresh profile first, so the answer to "what does a new install
   actually ship" is measured rather than assumed.

   Paths:

     shipped — the slide settings as they ship, which is a cut: this is what a
               church sees on first launch;
     fade    — the same advance behind the 0.5 s dissolve, as a control: the
               reading has to see it, or none of these numbers mean anything.

   Run: npm run verify:slide-stage-latency   (needs a build in dist/)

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
const OUT = path.join(ROOT, 'artifacts', 'slide-stage-latency');

for (const page of ['index.html', 'audience-display.html', 'stage-display.html']) {
  if (!fs.existsSync(path.join(DIST, page))) {
    console.error(`slide-stage-latency: dist/${page} is missing — run npm run build:renderer first`);
    process.exit(1);
  }
}

/* A profile of this check's own: an operator's saved slide fx or dock layout
   must not decide the result. */
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-slide-stage-latency-'));
app.setPath('userData', profile);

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

const pageReady = (pattern, selector, timeoutMs = 60000) => until(async () => {
  for (const win of liveWindows()) {
    if (win.webContents.isLoading()) continue;
    if (!pattern.test(urlOf(win))) continue;
    const drawn = await run(win, `Boolean(document.querySelector(${JSON.stringify(selector)}))`).catch(() => false);
    if (drawn) return win;
  }
  return null;
}, timeoutMs, 200);

/* Each take carries its own phrase, because both the probe and the surfaces
   identify an item by it: a repeated one would read the slide already on
   screen as the new take. */
const MARKER = 'Latency slide alpha';
const markerFor = (label, run) => `${MARKER} ${label} ${run}`;

/* The duration the slide settings keep for a dissolve — the look they shipped
   with until the default moved to a cut, and the control this check fades
   through. */
const FADE_SECONDS = 0.5;

/** The scene the presentation panel builds, with whatever fx it is set to. */
const projectSlide = (fx, marker) => `(() => {
  const fx = ${fx ? JSON.stringify(fx) : 'null'} || window.__BSP_TEST__.store.getState().slideFxSettings;
  const marker = ${JSON.stringify(marker)};
  const scene = {
    id: 'slide-latency-' + Date.now(),
    name: 'Latency Slide',
    type: 'presentation',
    content: {
      text: marker,
      /* A real native slide carrying the marker as a text layer, so both
         surfaces paint it through the slide path an operator's deck takes. */
      slide: {
        kind: 'native',
        sizeEmu: { cx: 12192000, cy: 6858000 },
        elements: [{
          id: 'latency-text', type: 'text',
          x: 8, y: 40, width: 84, height: 20,
          content: marker,
          fontSize: 64, fontWeight: 600, color: '#ffffff', textAlign: 'center',
        }],
      },
      slideId: '0',
      slides: [{ id: '0', text: marker, notes: '' }],
    },
    transition: { type: fx.transitionType, duration: fx.duration, animateBackground: fx.animateBackground },
    animateBackground: fx.animateBackground,
  };
  window.__BSP_TEST__.store.getState().projectScene(scene, { direct: true });
  return { type: fx.transitionType, duration: fx.duration };
})()`;

/** Nothing on either screen carrying the marker, and no stale reading. */
async function clearScreens(op, display, stage) {
  await run(op, `window.__BSP_TEST__.store.getState().setCurrentScene(null)`).catch(() => {});
  await until(async () => {
    const onDisplay = await run(display, `!((document.querySelector('.program-surface') || {}).textContent || '').includes(${JSON.stringify(MARKER)})`).catch(() => true);
    const onStage = await run(stage, `!((document.querySelector('.stage-stage') || {}).textContent || '').includes(${JSON.stringify(MARKER)})`).catch(() => true);
    return onDisplay && onStage;
  }, 8000, 100);
  await run(display, 'window.__bspLatency = null').catch(() => {});
  await run(stage, 'window.__bspLatency = null').catch(() => {});
}

async function measure(op, fx, marker, display, stage) {
  const installed = await Promise.all([
    run(display, probe(marker, '.program-surface')),
    run(stage, probe(marker, '.stage-stage')),
  ]);
  if (!installed[0] || !installed[1]) return { error: 'a probe could not be installed' };

  const t0 = Date.now();
  const projected = await run(op, projectSlide(fx, marker));
  if (!projected) return { error: 'the slide could not be projected' };

  const readings = await until(async () => {
    const values = await Promise.all([
      run(display, READING),
      run(stage, READING),
    ]);
    return values[0] && values[0].visibleAt && values[1] && values[1].visibleAt ? values : null;
  }, 12000, 20);
  if (!readings) {
    const diagnostic = await run(stage, `JSON.stringify({
      probe: window.__bspLatency || null,
      text: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 160),
    })`).catch(() => 'unreadable');
    return { error: `the slide never became visible — stage ${diagnostic}` };
  }

  const [shown, cued] = readings;
  return {
    projected,
    display: {
      transport: shown.stateAt ? shown.stateAt - t0 : null,
      applied: shown.appliedAt - t0,
      visible: shown.visibleAt - t0,
      via: shown.via,
    },
    stage: {
      applied: cued.appliedAt - t0,
      visible: cued.visibleAt - t0,
      via: cued.via,
    },
  };
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const times = (list, read) => list.map(read).filter((ms) => typeof ms === 'number');

async function main() {
  fs.mkdirSync(OUT, { recursive: true });

  const op = await operatorReady();
  if (!op) throw new Error('the operator window never exposed the bridge');

  const shipped = await run(op, `(() => {
    const state = window.__BSP_TEST__.store.getState();
    return { slide: state.slideFxSettings, text: state.fxSettings };
  })()`);
  check(
    'a fresh profile reads its shipped settings from the store',
    Boolean(shipped && shipped.slide && shipped.text),
    shipped ? `slide ${shipped.slide.transitionType} ${shipped.slide.duration}s, verse ${shipped.text.transitionType} ${shipped.text.duration}s` : 'no reading',
  );
  check(
    'a slide ships with a cut',
    shipped?.slide?.transitionType === 'cut',
    shipped ? `${shipped.slide.transitionType} ${shipped.slide.duration}s` : 'no reading',
  );

  /* The bridge exists before the TitleBar has drawn, so this waits for the
     button rather than clicking into a render that has not happened yet. */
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
  const display = await pageReady(/audience-display\.html/, '.program-surface');
  check('the audience display is up and drawing', Boolean(display));

  const stageOpened = await run(op, 'window.BSP.openStageDisplay().then(() => true).catch(() => false)');
  check('the stage display opens from the bridge', Boolean(stageOpened));
  const stage = await pageReady(/stage-display\.html/, '.stage-stage');
  check('the stage display is up and drawing', Boolean(stage));
  if (!display || !stage) throw new Error('both screens are needed to measure this');

  await wait(1200);

  const runs = { shipped: [], fade: [] };
  const paths = [
    { key: 'shipped', label: 'shipped slide default', fx: null, times: 3 },
    { key: 'fade', label: `fade ${FADE_SECONDS}s`, fx: { transitionType: 'fade', duration: FADE_SECONDS }, times: 3 },
  ];

  for (const path of paths) {
    await clearScreens(op, display, stage);
    /* Let the clear's repaint finish. */
    await wait(400);
    /* A warm-up take, because a slide's dissolve is a cross-fade: the first
       slide onto an empty screen appears at once, and what an operator waits
       for on a deck is the advance from the slide already up. Without this the
       measurement would only ever see the empty-screen case. */
    const warm = await run(op, projectSlide(path.fx, markerFor(path.key, 'warmup')));
    if (!warm) check(`${path.label} warm-up slide is projected`, false, 'the projection was refused');
    await wait(1200);

    for (let i = 1; i <= path.times; i += 1) {
      const reading = await measure(op, path.fx, markerFor(path.key, i), display, stage);
      if (reading.error) {
        check(`${path.label} slide reaches both screens (run ${i})`, false, reading.error);
        continue;
      }
      runs[path.key].push(reading);
      console.log(
        `      ${path.label} run ${i} (${reading.projected.type} ${reading.projected.duration}s):`
        + ` display visible ${reading.display.visible} ms (DOM ${reading.display.applied}),`
        + ` stage visible ${reading.stage.visible} ms (DOM ${reading.stage.applied})`,
      );
      /* The next take advances from this one, which is the case being measured. */
      await wait(600);
    }
  }

  const displayOf = (key) => times(runs[key], (r) => r.display.visible);
  const stageOf = (key) => times(runs[key], (r) => r.stage.visible);
  const shippedDisplay = displayOf('shipped');
  const shippedStage = stageOf('shipped');
  const fadeDisplay = displayOf('fade');
  const fadeStage = stageOf('fade');
  const fadeFloor = FADE_SECONDS * 1000 * 0.9;

  check(
    'a slide advance is fully visible inside 250 ms of the projection',
    shippedDisplay.length > 0 && median(shippedDisplay) <= 250,
    shippedDisplay.length ? `median ${median(shippedDisplay)} ms, worst ${Math.max(...shippedDisplay)} ms` : 'no reading',
  );
  check(
    'the stage has the advance at that same moment',
    shippedStage.length > 0 && median(shippedStage) <= 250,
    shippedStage.length ? `median ${median(shippedStage)} ms, worst ${Math.max(...shippedStage)} ms` : 'no reading',
  );
  /* The control: a dissolve has to read as late, or a probe that stopped at the
     DOM commit would call every advance instant and the numbers above would
     mean nothing. */
  check(
    `the measurement sees a ${FADE_SECONDS}s dissolve as late, not instant`,
    fadeDisplay.length > 0 && median(fadeDisplay) >= fadeFloor,
    fadeDisplay.length
      ? `median ${median(fadeDisplay)} ms against ${fadeFloor} ms of dissolve`
      : 'no reading',
  );
  check(
    'that dissolve is longer than the budget the shipped path is held to',
    fadeDisplay.length > 0 && median(fadeDisplay) > 250,
    fadeDisplay.length ? `${median(fadeDisplay)} ms against a 250 ms budget` : 'no reading',
  );
  /* The stage's slide zone re-keys the incoming slide instead of cross-fading
     the cell, so an advance there paints at once however the slides are set —
     measured, not assumed: this is the difference between the two screens. */
  check(
    'the stage paints a slide advance without waiting out the dissolve',
    fadeStage.length > 0 && median(fadeStage) <= 250,
    fadeStage.length
      ? `median ${median(fadeStage)} ms, against ${median(fadeDisplay)} ms on the audience display`
      : 'no reading',
  );

  fs.writeFileSync(path.join(OUT, 'timings.json'), JSON.stringify({
    marker: MARKER,
    shippedSettings: shipped,
    fadeSeconds: FADE_SECONDS,
    medians: {
      displayShipped: shippedDisplay.length ? median(shippedDisplay) : null,
      displayFade: fadeDisplay.length ? median(fadeDisplay) : null,
      stageShipped: shippedStage.length ? median(shippedStage) : null,
      stageFade: fadeStage.length ? median(fadeStage) : null,
    },
    runs,
  }, null, 2));

  if (failures.length > 0) {
    console.log(`slide-stage-latency: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('slide-stage-latency: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
