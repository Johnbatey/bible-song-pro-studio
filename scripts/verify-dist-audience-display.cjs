const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');

const { inkShare } = require('./lib/ink.cjs');
const { waitForPaint, missedPaint } = require('./lib/paint.cjs');

const htmlPath = path.join(process.cwd(), 'dist', 'audience-display-fixture.html');
const outDir = path.join(process.cwd(), 'artifacts', 'dist-audience-display');

/* A glyph, not an average. This fixture is fullscreen white verse on a dark
   gradient, so counting bright pixels says the built bundle drew the verse:
   an empty page reads 0%, and a page whose stylesheet never loaded reads ~100%
   white. A frame-wide luma floor could only say "not black". */
const MIN_SURFACE_INK = 0.005;
const MAX_SURFACE_INK = 0.85;

async function main() {
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`Missing built display fixture: ${htmlPath}. Run npm run build:renderer first.`);
  }

  await app.whenReady();
  fs.mkdirSync(outDir, { recursive: true });

  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
    },
  });

  await win.loadURL(`${pathToFileURL(htmlPath).toString()}?fixture=${encodeURIComponent('Bible Fullscreen')}`);
  /* Drawn, not 900 ms old: the built bundle's surface has a box, the fonts are
     in, and two frames have been painted. The pixels below are the assertion. */
  const paint = await waitForPaint(win, { selector: '.program-surface' });
  if (!paint.ok) throw new Error(missedPaint(paint, 'the built bundle\'s program surface'));

  const text = await win.webContents.executeJavaScript('document.body.innerText');
  if (!text.includes('For God so loved the world')) {
    throw new Error('Built audience display fixture did not render the expected bundled state');
  }

  /* The surface's own box, in the CSS pixels capturePage takes as its rect. */
  const box = await win.webContents.executeJavaScript(`(() => {
    const surface = document.querySelector('.program-surface');
    if (!surface) return null;
    const r = surface.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  })()`);
  if (!box || box.width < 1 || box.height < 1) {
    throw new Error('The built bundle mounted no program surface to measure');
  }

  const pngPath = path.join(outDir, 'fixture.png');
  fs.writeFileSync(pngPath, (await win.webContents.capturePage()).toPNG());

  const ink = inkShare((await win.webContents.capturePage({
    x: Math.round(box.left),
    y: Math.round(box.top),
    width: Math.round(box.width),
    height: Math.round(box.height),
  })).toBitmap());

  if (ink < MIN_SURFACE_INK) {
    throw new Error(`The built surface is ${(ink * 100).toFixed(2)}% bright text — the bundle mounted but painted no verse`);
  }
  if (ink > MAX_SURFACE_INK) {
    throw new Error(`${(ink * 100).toFixed(0)}% of the built surface is bright — it is drawing a bare white page, not themed verse`);
  }

  console.log(`Built audience display verified: ${(ink * 100).toFixed(1)}% bright text across the surface, screenshot ${pngPath}`);
  win.destroy();
  app.quit();
}

main().catch((error) => {
  console.error(error);
  /* app.exit, not quit + a deferred process.exit: quit can tear the process
     down first, which is how a failed check once reported success. */
  app.exit(1);
});
