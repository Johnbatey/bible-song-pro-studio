#!/usr/bin/env electron
/* =========================================================================
   verify-bible-search — a live detection does not take the search box
   -------------------------------------------------------------------------
   Live Scripture follows the detected verse into the Bible panel, and it used
   to clear the panel's search box on every hit. With detections arriving every
   few seconds while a sermon runs, a reference being typed was wiped mid-word:
   the panel moved the ground under the operator's hands.

   The fix is a rule about focus, so it is checked by focusing the real input
   and sending the real event the live panel sends:

     - while the operator is in the box, a detection moves the chapter and
       leaves what they typed, and the results it produced, in place;
     - with the box not focused, a detection still resets the panel to the
       detected chapter — following live is the point.

   Run: npm run verify:bible-search   (needs a build in dist/)

   No headless fallback: a runner without a display has not focused the box.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('bible-search: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-bible-search-'));
app.setPath('userData', profile);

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

/* A keyword, not a reference: a reference navigates the chapter and shows no
   results list, and the results are half of what a detection must not take. */
const TYPED = 'beginning';

/** What the live panel sends when a verse is detected. */
const detection = (book, chapter, verse) => `window.dispatchEvent(new CustomEvent('bsp:sync-bible', {
  detail: { book: ${JSON.stringify(book)}, chapter: ${chapter}, verse: ${verse}, version: 'KJV' },
}))`;

const state = `(() => {
  const input = document.querySelector('[data-bible-search]');
  if (!input) return null;
  return {
    value: input.value,
    focused: document.activeElement === input,
    results: Number((document.body.innerText.match(/Search results · (\\d+)/) || [])[1] || 0),
    heading: (document.body.innerText.match(/Search results · \\d+/) || [''])[0],
    chapter: (document.body.innerText.match(/\\b(?:Psalms|Psalm)\\s+\\d+/g) || [])[0] || '',
  };
})()`;

async function main() {
  const op = await until(async () => {
    for (const win of liveWindows()) {
      if (win.webContents.isLoading()) continue;
      if (!/index\.html/.test(urlOf(win))) continue;
      const bridge = await run(win, '!!(window.BSP && window.BSP.bible)').catch(() => false);
      if (bridge) return win;
    }
    return null;
  }, 90000, 300);
  if (!op) throw new Error('the operator window never exposed the bridge');

  /* A fresh profile opens on the welcome canvas; open the panels the way a
     first-launch operator does.

     Clicked as a state: the bridge answers before React has mounted the
     canvas, so a press fired on the frame the window stopped loading could
     land on nothing, and the check then reported a Bible panel that was never
     asked for. It waits for the tab it wants, pressing the chip until the tab
     is there or a layout is already open. */
  const tabbed = await until(() => run(op, `(() => {
    const tabs = Array.from(document.querySelectorAll('.dv-tab'));
    const bible = tabs.find((el) => (el.textContent || '').trim() === 'Bible');
    if (bible) { bible.click(); return 'the Bible tab drew'; }
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (restore) restore.click();
    else {
      const chip = Array.from(document.querySelectorAll('.dock-empty__chip'))
        .find((el) => (el.textContent || '').trim() === 'Bible');
      if (chip) chip.click();
    }
    return false;
  })()`).catch(() => null), 30000, 300);
  check('the Bible tab draws its panel', Boolean(tabbed), String(tabbed || 'the Bible tab never drew'));

  const box = await until(() => run(op, `(() => {
    const input = document.querySelector('[data-bible-search]');
    if (!input || input.offsetParent === null) return false;
    input.focus();
    return document.activeElement === input;
  })()`), 20000, 200);
  check('the search box takes focus', Boolean(box));
  if (!box) throw new Error('the Bible panel never drew a search box');

  /* Typed the way a keyboard types into a React-controlled input. */
  await run(op, `(() => {
    const input = document.querySelector('[data-bible-search]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(TYPED)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const typed = await until(() => run(op, `(() => {
    const input = document.querySelector('[data-bible-search]');
    return input && input.value === ${JSON.stringify(TYPED)} ? true : null;
  })()`), 5000, 100);
  check('the box holds what was typed', Boolean(typed));
  /* Let the debounced search answer, so there are results a detection could
     wrongly take away. */
  await wait(1400);

  const before = await run(op, state);
  check(
    'the typed search produced results to defend',
    Boolean(before && before.results > 0),
    before ? `${before.results} result(s) under “${before.heading}”` : 'no reading',
  );

  await run(op, `(() => {
    const input = document.querySelector('[data-bible-search]');
    input.focus();
    return true;
  })()`);
  await run(op, detection('Psalms', 23, 1));
  await wait(900);
  const after = await run(op, state);
  check(
    'a detection while typing leaves the search box alone',
    Boolean(after && after.value === TYPED),
    after ? `box holds ${JSON.stringify(after.value)}` : 'no reading',
  );
  check(
    'the search results survive the detection too',
    Boolean(after && after.results > 0),
    after ? `${after.results} result(s)` : 'no reading',
  );
  check('the box keeps focus, so the next keystroke lands', Boolean(after && after.focused));

  /* Following live still works when the operator is not in the box. */
  await run(op, `(() => {
    const input = document.querySelector('[data-bible-search]');
    input.blur();
    return document.activeElement !== input;
  })()`);
  await wait(150);
  await run(op, detection('Psalms', 23, 2));
  await wait(1200);
  const cleared = await run(op, state);
  check(
    'a detection out of the box still follows live to the detected chapter',
    Boolean(cleared && cleared.value === '' && cleared.results === 0),
    cleared ? `box ${JSON.stringify(cleared.value)}, ${cleared.results} result(s), heading “${cleared.chapter}”` : 'no reading',
  );

  if (failures.length > 0) {
    console.log(`bible-search: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('bible-search: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
