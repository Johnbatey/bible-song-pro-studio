const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const { inkShare } = require('./lib/ink.cjs');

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
  /* A theme saved before the Bible "Shrink to Fit" row was removed still
     carries autoShrink: false. Nothing reads that flag now, so the theme has to
     fit both ways like any other; this case fails if the width fit is ever
     gated on it again. */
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
  /* The warning's floor and both of its causes. A short verse renders at
     exactly the size the theme asks for, so these cases put the judgement on
     that number alone: at the floor the pill must stay away, a step below it
     must blame the theme, and a long passage under a large theme must blame
     the fit. shrink is false on the small ones — there is nothing to shrink. */
  {
    id: 'readable-at-floor-fullscreen',
    mode: 'fullscreen',
    textPx: 20,
    referencePx: 14,
    minTextPx: 20,
    shrink: false,
    texts: 1,
    refs: 1,
    probes: ['shepherd'],
  },
  {
    id: 'readable-under-floor-fullscreen',
    mode: 'fullscreen',
    textPx: 16,
    referencePx: 12,
    minTextPx: 16,
    shrink: false,
    texts: 1,
    refs: 1,
    probes: ['shepherd'],
  },
  {
    id: 'readable-at-floor-lower-third',
    mode: 'lowerThird',
    textPx: 14,
    referencePx: 12,
    minTextPx: 14,
    shrink: false,
    texts: 1,
    refs: 1,
    probes: ['shepherd'],
  },
  {
    id: 'readable-under-floor-lower-third',
    mode: 'lowerThird',
    textPx: 12,
    referencePx: 10,
    minTextPx: 12,
    shrink: false,
    texts: 1,
    refs: 1,
    probes: ['shepherd'],
  },
  {
    id: 'fit-under-floor-fullscreen',
    mode: 'fullscreen',
    textPx: 140,
    referencePx: 42,
    minTextPx: 10,
    /* The reference is 30% of the verse's size, so a verse the fit took under
       the 20px floor has a reference under the usual 6px floor by arithmetic,
       not by a fit that ate it. This case exists to produce that warning. */
    minReferencePx: 1,
    texts: 1,
    refs: 1,
    probes: ['three and twentieth day'],
  },
];

/* The readability floor, pinned. The harness publishes the app's own
 * READABLE_TEXT_PX and is compared against this table, so moving the constant
 * fails here until the expectation is deliberately restated. */
const READABLE_TEXT_PX = { fullscreen: 20, lowerThird: 14 };

/* A glyph, not a plate. Every fixture paints white verse text — including the
   transparent one, whose transparency is in the background. So each frame can be
   asked whether it drew its verse, which is what the harness exists to show and
   what a frame-wide average could not distinguish from a lit page. */
