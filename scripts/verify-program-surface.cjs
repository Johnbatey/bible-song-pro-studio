const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const targetUrl = process.argv[2] || 'http://127.0.0.1:5173/program-surface-harness.html';
const outDir = path.join(process.cwd(), 'artifacts', 'program-surface');
const autofitUrl = new URL('/autofit-regression.html', targetUrl).toString();

/* Mirrors autoFitCases in src/display/autofit-regression.tsx.
 *
 * Each passage is longer than its configured size can fit at 1920x1080, so a
 * working auto-fit has to come back smaller and still on the frame. The sizes
 * below are the theme's, not the expected result — the check only requires a
 * clear reduction, so a font or wrap change does not turn the suite red. */
const AUTOFIT_CASES = [
  {
    id: 'esther-8-9-fullscreen',
    mode: 'fullscreen',
    textPx: 140,
    referencePx: 42,
    minTextPx: 20,
    texts: 1,
    refs: 1,
    probes: ['three and twentieth day'],
  },
  {
    id: 'esther-8-9-lower-third',
    mode: 'lowerThird',
    textPx: 80,
    referencePx: 24,
    minTextPx: 14,
    texts: 1,
    refs: 1,
    probes: ['three and twentieth day'],
  },
  {
    id: 'esther-8-5-dual-fullscreen',
    mode: 'fullscreen',
    textPx: 140,
    referencePx: 42,
    minTextPx: 20,
    texts: 2,
    refs: 2,
    probes: ['favour in his sight', 'favor in his sight'],
  },
  /* A single unbreakable word: no line has anywhere to break, so the only way
     it stays on the frame is the font shrinking. Nothing else in the fixture
     makes it overflow, which is what isolates the width condition. */
  {
    id: 'long-word-fullscreen',
    mode: 'fullscreen',
    textPx: 140,
    referencePx: 42,
    minTextPx: 20,
    texts: 1,
    refs: 1,
    probes: ['Pneumonoultramicroscopicsilicovolcanoconiosis'],
  },
  {
    id: 'long-word-lower-third',
    mode: 'lowerThird',
    textPx: 80,
    referencePx: 24,
    minTextPx: 14,
    texts: 1,
    refs: 1,
    probes: ['Pneumonoultramicroscopicsilicovolcanoconiosis'],
  },
  {
    id: 'esther-8-5-dual-lower-third',
    mode: 'lowerThird',
    textPx: 80,
    referencePx: 24,
    minTextPx: 14,
    texts: 2,
    refs: 2,
    probes: ['favour in his sight', 'favor in his sight'],
  },
  /* The ordinary overflow, and the one people actually hit: a passage, not a
     word. Every line can break at a word here, so width is never why it is too
     big — at the configured 140px it is about five frames of text, and only the
     height measurement can keep it on screen. */
  {
    id: 'long-passage-fullscreen',
    mode: 'fullscreen',
    textPx: 140,
    referencePx: 42,
    minTextPx: 20,
    texts: 1,
    refs: 1,
    probes: ['favour in his sight', 'three and twentieth day'],
  },
  {
    id: 'long-passage-lower-third',
    mode: 'lowerThird',
    textPx: 80,
    referencePx: 24,
    minTextPx: 14,
    texts: 1,
    refs: 1,
    probes: ['favour in his sight', 'three and twentieth day'],
  },
  /* A song stanza is the same many-lines-no-long-word shape and is fitted by the
     same code, so it is asserted rather than assumed. No fontSize is configured,
     which is what a song slide gets: the theme's 76px default. */
  {
    id: 'long-lyrics-fullscreen',
    mode: 'fullscreen',
    textPx: 76,
    referencePx: 0,
    minTextPx: 20,
    texts: 1,
    /* A song slide shows its credit line instead of a reference row. */
    refs: 0,
    probes: ['grace that taught my heart to fear', 'grace will lead me home'],
  },
  /* The operator's "Shrink to Fit" switch turned off. It used to switch the fit
     off with it, so a saved theme could project a whole verse past both edges of
     the frame; the height is now contained whatever that switch says, and this
     case fails if it ever stops being. */
  {
    id: 'esther-8-9-shrink-off-fullscreen',
    mode: 'fullscreen',
    textPx: 140,
    referencePx: 42,
    minTextPx: 20,
    texts: 1,
    refs: 1,
    probes: ['three and twentieth day'],
  },
  /* Mounted in a frame with no box at all, then revealed — the state a dock
     panel whose tab is inactive, or the stage's program pane while it is hidden
     in confidence mode, starts in. If the fit is not re-measured when the box
     appears, the verse keeps the size it was never measured for and clips. */
  {
    id: 'revealed-passage-fullscreen',
    mode: 'fullscreen',
    textPx: 140,
    referencePx: 42,
    minTextPx: 20,
    texts: 1,
    refs: 1,
    probes: ['three and twentieth day'],
  },
];

function lumaAt(buffer, index) {
  return (buffer[index] * 0.2126) + (buffer[index + 1] * 0.7152) + (buffer[index + 2] * 0.0722);
}

