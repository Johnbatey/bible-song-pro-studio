'use strict';

/* =========================================================================
   A page is drawn — one wait, shared by the checks that photograph a page
   -------------------------------------------------------------------------
   verify:audience-display, verify:dist-audience-display and
   verify:display-parity each loaded a page and slept 900 ms before reading a
   box or taking a picture. That is a guess at a load, a layout, a font and a
   first paint, and on a loaded machine it can photograph a page that has not
   drawn yet.

   The events are what the sleep was standing in for:

     - the load event has fired (readyState 'complete');
     - the element the check measures has a laid-out box (layout is done);
     - the document's fonts are in (the renderer re-fits Scripture once the
       real face lands, so text before that is not the text on screen);
     - two animation frames have passed: the first lays out the new boxes, the
       second paints them.

   The limit is a hang guard, and a miss says what it waited for and what the
   page was in the last time it looked. It never decides whether a page is
   correct: the checks' own readings and pixels do that.
   ========================================================================= */

async function waitForPaint(win, options = {}) {
  const selector = options.selector || '#root';
  const timeoutMs = options.timeoutMs || 15000;
  const startedAt = Date.now();
  let last = null;

  while (Date.now() - startedAt < timeoutMs) {
    last = await win.webContents.executeJavaScript(`(async () => {
      const root = document.querySelector(${JSON.stringify(selector)});
      if (document.readyState !== 'complete') return { ready: document.readyState };
      const box = root ? root.getBoundingClientRect() : null;
      if (!box || box.width < 1 || box.height < 1) {
        return { ready: 'complete', box: box ? { w: box.width, h: box.height } : null };
      }
      await document.fonts.ready.catch(() => {});
      /* One frame for the layout the fonts may have changed, one to paint it. */
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return null;
    })()`).catch((error) => ({ error: error.message }));
    if (last === null) return { ok: true, waitedMs: Date.now() - startedAt };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return { ok: false, waitedMs: Date.now() - startedAt, last };
}

const missedPaint = (result, selector) =>
  `waited ${result.waitedMs} ms (limit 15000) for ${selector} to be drawn; ` +
  `last saw ${JSON.stringify(result.last)}`;

module.exports = { waitForPaint, missedPaint };