const MIN_FRAME_INK = 0.005;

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
      const pill = section.querySelector('.pv-hud-pill-warn');
      const pillText = pill ? pill.querySelector('[aria-hidden="true"]') : null;
      const pillSentence = pill ? pill.querySelector('.pv-hud-pill-warn-sr') : null;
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
        /* How the warning reached the DOM, so its floor, its cause and the
           single copy a screen reader gets can all be asserted. */
        pill: pill && {
          cause: pill.getAttribute('data-cause'),
          ownTitle: pill.getAttribute('title'),
          tooltip: pillText ? pillText.getAttribute('title') : null,
          sentence: pillSentence ? (pillSentence.textContent || '') : '',
          visibleText: pillText ? (pillText.textContent || '') : '',
        },
      };
    });
  })()`);
}

function assertAutoFit(measurements, readable) {
  const summary = [];
  /* A lower third is as tall as its content, and that height is fractional:
     scrollHeight rounds the box up by a few pixels while every text box still
     ends exactly on the band's edge. Real overflow is hundreds of pixels, so a
     small allowance for that rounding keeps the check about clipping. */
  const CONTENT_TOLERANCE = 4;
  /* ProgramSurface caps a lower third at 60% of the frame. */
  const LOWER_THIRD_MAX_BAND = 0.6005;

  /* The judgement itself, before any layout: the floor the harness publishes
     has to be the one this table pins, and the boundary has to fall where it
     says. These four numbers cannot be explained away by a font or a wrap
     change, so they fail loudly if the comparison or the floor moves. */
  if (!readable) {
    throw new Error('The auto-fit harness did not publish window.__readability — the warning cases were not pinned');
  }
  if (
    readable.floors.fullscreen !== READABLE_TEXT_PX.fullscreen
    || readable.floors.lowerThird !== READABLE_TEXT_PX.lowerThird
  ) {
    throw new Error(
      `READABLE_TEXT_PX is ${readable.floors.fullscreen}/${readable.floors.lowerThird}px but this check pins ` +
      `${READABLE_TEXT_PX.fullscreen}/${READABLE_TEXT_PX.lowerThird}px — restate the table if the floor really moved`,
    );
  }
  if (readable.atFloor !== null) {
    throw new Error('A verse exactly at the floor was judged too small — the comparison must be >=, not >');
  }
  if (readable.underFloor?.cause !== 'theme') {
    throw new Error(`A theme size just under the floor was blamed on "${readable.underFloor && readable.underFloor.cause}" instead of the theme`);
  }
  if (readable.justUnder?.cause !== 'theme') {
    throw new Error(`A theme size 0.04px under the floor was blamed on "${readable.justUnder && readable.justUnder.cause}" — the reported size needs no tolerance`);
  }
  if (readable.fitShrank?.cause !== 'fit') {
    throw new Error(`A large theme size the passage pulled under the floor was blamed on "${readable.fitShrank && readable.fitShrank.cause}" instead of the fit`);
  }
  if (readable.noFit !== null) {
    throw new Error('A surface with no fitted verse still produced a warning');
  }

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
      /* A case built to sit at its configured size states so; everything else
         is a passage the theme's size cannot fit, so it has to come down. */
      if (expected.shrink !== false && size >= expected.textPx * 0.9) {
        throw new Error(`${expected.id}: verse stayed at ${size.toFixed(2)}px against a configured ${expected.textPx}px — auto-fit did not shrink it`);
      }
      if (size < expected.minTextPx) {
        throw new Error(`${expected.id}: auto-fit collapsed the verse to ${size.toFixed(2)}px`);
      }
    }
    for (const size of measured.refs) {
      if (size < (expected.minReferencePx ?? 6)) {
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

    /* The warning, from the size the surface actually painted: at or above the
       floor there is no pill, under it the pill names the cause the configured
       size implies. Read back from the DOM, so a pill that renders the wrong
       branch, the wrong remedy, or the sentence twice all fail here. */
    const floor = READABLE_TEXT_PX[expected.mode];
    const fitted = Math.max(...measured.texts);
    const expectedCause = fitted >= floor
      ? null
      : (expected.textPx < floor ? 'theme' : 'fit');
    if (!expectedCause) {
      if (measured.pill) {
        throw new Error(`${expected.id}: verse is ${fitted.toFixed(2)}px at or above the ${floor}px floor, but the pill warned (${measured.pill.cause})`);
      }
    } else {
      if (!measured.pill) {
        throw new Error(`${expected.id}: verse is ${fitted.toFixed(2)}px, under the ${floor}px floor, but no warning was shown`);
      }
      if (measured.pill.cause !== expectedCause) {
        throw new Error(`${expected.id}: at a ${expected.textPx}px theme size the cause is ${expectedCause}, the pill said ${measured.pill.cause}`);
      }
      if (measured.pill.ownTitle !== null) {
        throw new Error(`${expected.id}: the pill carries its own title, so the sentence is exposed twice to a screen reader`);
      }
      if (measured.pill.tooltip !== measured.pill.sentence) {
        throw new Error(`${expected.id}: the tooltip and the readable sentence say different things`);
      }
      const remedy = expectedCause === 'theme' ? 'Raise Font Size' : 'shorter passage';
      if (!measured.pill.sentence.includes(remedy)) {
        throw new Error(`${expected.id}: the ${expectedCause} warning does not offer "${remedy}" — got "${measured.pill.sentence}"`);
      }
      if (!measured.pill.sentence.includes(`${floor} px`)) {
        throw new Error(`${expected.id}: the warning does not quote the ${floor}px floor — got "${measured.pill.sentence}"`);
      }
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
    /* The capture is a box on the screen, so wait until the scrolled frame is
       actually in the viewport and painted there, not 100 ms. */
    const rect = await (async () => {
      const deadline = Date.now() + 15000;
      let box = null;
      while (Date.now() < deadline) {
        box = await win.webContents.executeJavaScript(`(() => {
          const r = document.querySelectorAll('.surface-frame')[${index}].getBoundingClientRect();
          const inView = r.top >= 0 && r.bottom <= innerHeight && r.height > 0 && r.width > 0;
          return { left: r.left, top: r.top, width: r.width, height: r.height, inView };
        })()`);
        if (box && box.inView) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await win.webContents.executeJavaScript(
        'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
      );
      return box;
    })();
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
  /* The app's own floor and judgement, asked directly — this is what makes the
     pinning about the shipped numbers rather than this script's copy of them. */
  const readable = await win.webContents.executeJavaScript(`(() => {
    const bridge = window.__readability;
    if (!bridge) return null;
    return {
      floors: bridge.floors,
      atFloor: bridge.warning({ mode: 'fullscreen', basePx: 20, scale: 1, textPx: 20 }),
      underFloor: bridge.warning({ mode: 'fullscreen', basePx: 19.9, scale: 1, textPx: 19.9 }),
      /* Just under, and inside the 0.05 a reconstructed size used to need: the
         surface reports the theme's size, so this is the theme's doing. */
      justUnder: bridge.warning({ mode: 'fullscreen', basePx: 19.96, scale: 1, textPx: 19.96 }),
      fitShrank: bridge.warning({ mode: 'fullscreen', basePx: 140, scale: 0.1, textPx: 14 }),
      noFit: bridge.warning(null),
    };
  })()`);
  win.destroy();

  const summary = assertAutoFit(measurements, readable);

  /* The range spans a dark text-only fixture to the projected slide, whose own
     near-white design fills its frame, so the floor is the claim and the spread
     is what a human sees in the screenshot. */
  console.log(
    `ProgramSurface harness verified: ${surfaces.cases} fixtures, every frame painted ` +
    `(bright pixel share ${Math.min(...inks).toFixed(2)}–${Math.max(...inks).toFixed(2)}%), screenshot ${pngPath}`,
  );
  console.log(`Auto-fit verified on long verses: ${summary.join(', ')} — references rendered, nothing clipped`);
  console.log(
    `Readability warning verified: floor ${READABLE_TEXT_PX.fullscreen}/${READABLE_TEXT_PX.lowerThird}px, ` +
    'silent at the floor, both causes named, one copy for a screen reader',
  );
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  /* app.exit, not quit + a deferred process.exit: quit tears the process down
     first, which is how a failed check once reported success. */
  app.exit(1);
});
