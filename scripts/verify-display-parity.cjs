const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, nativeImage } = require('electron');
const { waitForPaint, missedPaint } = require('./lib/paint.cjs');

const baseUrl = process.argv[2] || 'http://127.0.0.1:5173';
const outDir = path.join(process.cwd(), 'artifacts', 'display-parity');
const width = 1280;
const height = 720;
const fixtures = [
  'Bible Fullscreen',
  'Compare View',
  'Lower Third',
  'Song Credit',
  'Alert And Transcription',
  'Solid Background',
  'Transparent Background',
  'Image Background',
  // The regression this one guards — a scene's library image losing to the
  // theme's flat fill — was invisible in the operator pane, so it has to be
  // caught on the projector side, which is what this run is.
  'Scene Image Over Theme',
  'Video Background',
  // A projected slide has to reach the audience window looking like the board
  // the operator saw. This is the case that fails if the projection stops
  // travelling: the direct render would draw the slide and the audience window
  // would fall back to centred text, which no threshold here would forgive.
  'Projected PowerPoint Slide',
  // The theme's own ground, and a song's ground overriding it. Both resolve
  // from state the audience window is sent rather than from the scene it is
  // showing, so they are exactly the kind of thing that renders in the
  // operator's pane and arrives at the projector as a flat colour.
  'Theme Image Under Verse',
  'Theme Video Under Song',
  'Song Background Over Theme',
];

app.on('window-all-closed', (event) => {
  event.preventDefault();
});

/**
 * Put both captures in the same state before the shutter.
 *
 * Colours settle only when the pages agree on their ground and on time: a
 * transparent surface otherwise shows the capture window's default white on
 * one side and the direct harness's black stage on the other, and the first
 * video fixture is photographed while one page is still fetching it and the
 * other has already advanced into the clip. Fonts are awaited too, because
 * the renderer re-fits Scripture once the real face lands.
 */
async function prepareCapture(win) {
  await win.webContents.executeJavaScript(`(async () => {
    await document.fonts.ready.catch(() => {});
    const videos = Array.from(document.querySelectorAll('video'));
    for (const video of videos) {
      try {
        if (video.readyState < 2) {
          await new Promise((resolve) => {
            let settled = false;
            const done = () => { if (!settled) { settled = true; resolve(); } };
            video.addEventListener('loadeddata', done, { once: true });
            video.addEventListener('error', done, { once: true });
            setTimeout(done, 2500);
          });
        }
        video.pause();
        if (Number.isFinite(video.duration) && video.duration > 0) {
          if (Math.abs(video.currentTime) > 0.01) {
            await new Promise((resolve) => {
              let settled = false;
              const done = () => { if (!settled) { settled = true; resolve(); } };
              video.addEventListener('seeked', done, { once: true });
              setTimeout(done, 700);
              video.currentTime = 0;
            });
          } else {
            video.currentTime = 0;
          }
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      } catch {
        /* A video that will not load leaves its own blank frame; the pixel
           comparison below is what should report it, not this wait. */
      }
    }
  })()`);
}

async function capture(url, name) {
  const win = new BrowserWindow({
    width,
    height,
    show: false,
    /* Both pages get the same ground. Production's audience window is
       transparent for keying, which a pixel comparison cannot read; black is
       what the direct harness already paints and what the room shows behind
       a transparent surface. */
    backgroundColor: '#000000',
    webPreferences: { backgroundThrottling: false },
  });
  await win.loadURL(url);
  /* The page is drawn (box, fonts, two frames), then put in the state both
     captures share, then drawn once more. Neither left-over sleep was a
     measurement; the pixel comparison below is. */
  const before = await waitForPaint(win, { selector: '#root' });
  if (!before.ok) throw new Error(`${name}: ${missedPaint(before, 'the page before the capture')}`);
  await prepareCapture(win);
  const after = await waitForPaint(win, { selector: '#root' });
  if (!after.ok) throw new Error(`${name}: ${missedPaint(after, 'the page after preparing the capture')}`);
  /* capturePage reads the frame the compositor last presented, which can still
     be the one before under load: that is how Song Credit came out blank on
     one side in a chain run (mean 5.69, max 243) although every capture of it
     here is identical. Two identical shots mean the surface has presented; the
     comparison and its thresholds are unchanged. */
  const image = await captureStable(win);
  const pngPath = path.join(outDir, `${name}.png`);
  fs.writeFileSync(pngPath, image.toPNG());
  win.destroy();
  return nativeImage.createFromBuffer(image.toPNG()).resize({ width: 160, height: 90 }).toBitmap();
}

async function captureStable(win, limitMs = 15000) {
  const deadline = Date.now() + limitMs;
  let previous = await win.webContents.capturePage();
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const next = await win.webContents.capturePage();
    const a = previous.toBitmap();
    const b = next.toBitmap();
    if (a.length === b.length && a.equals(b)) return next;
    previous = next;
  }
  return previous;
}

function compareBitmaps(a, b) {
  const length = Math.min(a.length, b.length);
  let total = 0;
  let max = 0;
  for (let i = 0; i < length; i += 4) {
    const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    const avg = d / 3;
    total += avg;
    if (avg > max) max = avg;
  }
  return { mean: total / Math.max(1, length / 4), max };
}

async function main() {
  await app.whenReady();
  fs.mkdirSync(outDir, { recursive: true });

  const reports = [];
  for (const fixture of fixtures) {
    const slug = fixture.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const encoded = encodeURIComponent(fixture);
    const direct = await capture(`${baseUrl}/program-surface-single.html?fixture=${encoded}`, `${slug}-direct`);
    const audience = await capture(`${baseUrl}/audience-display-fixture.html?fixture=${encoded}`, `${slug}-audience`);
    const diff = { fixture, ...compareBitmaps(direct, audience) };
    reports.push(diff);
  }

  const reportPath = path.join(outDir, 'report.json');
  fs.writeFileSync(reportPath, JSON.stringify(reports, null, 2));

  const failed = reports.filter((diff) => diff.mean > 2 || diff.max > 140);
  if (failed.length) {
    throw new Error(`Display parity drift too high: ${failed.map((diff) => `${diff.fixture} mean=${diff.mean.toFixed(2)} max=${diff.max.toFixed(2)}`).join('; ')} report=${reportPath}`);
  }

  console.log(`Display parity verified: ${reports.map((diff) => `${diff.fixture} mean ${diff.mean.toFixed(2)} max ${diff.max.toFixed(2)}`).join(' | ')}, report ${reportPath}`);
  app.quit();
}

main().catch((error) => {
  console.error(error);
  /* app.exit, not app.quit: quit tears the process down before a deferred
     process.exit(1) can run, which is how a parity failure once reported 0. */
  app.exit(1);
});
