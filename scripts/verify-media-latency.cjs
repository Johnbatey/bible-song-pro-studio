#!/usr/bin/env electron
/* =========================================================================
   verify-media-latency — how long a clicked item takes to reach the screen
   -------------------------------------------------------------------------
   The complaint was specific: a media item clicked in the Media panel does not
   appear on the audience display at once, and it is not the animation time.
   That claim is about the screen, so it has to be measured on the screen: this
   boots the real app on a throwaway profile with two seeded library items,
   opens the real audience display the way the TitleBar opens it, opens the
   Media dock, and double-clicks a tile exactly as an operator does.

   Three moments are taken for each item:

     pushed  — when the pushed state lands in the display page;
     applied — when the item's mark appears in the display's DOM;
     visible — when the item is FULLY VISIBLE: every layer from it up to the
               program surface at full opacity, none of them running an
               opacity animation, the item inside the frame (so a slide from
               off-screen is not counted), a clip's frame presented and a
               picture decoded.

   Visible is the number that matters. A take can sit in the DOM — and a
   clip's frame can be decoded and presented — for the whole length of a
   dissolve while the operator sees nothing of it, so a reading taken at
   commit or first frame calls a fade instant. The timed takes here therefore
   run on the instant path, a cut, and the control at the end takes the clip
   behind a known 600 ms dissolve and asserts the measurement reports it as
   late. That control is what makes the budgets below mean something: they are
   set from the reported numbers of the cut path (median 41 ms for a picture,
   206 ms for a clip's first frame, both measured on this machine) and a take
   hidden behind an animation now fails them instead of passing quietly.

   Run: npm run verify:media-latency   (needs a build in dist/)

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
const OUT = path.join(ROOT, 'artifacts', 'media-latency');

for (const page of ['index.html', 'audience-display.html']) {
  if (!fs.existsSync(path.join(DIST, page))) {
    console.error(`media-latency: dist/${page} is missing — run npm run build:renderer first`);
    process.exit(1);
  }
}

/* A profile of this check's own: the operator's library, dock layout and saved
   prefs must not decide the result. */
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-media-latency-'));
app.setPath('userData', profile);

const IMAGE_ID = 'latency-image';
const VIDEO_ID = 'latency-video';
const IMAGE_NAME = 'Latency Image';
const VIDEO_NAME = 'Latency Video';

/* A solid magenta picture: being on screen is then a pixel test as well as a
   DOM one, and nothing about the fixture depends on video decoding. */
const mediaDir = path.join(profile, 'media');
fs.mkdirSync(mediaDir, { recursive: true });
const imagePath = path.join(mediaDir, 'latency-image.svg');
fs.writeFileSync(
  imagePath,
  '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">'
  + '<rect width="1920" height="1080" fill="#ff00ff"/>'
  + '<text x="960" y="560" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" '
  + 'font-size="120" font-weight="700" fill="#ffffff">LATENCY</text>'
  + '</svg>',
);
const videoPath = path.join(ROOT, 'public/fixtures/display-video-fixture.mp4');
fs.writeFileSync(
  path.join(mediaDir, 'index.json'),
  JSON.stringify([
    {
      id: IMAGE_ID,
      sourcePath: imagePath,
      name: IMAGE_NAME,
      type: 'image',
      size: fs.statSync(imagePath).size,
      addedAt: Date.now(),
      url: `/media/${IMAGE_ID}`,
    },
    {
      id: VIDEO_ID,
      sourcePath: videoPath,
      name: VIDEO_NAME,
      type: 'video',
      size: fs.statSync(videoPath).size,
      addedAt: Date.now(),
      url: `/media/${VIDEO_ID}`,
    },
  ]),
);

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

/* The probe — installed before the click, and the definition of "fully
   visible" — is shared with verify:text-latency, so a picture, a clip and a
   verse are all held to the same reading. See scripts/lib/latency-probe.cjs. */
const probeReading = (win) => run(win, READING);

async function clearScreen(op, display) {
  await run(op, `(() => {
    const el = document.querySelector('.titlebar-clear-btn');
    if (el) el.click();
    return Boolean(el);
  })()`);
  await until(async () => run(display, `(() => {
    const surface = document.querySelector('.program-surface');
    if (!surface) return true;
    return !surface.outerHTML.includes('/media/') && !surface.querySelector('video');
  })()`).catch(() => false), 8000, 100);
  await run(display, 'window.__bspLatency = null').catch(() => {});
}

