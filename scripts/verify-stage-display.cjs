/* Runtime check for the stage display window.
 *
 * Loads the built stage entry the way the app loads it — file://, the real
 * preload, webSecurity on — then drives it over the same IPC the main process
 * uses and asserts what came out.
 *
 * The things this exists to catch, all of which the old vanilla page could
 * fail silently:
 *   - the program pane is a real component, not an <iframe> onto some origin
 *   - operator state arrives over IPC and reaches the screen
 *   - a window opened mid-service catches up from the retained snapshot
 *   - the projector's own display feed paints in the program pane
 *   - nothing the page loads is blocked by its own CSP
 *
 * Usage: electron scripts/verify-stage-display.cjs   (after `vite build`)
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const { inkShare } = require('./lib/ink.cjs');

const distEntry = path.resolve(__dirname, '../dist/stage-display.html');
const outDir = path.resolve(__dirname, '../artifacts/stage-display');

/** What a window opening mid-service would be handed to catch up. */
const SNAPSHOT = {
  current: { title: 'Psalm 23:1', body: 'The LORD is my shepherd; I shall not want.' },
  next: { title: 'Psalm 23:2', body: 'He maketh me to lie down in green pastures.' },
  songTitle: 'Amazing Grace',
  songSubtitle: 'Verse 2',
  timer: { running: false, startedAtMs: null, accumulatedSeconds: 125 },
};

/* What the projector is showing, for the program pane. This is the
   "Bible Fullscreen" case from
   src/renderer/components/display/programSurfaceFixtures.ts, restated: the
   page under test is the built bundle, which does not carry the fixture
   module, and this check runs without a dev server. Keep the verse text in
   step with that fixture if it ever changes. */
const PROGRAM = {
  outputMode: 'fullscreen',
  bgFill: 'linear-gradient(135deg, #171b26, #35281b)',
  scene: {
    id: 'verify-program-feed',
    name: 'John 3:16',
    type: 'bible',
    content: {
      text: 'For God so loved the world, that he gave his only begotten Son.',
      reference: 'John 3:16',
      version: 'KJV',
    },
  },
};

/* A glyph, not a frame average. The region is the stage surface itself — a
   16:9 box letterboxed inside the window — so bright pixels in it are verse
   drawn on the stage's own ground: 0.32% at the point step 5 captures (step 3
   has just replaced the snapshot's Psalm 23:1 with the shorter John 3:16),
   with the idle ring, "Stage Ready" and the watermark all below the threshold;
   0.000% with no content at all. A stage whose stylesheet never loaded paints
   a white page and reads ~95%, which is what the ceiling is for.

   Pixels cannot say the verse is *this* verse — the document assertions above
   do — only that the region composited a painted stage: visible, not covered,
   not a white page. */
/* 3x below what the stage measures with the live verse on it, and above the
   zero a blank one paints; a substituted font would have to lose two thirds of
   its coverage to trip it. */
const MIN_STAGE_INK = 0.001;
const MAX_STAGE_INK = 0.85;

/* A reading once the condition holds, or the last reading when the limit
   passes: the condition is the state the check is about, the limit a hang
   guard. */