/* A glyph, not a plate. Every fixture paints white verse text — including the
   transparent one, whose transparency is in the background. So each frame can be
   asked whether it drew its verse, which is what the harness exists to show and
   what a frame-wide average could not distinguish from a lit page. */
const GLYPH_LUMA = 200;
const MIN_FRAME_INK = 0.005;

function inkShare(buffer) {
  let ink = 0;
  let pixels = 0;
  for (let i = 0; i < buffer.length; i += 4) {
    if (lumaAt(buffer, i) >= GLYPH_LUMA) ink += 1;
    pixels += 1;
  }
  return ink / Math.max(1, pixels);
}

/**
 * Read back what auto-fit actually did: the font size applied to each verse and
 * reference node, and how much room those nodes now need against the room the
 * surface has. The fit is measured, so the numbers have to be measured too —
 * asserting the fixture's configured size would only prove React read its props.
 */
async function measureAutoFit(win) {
  return win.webContents.executeJavaScript(`(async () => {
    await document.fonts.ready.catch(() => {});
    /* A case that mounts with no box at all is revealed here, once the page has
       settled, so the fit it ends up with has to survive the change from 0x0 to
       the frame's real size. */
    for (const section of document.querySelectorAll('.autofit-case[hidden]')) section.hidden = false;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await new Promise((resolve) => setTimeout(resolve, 400));
    const px = (node) => parseFloat(getComputedStyle(node).fontSize) || 0;
    return Array.from(document.querySelectorAll('.autofit-case')).map((section) => {
      const surface = section.querySelector('.program-surface');
      const mode = surface.classList.contains('program-surface-lt') ? 'lowerThird' : 'fullscreen';
      const container = surface.querySelector(
        mode === 'lowerThird' ? '.program-lower-third' : '.program-fullscreen-content',
      );
      const inner = surface.querySelector(
        mode === 'lowerThird' ? '.program-lt-content' : '.program-fullscreen-content > div',
      );
      const computed = getComputedStyle(container);
      const hPad = (parseFloat(computed.paddingLeft) || 0) + (parseFloat(computed.paddingRight) || 0);
      const vPad = (parseFloat(computed.paddingTop) || 0) + (parseFloat(computed.paddingBottom) || 0);
      const textNodes = Array.from(surface.querySelectorAll(
        mode === 'lowerThird' ? '.program-lt-text' : '.program-main-text',
      ));
      const refNodes = Array.from(surface.querySelectorAll(
        mode === 'lowerThird' ? '.program-lt-ref' : '.program-ref-row > span',
      ));
      return {
        id: section.dataset.case,
        mode,
        surfaceHeight: surface.getBoundingClientRect().height,
        bandHeight: mode === 'lowerThird' ? container.getBoundingClientRect().height : null,
        availableWidth: container.clientWidth - hPad,
        availableHeight: container.clientHeight - vPad,
        contentHeight: inner.scrollHeight,
        contentWidth: inner.scrollWidth,
        texts: textNodes.map(px),
        textContent: textNodes.map((node) => node.textContent || '').join(' '),
        refs: refNodes.map(px),
        referenceContent: refNodes.map((node) => node.textContent || '').join(' '),
      };
    });
  })()`);
}

function assertAutoFit(measurements) {
  const summary = [];
  /* A lower third is as tall as its content, and that height is fractional:
     scrollHeight rounds the box up by a few pixels while every text box still
     ends exactly on the band's edge. Real overflow is hundreds of pixels, so a
     small allowance for that rounding keeps the check about clipping. */
  const CONTENT_TOLERANCE = 4;
  /* ProgramSurface caps a lower third at 60% of the frame. */
  const LOWER_THIRD_MAX_BAND = 0.6005;

  for (const expected of AUTOFIT_CASES) {
    const measured = measurements.find((item) => item.id === expected.id);
    if (!measured) throw new Error(`Auto-fit case "${expected.id}" did not render`);

    if (measured.mode !== expected.mode) {
      throw new Error(`${expected.id}: expected ${expected.mode} mode, rendered ${measured.mode}`);
    }
    if (measured.texts.length !== expected.texts) {
      throw new Error(`${expected.id}: expected ${expected.texts} verse blocks, found ${measured.texts.length}`);
    }
    if (measured.refs.length !== expected.refs) {
      throw new Error(`${expected.id}: expected ${expected.refs} references, found ${measured.refs.length}`);
    }
    for (const probe of expected.probes) {
      if (!measured.textContent.includes(probe)) {
        throw new Error(`${expected.id}: verse text is missing "${probe}"`);
      }
    }
    if (expected.refs > 0 && !measured.referenceContent.trim()) {
      throw new Error(`${expected.id}: the verse reference did not render`);
    }

    for (const size of measured.texts) {
      if (size >= expected.textPx * 0.9) {
        throw new Error(`${expected.id}: verse stayed at ${size.toFixed(2)}px against a configured ${expected.textPx}px — auto-fit did not shrink it`);
      }
      if (size < expected.minTextPx) {
        throw new Error(`${expected.id}: auto-fit collapsed the verse to ${size.toFixed(2)}px`);
      }
    }
    for (const size of measured.refs) {
      if (size < 6) {
        throw new Error(`${expected.id}: reference shrank to ${size.toFixed(2)}px`);
      }
      if (size > expected.referencePx + 0.01) {
        throw new Error(`${expected.id}: reference grew to ${size.toFixed(2)}px above its configured ${expected.referencePx}px`);
      }
    }

    if (measured.contentHeight > measured.availableHeight + CONTENT_TOLERANCE) {
      throw new Error(`${expected.id}: fitted text is ${measured.contentHeight}px tall in ${measured.availableHeight}px of room — content is clipped`);
    }
    if (measured.contentWidth > measured.availableWidth + CONTENT_TOLERANCE) {
      throw new Error(`${expected.id}: fitted text is ${measured.contentWidth}px wide in ${measured.availableWidth}px of room — content is clipped`);
    }
    if (expected.mode === 'lowerThird' && measured.bandHeight / measured.surfaceHeight > LOWER_THIRD_MAX_BAND) {
      throw new Error(`${expected.id}: lower third grew to ${(100 * measured.bandHeight / measured.surfaceHeight).toFixed(1)}% of the frame`);
    }

    summary.push(`${expected.id} ${Math.max(...measured.texts).toFixed(2)}px`);
  }

  return summary;
}