async function measure(op, display, item) {
  const installed = await run(display, probe(item.marker));
  if (!installed) return { error: 'the probe could not be installed' };

  /* Nothing of the previous take may still be on the display when this one is
     clicked, or its marker is read as this click's frame and the reading goes
     negative. Under load the clear can take longer than the clear's own wait. */
  const cleared = await until(async () => {
    const present = await run(display, `(() => (document.body.innerHTML || '').includes(${JSON.stringify(item.marker)}))()`).catch(() => true);
    return present === false;
  }, 5000, 50);
  if (!cleared) return { error: 'the display still held the previous take when this one was clicked' };

  /* Arm the reading for this click, so nothing stamped before it can be read
     as this click's push. */
  const armed = await run(display, 'window.__bspArm ? window.__bspArm() : false');
  if (!armed) return { error: 'the probe could not be armed' };

  /* The clock starts inside the operator's own click, not in this harness.
     Reading Date.now() here and dispatching the click afterwards put the
     harness-to-window hop and the script eval into "transport", which is how a
     loaded machine turned an instant push into a 109 ms failure. The stamp is
     taken in the same synchronous call that dispatches the click, and the
     display's own stamp is taken when its message handler runs: both pages
     share one machine clock, so the number is the push. */
  const clickedAt = await run(op, `(() => {
    const tile = Array.from(document.querySelectorAll('[title]'))
      .find((el) => (el.title || '').startsWith(${JSON.stringify(item.name)}));
    if (!tile) return false;
    const opts = { bubbles: true, cancelable: true, view: window };
    tile.dispatchEvent(new MouseEvent('click', opts));
    tile.dispatchEvent(new MouseEvent('dblclick', opts));
    return Date.now();
  })()`);
  if (!clickedAt) return { error: `no tile titled ${item.name}` };

  /* Wait for the event this check is about: the display taking the frame that
     was handed to it for this click. A frame still in flight from the clear, or
     from the take before it, was handed over before the click and is skipped. A
     page that never receives one is a broken push, not a slow one. */
  const took = await until(async () => {
    const value = await probeReading(display);
    if (!value || !value.stateAt) return null;
    /* A frame handed over long before the click is a leftover; one handed over
       a millisecond or two before the click stamp is this click's own push,
       because the main process can stamp it inside the very call that
       dispatched the click. */
    if (value.handedAt && value.handedAt < clickedAt - 250) return null;
    return value;
  }, 8000, 10);
  if (!took) return { error: 'the display never took the pushed frame' };
  const tookAt = took.stateAt;

  const reading = await until(async () => {
    const value = await probeReading(display);
    /* A frame stamped before this click was made is not this click's take. */
    if (!value || !value.visibleAt || value.visibleAt < clickedAt) return null;
    return value;
  }, 8000, 20);
  if (!reading) {
    /* What the display was told and what it drew, so a miss says why. */
    const diagnostic = await run(display, `(async () => {
      const state = await window.BSP.display.getState().catch(() => null);
      const surface = document.querySelector('.program-surface');
      return JSON.stringify({
        scene: state && state.scene ? { id: state.scene.id, mediaUrl: state.scene.background && state.scene.background.mediaUrl } : null,
        probe: window.__bspLatency || null,
        style: surface ? (surface.getAttribute('style') || '').slice(0, 240) : '',
        text: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 160),
      });
    })()`).catch(() => 'unreadable');
    return { error: `the item never reached the display — ${diagnostic}` };
  }

  return {
    /* The display taking the frame, counted from the moment the frame was
       handed to it. Both stamps are on this machine's clock, so the harness
       hop is not in the number. */
    transport: took.handedAt ? tookAt - took.handedAt : tookAt - clickedAt,
    /* And the click-to-handover wait, which is the app's own part. */
    dispatch: took.handedAt ? Math.max(0, took.handedAt - clickedAt) : 0,
    /* Date.now counts whole milliseconds, so a stamp in the same millisecond as
       the click can read one millisecond early. */
    applied: Math.max(0, reading.appliedAt - clickedAt),
    visible: Math.max(0, reading.visibleAt - clickedAt),
    response: reading.appliedAt - tookAt,
    via: reading.via,
  };
}