async function untilReading(read, holds, timeoutMs) {
  const startedAt = Date.now();
  let value = null;
  while (Date.now() - startedAt < timeoutMs) {
    value = await read().catch(() => null);
    if (value && holds(value)) return { ok: true, waitedMs: Date.now() - startedAt, value };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { ok: false, waitedMs: Date.now() - startedAt, value };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  assert(fs.existsSync(distEntry), `Missing ${distEntry} — run \`npm run build:renderer\` first`);
  await app.whenReady();
  fs.mkdirSync(outDir, { recursive: true });

  // Stand in for the handlers the real main process registers.
  ipcMain.handle('stage:getState', () => SNAPSHOT);
  ipcMain.handle('display:getState', () => ({}));
  ipcMain.handle('media:baseUrl', () => 'http://localhost:8942');

  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    show: false,
    webPreferences: {
      preload: path.resolve(__dirname, '../src/electron/preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  /* Record CSP violations from the moment the document exists. font-src was
     too narrow for the @font-face set the page installs from the asset server,
     so themed fonts fell back to system ones with nothing reported anywhere.

     Armed twice on purpose: did-start-loading can land before there is a
     document to listen on, and catching violations raised while parsing means
     the listener has to be in place early. dom-ready retries it. The flag makes
     the retry keep the first listener instead of replacing it and the array it
     has already collected into. Step 4 then asserts the recorder was armed —
     otherwise a listener that never installed would read as "no violations". */
  const armCspRecorder = () => win.webContents.executeJavaScript(`
    (() => {
      window.__cspViolations = window.__cspViolations || [];
      if (window.__cspArmed) return true;
      window.__cspArmed = true;
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__cspViolations.push(e.violatedDirective + ' <- ' + e.blockedURI);
      });
      return true;
    })()
  `).catch(() => false);
  win.webContents.on('did-start-loading', armCspRecorder);
  win.webContents.on('dom-ready', armCspRecorder);

  await win.loadURL(`file://${distEntry}`);
  await new Promise((resolve) => setTimeout(resolve, 800));

  // 1. The snapshot reached the screen.
  const text = await win.webContents.executeJavaScript('document.body.innerText');
  assert(text.includes('The LORD is my shepherd'), 'Stage did not render the retained snapshot');
  assert(text.includes('Psalm 23:2'), 'Stage did not render the next item from the snapshot');
  assert(text.includes('AMAZING GRACE') || text.includes('Amazing Grace'), 'Stage did not render the song cue');
  assert(text.includes('02:05'), `Stage did not render the snapshot timer (02:05); got: ${text.replace(/\s+/g, ' ').slice(0, 200)}`);

  // 2. No iframe, and the real component is mounted.
  const shape = await win.webContents.executeJavaScript(`(() => {
    const inner = document.querySelector('.stage-display .stage-program > *');
    return {
      iframes: document.querySelectorAll('iframe').length,
      programMounted: !!inner && inner.className.includes('program-surface'),
    };
  })()`);
  assert(shape.iframes === 0, `Stage rendered ${shape.iframes} iframe(s); the program pane must be a component`);
  assert(shape.programMounted, 'ProgramSurface is not mounted in the stage program pane');

  // 3. A live operator message updates it.
  win.webContents.send('stage:message', { kind: 'content', current: { title: 'John 3:16', body: 'For God so loved the world.' } });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const after = await win.webContents.executeJavaScript('document.body.innerText');
  assert(after.includes('For God so loved the world'), 'Live stage:message did not reach the screen');

  // 4. Nothing the page asked for was refused by its own policy.
  const csp = await win.webContents.executeJavaScript(
    '({ armed: window.__cspArmed === true, violations: window.__cspViolations || [] })',
  );
  assert(csp.armed, 'The CSP recorder never installed, so "no violations" would mean nothing was watched');
  assert(csp.violations.length === 0, `CSP blocked ${csp.violations.length}: ${csp.violations.join(', ')}`);

  /* 5. It is drawn — not a black rectangle, and not a white one either.
     Measured on the stage's own box rather than the window: the stage is a
     16:9 surface letterboxed inside it, so a window-wide share pads itself
     with black bars and describes the window instead. The rect is in CSS
     pixels, which is the unit capturePage takes. One capture serves both the
     number and the saved screenshot, so the artifact shows what was measured. */
  const box = await win.webContents.executeJavaScript(`(() => {
    const stage = document.querySelector('.stage-display');
    if (!stage) return null;
    const r = stage.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  })()`);
  assert(box && box.width >= 1 && box.height >= 1, 'The stage window painted no stage to measure');
  const shot = await win.webContents.capturePage({
    x: Math.round(box.left),
    y: Math.round(box.top),
    width: Math.round(box.width),
    height: Math.round(box.height),
  });
  const pngPath = path.join(outDir, 'stage.png');
  fs.writeFileSync(pngPath, shot.toPNG());
  const ink = inkShare(shot.toBitmap());
  assert(
    ink >= MIN_STAGE_INK,
    `Only ${(ink * 100).toFixed(2)}% of the stage is bright text — it mounted but drew no verse`,
  );
  assert(
    ink <= MAX_STAGE_INK,
    `${(ink * 100).toFixed(0)}% of the stage is bright — that is a filled rectangle, not a stage`,
  );

  /* 6. The other feed. Step 2 only proved a ProgramSurface was in the tree;
     what it was handed was the `{}` display:getState stub above, because
     nothing ever sent a display:update. That left the stage's whole program
     feed — the reason it shares a component with the projector — unexercised.
     Program mode is what makes the pane visible; the assertion is scoped to
     it, since the same verse appears in the confidence zones from step 3. */
  /* Both messages are a render each, so wait for the pane they produce rather
     than for 250 ms and 350 ms: program mode has to reveal the pane, and the
     display update has to land in it. The limits catch a hang; a miss reports
     the last reading, which is what the assertions below judge. */
  const readPane = () => win.webContents.executeJavaScript(`(() => {
    const section = document.querySelector('.stage-display .stage-program');
    return {
      present: !!section,
      visible: !!section && getComputedStyle(section).display !== 'none'
        && section.getBoundingClientRect().height > 0,
      hasSurface: !!(section && section.querySelector('.program-surface')),
      text: section ? section.innerText : '',
    };
  })()`);

  win.webContents.send('stage:message', { mode: 'program' });
  const revealed = await untilReading(readPane, (pane) => pane && pane.present && pane.visible, 8000);
  win.webContents.send('display:message', { type: 'display:update', state: PROGRAM });
  const filled = await untilReading(
    readPane,
    (pane) => pane && pane.text.includes('For God so loved the world') && pane.text.includes('John 3:16'),
    8000,
  );
  const pane = filled.value || revealed.value;
  if (!revealed.ok) {
    assert(false, `Program mode did not reveal the program pane within 8000 ms; last saw ${JSON.stringify(revealed.value)}`);
  }
  assert(pane.present && pane.hasSurface, 'The program pane lost its ProgramSurface');
  assert(pane.visible, 'Program mode did not reveal the program pane, so its paint cannot be checked');
  assert(pane.text.includes('For God so loved the world'), 'A display:update did not reach the stage program pane');
  assert(pane.text.includes('John 3:16'), 'The program pane dropped the verse reference from the display feed');

  console.log(
    'Stage display verified: no iframes, ProgramSurface mounted, IPC snapshot + live update rendered, display feed '
    + `painted in the program pane, no CSP violations, ${(ink * 100).toFixed(2)}% of the stage is verse paint, `
    + `screenshot ${pngPath}`,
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
