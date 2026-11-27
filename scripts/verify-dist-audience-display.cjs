const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');

const htmlPath = path.join(process.cwd(), 'dist', 'audience-display-fixture.html');
const outDir = path.join(process.cwd(), 'artifacts', 'dist-audience-display');

/* A glyph, not an average. This fixture is fullscreen white verse on a dark
   gradient, so counting bright pixels says the built bundle drew the verse:
   an empty page reads 0%, and a page whose stylesheet never loaded reads ~100%
   white. A frame-wide luma floor could only say "not black". */
const GLYPH_LUMA = 200;
const MIN_SURFACE_INK = 0.005;
const MAX_SURFACE_INK = 0.85;

function lumaAt(buffer, index) {
  return (buffer[index] * 0.2126) + (buffer[index + 1] * 0.7152) + (buffer[index + 2] * 0.0722);
}

function inkShare(buffer) {
  let ink = 0;
  let pixels = 0;
  for (let i = 0; i < buffer.length; i += 4) {
    if (lumaAt(buffer, i) >= GLYPH_LUMA) ink += 1;
    pixels += 1;
  }
  return ink / Math.max(1, pixels);
}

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
  await new Promise((resolve) => setTimeout(resolve, 900));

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