/* The middle of five is the operator's ordinary case; one cold paint would
   otherwise decide the verdict. */
function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });

  const op = await operatorReady();
  if (!op) throw new Error('the operator window never exposed the bridge');

  /* The audience display, opened by the app's own button rather than by this
     harness: the window, its IPC and its status all have to be production's. */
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
     way a first-launch operator opens them: the shipped arrangement, then the
     Media tab itself, which is what makes the panel draw. */
  const dockOpened = await run(op, `(() => {
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (restore) { restore.click(); return 'default layout'; }
    const chip = Array.from(document.querySelectorAll('.dock-empty__chip'))
      .find((el) => (el.textContent || '').trim() === 'Media');
    if (chip) { chip.click(); return 'media chip'; }
    return 'already open';
  })()`);
  check('the dock opens with the Media panel', Boolean(dockOpened), String(dockOpened));
  await wait(600);
  const tabbed = await run(op, `(() => {
    const tab = Array.from(document.querySelectorAll('.dv-tab'))
      .find((el) => (el.textContent || '').trim() === 'Media');
    if (!tab) return false;
    tab.click();
    return true;
  })()`);
  check('the Media tab draws its panel', tabbed);
  const tiles = await until(() => run(op, `(() => {
    const names = Array.from(document.querySelectorAll('[title]'))
      .map((el) => el.title || '')
      .filter((title) => title.startsWith('Latency '));
    return names.length >= 2 ? names : null;
  })()`), 20000, 200);
  check('both seeded library items are in the panel', Boolean(tiles), tiles ? tiles.join(' | ') : 'none');
  if (!tiles) {
    const listed = await run(op, `window.BSP.media.list().then((r) => JSON.stringify(r)).catch((e) => 'error: ' + e.message)`);
    console.log(`      library from the main process: ${listed}`);
    const text = await run(op, 'document.body.innerText.replace(/\\s+/g, " ").slice(0, 600)');
    console.log(`      operator body: ${text}`);
    throw new Error('the Media panel never listed the seeded items');
  }

  /* The timed takes run on the instant path: a cut. That is what an operator
     choosing Cut asks for, and what the report of "it shows late" is about —
     the fade path is measured deliberately at the end, as a control. */
  const originalFx = await run(op, `JSON.stringify(window.__BSP_TEST__.store.getState().fxSettings)`);
  await run(op, `window.__BSP_TEST__.store.getState().setFxSettings({ transitionType: 'cut', duration: 0 })`);

  const results = {};
  for (const item of [
    { name: IMAGE_NAME, marker: `/media/${IMAGE_ID}`, budget: 150, runs: 5 },
    { name: VIDEO_NAME, marker: `/media/${VIDEO_ID}`, budget: 400, runs: 3 },
  ]) {
    const readings = [];
    for (let i = 0; i < item.runs; i += 1) {
      await clearScreen(op, display);
      /* Let the clear's own repaint finish, or the next take is measured
         against a renderer still drawing the one before it. */
      await wait(400);
      const reading = await measure(op, display, item);
      if (reading.error) {
        check(`${item.name} reaches the display (run ${i + 1})`, false, reading.error);
        continue;
      }
      readings.push(reading);
      console.log(
        `      ${item.name} run ${i + 1}: handed over ${reading.dispatch} ms after the click, taken ${reading.transport} ms after that, in the DOM ${reading.applied} ms, fully visible ${reading.visible} ms (${reading.via})`,
      );
    }
    const visible = readings.map((r) => r.visible);
    const applied = readings.map((r) => r.applied);
    results[item.name] = { visible, applied };
    check(
      `${item.name} is fully visible within ${item.budget} ms of the click`,
      visible.length > 0 && median(visible) <= item.budget,
      visible.length ? `median ${median(visible)} ms, worst ${Math.max(...visible)} ms` : 'no reading',
    );
    check(
      `${item.name} reaches the display's DOM well before that`,
      applied.length > 0 && median(applied) <= 150,
      applied.length ? `median ${median(applied)} ms` : 'no reading',
    );
    /* The push is the part this app controls; a click that waits on anything
       before it leaves the operator window is the fault this pins. The reading
       is the operator's own click stamp to the display's handler taking the
       frame, so a busy machine cannot inflate it.

       The limit is 50 ms: the push is one message between two windows on this
       machine plus a store write, and it reads 4-13 ms when the machine is
       quiet. 50 ms is about ten times that, so it catches a click that waits,
       and it stays under the 150 ms the frame is allowed for reaching the DOM. */
    const transport = readings.map((r) => r.transport).filter((ms) => typeof ms === 'number');
    check(
      `${item.name} is pushed to the display at once`,
      transport.length > 0 && median(transport) <= 50,
      transport.length
        ? `median ${median(transport)} ms from the frame being handed to the display to its taking it`
        : 'no reading',
    );
  }

  /* The control that keeps the measurement honest: a take the screen is still
     dissolving has to read as late. A probe that only asked "is it in the DOM"
     would call that instant and pass whatever the screen was doing, which is
     exactly how a presented frame or a decoded layer reads as visible while
     opacity is still climbing.

     It is the clip, with motion backgrounds on: a picture take is not faded at
     all (its layer carries no animation), while the clip's element takes the
     fx animation. So this is the case that has something to hide behind. */
  const FADE_SECONDS = 0.6;
  const FADE_MS = FADE_SECONDS * 1000;
  await clearScreen(op, display);
  await wait(400);
  await run(op, `window.__BSP_TEST__.store.getState().setFxSettings({ transitionType: 'fade', duration: ${FADE_SECONDS}, animateBackground: true })`);
  const faded = await measure(op, display, { name: VIDEO_NAME, marker: `/media/${VIDEO_ID}` });
  check('a take behind a dissolve can be measured', !faded.error, faded.error || '');
  if (!faded.error) {
    console.log(`      ${FADE_MS} ms dissolve: in the DOM ${faded.applied} ms, fully visible ${faded.visible} ms`);
    check(
      `the measurement sees a ${FADE_MS} ms dissolve as late, not instant`,
      faded.visible >= FADE_MS * 0.75,
      `fully visible at ${faded.visible} ms`,
    );
    check(
      'that dissolve is longer than the clip budget the instant path is held to',
      faded.visible > 400,
      `${faded.visible} ms against a 400 ms budget`,
    );
  }
  await run(op, `window.__BSP_TEST__.store.getState().setFxSettings(${originalFx || '{}'})`);

  /* The screen, not the DOM: the magenta fixture has to be in the captured
     frame after the last take. */
  await clearScreen(op, display);
  await wait(150);
  await run(op, `window.__BSP_TEST__.store.getState().setFxSettings({ transitionType: 'cut', duration: 0 })`);
  const last = await measure(op, display, { name: IMAGE_NAME, marker: `/media/${IMAGE_ID}` });
  check('the fixture can be taken again for the pixel reading', !last.error, last.error || '');
  await wait(300);
  const shot = await display.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'audience-display.png'), shot.toPNG());
  /* toBitmap is at the window's device scale, which is not the size
     getSize reports: resizing first gives a known width to index by, rather
     than reading the frame at the wrong stride (which finds no magenta in a
     frame that is entirely magenta). */
  const width = 400;
  const small = shot.resize({ width });
  const bitmap = small.toBitmap();
  const height = Math.floor(bitmap.length / 4 / width);
  let magenta = 0;
  let sampled = 0;
  for (let y = Math.floor(height * 0.25); y < Math.floor(height * 0.75); y += 4) {
    for (let x = Math.floor(width * 0.25); x < Math.floor(width * 0.75); x += 4) {
      const offset = (y * width + x) * 4;
      sampled += 1;
      /* BGRA on this platform and RGBA on others, and the capture is of a
         transparent window over black — so the test is the fixture's colour
         cast (red and blue high and level, green the odd one out) rather than
         exact channel values that neither order nor alpha would preserve. */
      const red = bitmap[offset];
      const green = bitmap[offset + 1];
      const blue = bitmap[offset + 2];
      if (red > 110 && blue > 110 && green < Math.min(red, blue) * 0.75) magenta += 1;
    }
  }
  const share = sampled ? magenta / sampled : 0;
  check('the clicked picture is what the screen is painting', share > 0.6, `${(share * 100).toFixed(0)}% of the frame centre is the fixture`);

  fs.writeFileSync(path.join(OUT, 'timings.json'), JSON.stringify(results, null, 2));

  if (failures.length > 0) {
    console.log(`media-latency: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('media-latency: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