async function main() {
  await app.whenReady();
  fs.mkdirSync(outDir, { recursive: true });

  const win = new BrowserWindow({
    width: 1440,
    height: 1000,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
    },
  });

  await win.loadURL(targetUrl);
  await new Promise((resolve) => setTimeout(resolve, 800));

  const pngPath = path.join(outDir, 'harness.png');
  fs.writeFileSync(pngPath, (await win.webContents.capturePage()).toPNG());

  /* The harness maps programSurfaceFixtures one-to-one, so this count is that
     module's length. It used to be "at least 9", set when there were nine,
     and then went on passing while five more were added — a floor that rises
     to meet whatever the file happens to hold is not a guard. An exact count
     makes a new fixture fail here until it is named here and in
     verify:display-parity. */
  const EXPECTED_FIXTURES = 14;
  const surfaces = await win.webContents.executeJavaScript(`(() => ({
    cases: document.querySelectorAll('.surface-case').length,
    mounted: document.querySelectorAll('.surface-case .program-surface').length,
  }))()`);
  if (surfaces.cases !== EXPECTED_FIXTURES) {
    throw new Error(
      `Expected ${EXPECTED_FIXTURES} ProgramSurface fixtures, found ${surfaces.cases}. ` +
      'If programSurfaceFixtures.ts grew, update EXPECTED_FIXTURES here and the fixture list in scripts/verify-display-parity.cjs.',
    );
  }
  if (surfaces.mounted !== surfaces.cases) {
    throw new Error(`${surfaces.cases - surfaces.mounted} harness case(s) rendered no ProgramSurface`);
  }

  /* Each frame is captured on its own, scrolled into view first, using the same
     CSS-pixel rects the page reports. Fourteen small captures cost a couple of
     seconds; in exchange every fixture has to prove it painted its verse, which
     is the claim the harness is named for. */
  const names = await win.webContents.executeJavaScript(
    `Array.from(document.querySelectorAll('.surface-case-title')).map((node) => node.textContent || 'unnamed')`,
  );
  const inks = [];
  for (let index = 0; index < names.length; index += 1) {
    await win.webContents.executeJavaScript(
      `document.querySelectorAll('.surface-case')[${index}].scrollIntoView({ block: 'center', behavior: 'instant' })`,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const rect = await win.webContents.executeJavaScript(`(() => {
      const r = document.querySelectorAll('.surface-frame')[${index}].getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
    const ink = inkShare((await win.webContents.capturePage({
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    })).toBitmap());
    if (ink < MIN_FRAME_INK) {
      throw new Error(
        `"${names[index]}" painted ${(ink * 100).toFixed(2)}% bright text in its frame — the fixture did not render its verse`,
      );
    }
    inks.push(ink * 100);
  }

  /* The same window, rather than a second one: destroying the only window is
     what starts app teardown on macOS, and a window opened afterwards cannot
     attach a renderer (mach rendezvous fails). That made the second load throw
     and the exit code came back 0 — a broken check reporting success. */
  await win.loadURL(autofitUrl);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const measurements = await measureAutoFit(win);
  win.destroy();

  const summary = assertAutoFit(measurements);

  /* The range spans a dark text-only fixture to the projected slide, whose own
     near-white design fills its frame, so the floor is the claim and the spread
     is what a human sees in the screenshot. */
  console.log(
    `ProgramSurface harness verified: ${surfaces.cases} fixtures, every frame painted ` +
    `(bright pixel share ${Math.min(...inks).toFixed(2)}–${Math.max(...inks).toFixed(2)}%), screenshot ${pngPath}`,
  );
  console.log(`Auto-fit verified on long verses: ${summary.join(', ')} — references rendered, nothing clipped`);
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  /* app.exit, not quit + a deferred process.exit: quit tears the process down
     first, which is how a failed check once reported success. */
  app.exit(1);
});
