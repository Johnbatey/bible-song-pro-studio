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
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');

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

/* What a stage frame has to show to count as drawn.

   The old check was `average luma > 1`, and the real screen measures 1.09 —
   the stage is a black room with thin white text in it, so an average over
   every pixel carries almost no signal, and a frame that had lost its content
   but kept a faint wash could still clear it. These read the picture the way a
   viewer does: pixels bright enough to be glyphs, a little of the frame
   covered by them, and not so much coverage that it is a filled rectangle.

   Two limits to keep in mind before reusing these numbers elsewhere: the
   thresholds were measured on this fixture, a dark stage with white text, and
   toBitmap's channel order is not part of Electron's contract, so byte 0 is
   read as red. On white-on-black text every channel order gives the same luma;
   a strongly coloured frame would need the real order and fresh measurements. */
const FRAME_RES = 128;
const MIN_PEAK = 96; // a glyph reaching real brightness; a blank stage peaks at 0
const MIN_INK = 0.004; // 0.4% of the frame lit; the live stage measures about 1.1%
const MAX_INK = 0.5; // past half the frame lit, it is a fill, not text

function frameStats(buffer) {
  const pixels = Math.max(1, buffer.length / 4);
  let total = 0;
  let peak = 0;
  let ink = 0;
  for (let i = 0; i < buffer.length; i += 4) {
    const luma = (buffer[i] * 0.2126) + (buffer[i + 1] * 0.7152) + (buffer[i + 2] * 0.0722);
    total += luma;
    if (luma > peak) peak = luma;
    if (luma >= 32) ink += 1;
  }
  return { mean: total / pixels, peak, ink: ink / pixels };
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

  // 5. It is drawn — not a black rectangle, and not a white one either.
  const image = await win.webContents.capturePage();
  const pngPath = path.join(outDir, 'stage.png');
  const png = image.toPNG();
  fs.writeFileSync(pngPath, png);
  const frame = frameStats(
    nativeImage.createFromBuffer(png).resize({ width: FRAME_RES, height: FRAME_RES }).toBitmap(),
  );
  assert(
    Number.isFinite(frame.peak) && frame.peak >= MIN_PEAK,
    `Stage has no bright pixel (peak ${frame.peak.toFixed(0)}, needs ${MIN_PEAK}) — the program pane is blank`,
  );
  assert(
    frame.ink >= MIN_INK,
    `Only ${(frame.ink * 100).toFixed(2)}% of the stage is lit (needs ${(MIN_INK * 100).toFixed(1)}%) — text is missing`,
  );
  assert(
    frame.ink <= MAX_INK,
    `${(frame.ink * 100).toFixed(0)}% of the stage is lit — that is a filled rectangle, not a program`,
  );

  /* 6. The other feed. Step 2 only proved a ProgramSurface was in the tree;
     what it was handed was the `{}` display:getState stub above, because
     nothing ever sent a display:update. That left the stage's whole program
     feed — the reason it shares a component with the projector — unexercised.
     Program mode is what makes the pane visible; the assertion is scoped to
     it, since the same verse appears in the confidence zones from step 3. */
  win.webContents.send('stage:message', { mode: 'program' });
  await new Promise((resolve) => setTimeout(resolve, 250));
  win.webContents.send('display:message', { type: 'display:update', state: PROGRAM });
  await new Promise((resolve) => setTimeout(resolve, 350));
  const pane = await win.webContents.executeJavaScript(`(() => {
    const section = document.querySelector('.stage-display .stage-program');
    return {
      present: !!section,
      visible: !!section && getComputedStyle(section).display !== 'none'
        && section.getBoundingClientRect().height > 0,
      hasSurface: !!(section && section.querySelector('.program-surface')),
      text: section ? section.innerText : '',
    };
  })()`);
  assert(pane.present && pane.hasSurface, 'The program pane lost its ProgramSurface');
  assert(pane.visible, 'Program mode did not reveal the program pane, so its paint cannot be checked');
  assert(pane.text.includes('For God so loved the world'), 'A display:update did not reach the stage program pane');
  assert(pane.text.includes('John 3:16'), 'The program pane dropped the verse reference from the display feed');

  console.log(`Stage display verified: no iframes, ProgramSurface mounted, IPC snapshot + live update rendered, display feed painted in the program pane, no CSP violations, ${(frame.ink * 100).toFixed(1)}% of the frame lit, peak ${frame.peak.toFixed(0)}, mean luma ${frame.mean.toFixed(2)}, screenshot ${pngPath}`);
  win.destroy();
  app.quit();
}

main().catch((error) => {
  console.error(error);
  /* app.exit, not quit + a deferred process.exit: quit can tear the process
     down first, which is how a failed check once reported success. */
  app.exit(1);
});
