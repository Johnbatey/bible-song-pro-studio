const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const { inkShare, lumaAt } = require('./lib/ink.cjs');
const { waitForPaint, missedPaint } = require('./lib/paint.cjs');

/* Pinned by name, not by position. The fixture page falls back to
   programSurfaceFixtures[2] when no ?fixture is given, so this check quietly
   changed which state it rendered whenever the array was reordered — and its
   text assertion went on describing the old one. */
const FIXTURE = 'Lower Third';
const targetUrl = process.argv[2]
  || `http://127.0.0.1:5173/audience-display-fixture.html?fixture=${encodeURIComponent(FIXTURE)}`;
const outDir = path.join(process.cwd(), 'artifacts', 'audience-display');

/* A glyph, not a plate. The band is white verse text on a dark panel: the panel
   and the keyed-out ground both sit far below the glyph threshold, so counting
   pixels at it measures the verse being drawn rather than "something in the
   window is lit" — which is all a frame-wide average could ever say. */
/* Text on a plate: a sliver of glyph pixels is a painted verse, a mostly lit
   band is a white rectangle with nothing legible on it. */
const MIN_BAND_INK = 0.005;
const MAX_BAND_INK = 0.85;
/* The ground is the window's transparent surface composited onto black, so any
   real brightness there is paint that would project as a filled frame. */
const MAX_GROUND_LUMA = 4;

function meanLuma(buffer) {
  let total = 0;
  let pixels = 0;
  for (let i = 0; i < buffer.length; i += 4) {
    total += lumaAt(buffer, i);
    pixels += 1;
  }
  return total / Math.max(1, pixels);
}

async function main() {
  await app.whenReady();
  fs.mkdirSync(outDir, { recursive: true });

  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    show: false,
    /* The audience page paints no ground of its own: src/display/style.css keeps
       html/body/#root transparent because the real window is keyed over the
       room. Without a background here the capture composites that transparency
       onto white and measures the harness window instead of the page. */
    backgroundColor: '#000000',
    webPreferences: {
      backgroundThrottling: false,
    },
  });

  await win.loadURL(targetUrl);
  /* Drawn, not 900 ms old: the surface has a box, the fonts are in and two
     frames have been painted. The box and the pixels below are the assertions. */
  const paint = await waitForPaint(win, { selector: '.program-surface' });
  if (!paint.ok) throw new Error(missedPaint(paint, 'the audience program surface'));

  const text = await win.webContents.executeJavaScript('document.body.innerText');
  if (!text.includes('All things work together for good')) {
    throw new Error(`Audience display did not render the "${FIXTURE}" fixture IPC update state`);
  }

  const listenerCount = await win.webContents.executeJavaScript('window.__BSP_AUDIENCE_FIXTURE__?.listenerCount?.()');
  if (listenerCount !== 1) {
    throw new Error(`Expected one audience display listener, found ${listenerCount}`);
  }

  /* Where the band sits, in CSS pixels. capturePage takes its rect in the same
     units, so each region is captured directly: no mapping from layout pixels
     onto a device-pixel bitmap, and therefore nothing to get wrong about the
     display scale factor. */
  const layout = await win.webContents.executeJavaScript(`(() => {
    const band = document.querySelector('.program-surface .program-lower-third');
    if (!band) return null;
    const r = band.getBoundingClientRect();
    return {
      band: { left: r.left, top: r.top, width: r.width, height: r.height },
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  })()`);
  if (!layout || layout.band.width < 1 || layout.band.height < 1) {
    throw new Error(`The "${FIXTURE}" band did not render, so there is nothing to measure`);
  }
  const bandRect = {
    x: Math.round(layout.band.left),
    y: Math.round(layout.band.top),
    width: Math.round(layout.band.width),
    height: Math.round(layout.band.height),
  };
  /* Everything above the band, stopping short of its top edge so its own border
     pixels stay out of the measurement. */
  const groundRect = {
    x: 0,
    y: 0,
    width: Math.round(layout.viewport.width),
    height: Math.max(1, bandRect.y - 2),
  };

  const pngPath = path.join(outDir, 'fixture.png');
  fs.writeFileSync(pngPath, (await win.webContents.capturePage()).toPNG());

  const bandInk = inkShare((await win.webContents.capturePage(bandRect)).toBitmap());
  const groundMean = meanLuma((await win.webContents.capturePage(groundRect)).toBitmap());

  if (bandInk < MIN_BAND_INK) {
    throw new Error(
      `Only ${(bandInk * 100).toFixed(2)}% of the band is bright text — the plate painted, the verse did not`,
    );
  }
  if (bandInk > MAX_BAND_INK) {
    throw new Error(`${(bandInk * 100).toFixed(0)}% of the band is bright — that is a filled white plate, not text on one`);
  }
  if (groundMean > MAX_GROUND_LUMA) {
    throw new Error(
      `The keyed ground above the band is not empty (mean luma ${groundMean.toFixed(1)}) — lower third output must key out, not fill the frame`,
    );
  }

  console.log(
    `Audience display IPC host verified: band ${bandRect.height}px tall at ${(bandInk * 100).toFixed(1)}% bright text; ` +
    `ground above it mean luma ${groundMean.toFixed(1)}; screenshot ${pngPath}`,
  );
  win.destroy();
  app.quit();
}

main().catch((error) => {
  console.error(error);
  /* app.exit, not quit + a deferred process.exit: quit can tear the process
     down first, which is how a failed check once reported success. */
  app.exit(1);
});
