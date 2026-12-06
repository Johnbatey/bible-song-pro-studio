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

   Three numbers are taken for each item:

     applied  — when the display's DOM first carries the item (the state
                arrived and React committed it);
     painted  — when the item is actually on screen: the first presented video
                frame for a clip, or two presented frames after the commit for
                an image, whose background still has to decode;
     total    — painted minus the moment the click was dispatched, which is
                what the operator feels.

   The walls here are ceilings for a busy machine, not targets: a take has to be
   pushed to the display inside 75 ms — that leg is this app's own work and is
   the one a regression would stretch — and be on screen inside 1.2 s for a
   picture and 1.5 s for a clip's first frame, which is what the medium needs on
   a machine under load. The measured medians are printed on every run so a
   drift from tens of milliseconds is visible long before a ceiling trips.

   Run: npm run verify:media-latency   (needs a build in dist/)

   No headless fallback: without a display there is no screen to measure.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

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

/* The probe, installed before the click: it records when the display's DOM
   carries the item, and when that item is on the screen. `presented` is a
   requestVideoFrameCallback for a clip — the only signal that says a frame
   was shown rather than merely decoded — and two presentation frames for an
   image, whose CSS background still has to decode before it paints. */
const probe = (marker) => `(() => {
  const marker = ${JSON.stringify(marker)};
  const reading = { marker, stateAt: 0, appliedAt: 0, paintedAt: 0, via: '' };
  window.__bspLatency = reading;
  /* The moment the pushed state lands in this page, so the click-to-screen
     wait can be split into transport and rendering rather than guessed at.
     The display page receives its state on onMessage, one message per push. */
  try {
    window.BSP.display.onMessage((msg) => {
      if (!msg) return;
      if (msg.type === 'display:update' || msg.scene !== undefined) {
        if (!reading.stateAt) reading.stateAt = Date.now();
      }
    });
  } catch { /* a page without the bridge is not this check */ }
  const surface = () => document.querySelector('.program-surface');
  const video = () => {
    const root = surface();
    if (!root) return null;
    return Array.from(root.querySelectorAll('video'))
      .find((el) => (el.currentSrc || el.src || '').includes(marker)) || null;
  };
  const image = () => {
    const root = surface();
    if (!root) return null;
    return Array.from(root.querySelectorAll('img'))
      .find((el) => (el.src || '').includes(marker)) || null;
  };
  /* The picture is a CSS background on one of the surface's own layers, so the
     item counts as arrived when the mark appears anywhere the surface draws:
     reading computed styles on the outer element alone missed the layer that
     actually carries it. */
  const paintedElement = () => video() || image();
  const arrived = () => {
    const root = surface();
    return Boolean(root && root.outerHTML.includes(marker));
  };
  const tick = () => {
    if (reading.paintedAt) return;
    if (!arrived()) { requestAnimationFrame(tick); return; }
    const element = paintedElement();
    reading.appliedAt = Date.now();
    reading.via = element ? element.tagName.toLowerCase() : 'layer';
    const painted = () => {
      requestAnimationFrame(() => {
        reading.paintedAt = Date.now();
      });
    };
    if (element && element.tagName === 'VIDEO' && typeof element.requestVideoFrameCallback === 'function') {
      /* A presented frame is the only signal that says the clip is on the
         screen rather than merely mounted. */
      element.requestVideoFrameCallback(painted);
    } else if (element && element.tagName === 'IMG' && typeof element.decode === 'function') {
      /* An image that is decoded is what the next frame can draw. */
      element.decode().then(painted).catch(painted);
    } else {
      requestAnimationFrame(painted);
    }
  };
  requestAnimationFrame(tick);
  return true;
})()`;

const probeReading = (win) => run(win, `window.__bspLatency || null`);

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

  const t0 = Date.now();
  const clicked = await run(op, `(() => {
    const tile = Array.from(document.querySelectorAll('[title]'))
      .find((el) => (el.title || '').startsWith(${JSON.stringify(item.name)}));
    if (!tile) return false;
    const opts = { bubbles: true, cancelable: true, view: window };
    tile.dispatchEvent(new MouseEvent('click', opts));
    tile.dispatchEvent(new MouseEvent('dblclick', opts));
    return true;
  })()`);
  if (!clicked) return { error: `no tile titled ${item.name}` };

  const reading = await until(async () => {
    const value = await probeReading(display);
    return value && value.paintedAt ? value : null;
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
    transport: reading.stateAt ? reading.stateAt - t0 : null,
    applied: reading.appliedAt - t0,
    painted: reading.paintedAt - t0,
    response: reading.appliedAt - (reading.stateAt || t0),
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
  const opened = await run(op, `(() => {
    const el = document.querySelector('button[aria-label="Audience Display"]');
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

  const results = {};
  for (const item of [
    { name: IMAGE_NAME, marker: `/media/${IMAGE_ID}`, budget: 1200, runs: 5 },
    { name: VIDEO_NAME, marker: `/media/${VIDEO_ID}`, budget: 1500, runs: 3 },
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
        `      ${item.name} run ${i + 1}: pushed ${reading.transport ?? '?'} ms, in the DOM ${reading.applied} ms, on screen ${reading.painted} ms (${reading.via})`,
      );
    }
    const painted = readings.map((r) => r.painted);
    const applied = readings.map((r) => r.applied);
    results[item.name] = { painted, applied };
    check(
      `${item.name} is on screen within ${item.budget} ms of the click`,
      painted.length > 0 && median(painted) <= item.budget,
      painted.length ? `median ${median(painted)} ms, worst ${Math.max(...painted)} ms` : 'no reading',
    );
    check(
      `${item.name} reaches the display's DOM well before that`,
      applied.length > 0 && median(applied) <= 400,
      applied.length ? `median ${median(applied)} ms` : 'no reading',
    );
    /* The push is the part this app controls; a click that waits on anything
       before it leaves the operator window is the fault this pins. */
    const transport = readings.map((r) => r.transport).filter((ms) => typeof ms === 'number');
    check(
      `${item.name} is pushed to the display at once`,
      transport.length > 0 && median(transport) <= 75,
      transport.length ? `median ${median(transport)} ms` : 'no reading',
    );
  }

  /* The screen, not the DOM: the magenta fixture has to be in the captured
     frame after the last take. */
  await clearScreen(op, display);
  await wait(150);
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
