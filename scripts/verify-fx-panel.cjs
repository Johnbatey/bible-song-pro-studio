#!/usr/bin/env electron
/* =========================================================================
   verify-fx-panel — the Animation FX panel says what a cut is, and resets to
   the fade that actually ships
   -------------------------------------------------------------------------
   Two claims about the panel have been argued from source and never seen:
   that the duration slider is gone while Cut is selected (a slider would say
   the screen waits for a time a cut does not have), and that a double-click
   on the slider resets to the shipped fade for the surface in front of the
   operator — 0.8 s for a verse, 0.5 s for a slide — rather than to a number of
   the panel's own.

   Both are drawn by React from the store, so reading the component cannot
   answer either: a branch that never renders is indistinguishable from one
   that does. This boots the real app on a throwaway profile, opens the real
   panel from each surface's own fx button, and drives the controls the way an
   operator does:

     Scripture — the fx button in the Bible dock, panel badge Bible;
     Slides    — the fx button on an open project in the Pro Slides dock,
                 panel badge Slides.

   In each: cut ships, no slider; choose a fade/dissolve and the slider comes
   back at the shipped fade; move it; double-click it; read the store and the
   number the panel prints.

   Run: npm run verify:fx-panel   (needs a build in dist/)

   No headless fallback: without a window there is no React to render it.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('fx-panel: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}

/* A profile of this check's own: an operator's saved fx, docks and decks must
   not decide what the panel draws. A fresh one ships both surfaces as cuts. */
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-fx-panel-'));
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

async function until(fn, timeoutMs, everyMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await wait(everyMs);
  }
  return null;
}

const operatorReady = () => until(async () => {
  for (const win of liveWindows()) {
    if (win.webContents.isLoading()) continue;
    if (!/index\.html/.test(urlOf(win))) continue;
    const bridge = await run(win, '!!(window.__BSP_TEST__ && window.__BSP_TEST__.store)').catch(() => false);
    if (bridge) return win;
  }
  return null;
}, 90000, 300);

/* The panel is portalled to document.body at z-index 9999 with one <select> in
   it — the only such thing in this flow, since the check closes it between
   surfaces. Every snippet below finds it the same way. */
const PANEL = `Array.from(document.body.children).find((el) =>
  el instanceof HTMLElement
  && el.style.position === 'fixed'
  && el.style.zIndex === '9999'
  && el.querySelector('select'))`;

/** What the panel is drawing: its surface badge, the selected transition, and
    the duration slider's presence, value and printed number. */
const READ_PANEL = `(() => {
  const panel = ${PANEL};
  if (!panel) return null;
  const range = panel.querySelector('input[type="range"]');
  const select = panel.querySelector('select');
  const spans = Array.from(panel.querySelectorAll('span'))
    .map((el) => (el.textContent || '').trim());
  return {
    badge: spans.find((text) => ['Bible', 'Songs', 'Slides'].includes(text)) || null,
    type: select ? select.value : null,
    hasSlider: Boolean(range),
    sliderValue: range ? Number(range.value) : null,
    header: spans.find((text) => /^[0-9.]+s$/.test(text)) || null,
    text: (panel.textContent || '').replace(/\\s+/g, ' ').trim(),
    note: (panel.textContent || '').includes('content arrives at once'),
    durationLabel: Array.from(panel.querySelectorAll('label'))
      .some((el) => (el.textContent || '').trim() === 'Duration'),
  };
})()`;

const readPanel = (win) => run(win, READ_PANEL);

/* Both surfaces' settings straight from the store the panel renders from. */
const SETTINGS = `(() => {
  const s = window.__BSP_TEST__.store.getState();
  const pick = (fx) => fx ? { type: fx.transitionType, duration: fx.duration } : null;
  return { verse: pick(s.fxSettings), slide: pick(s.slideFxSettings) };
})()`;

/** A fresh profile opens on the welcome canvas; the docks are opened the way a
    first-launch operator opens them. A dock the restored layout already has is
    brought forward by its tab; one it does not is opened from the DOCKS menu. */
/* A state the page has to show, waited for instead of slept at. The limit is a
   hang guard; a miss reports what was asked and what was there at the end. */
async function waitFor(win, expression, what, timeoutMs = 10000) {
  const startedAt = Date.now();
  let last = null;
  while (Date.now() - startedAt < timeoutMs) {
    last = await run(win, expression).catch(() => null);
    if (last) return { ok: true, waitedMs: Date.now() - startedAt, value: last, what };
    await wait(50);
  }
  return { ok: false, waitedMs: Date.now() - startedAt, value: last, what };
}

const missedWait = (result) =>
  `waited ${result.waitedMs} ms (limit 10000) for ${result.what}; last saw ${JSON.stringify(result.value)}`;

async function ensureDock(win, tabName) {
  const restored = await run(win, `(() => {
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (restore) restore.click();
    return Boolean(restore);
  })()`);
  /* The restored layout is a render: wait for its tabs, not 900 ms. A layout
     that never drew is reported as such rather than read as "no tab". */
  const layout = await waitFor(win, `document.querySelectorAll('.dv-tab').length > 0`, 'the restored layout to draw its dock tabs');
  if (!restored) {
    console.log(`       no default-layout chip on this profile; ${missedWait(layout)}`);
  }

  const byTab = `(() => {
    const tab = Array.from(document.querySelectorAll('.dv-tab'))
      .find((el) => (el.textContent || '').trim() === ${JSON.stringify(tabName)});
    if (!tab) return false;
    tab.click();
    return true;
  })()`;

  if (await run(win, byTab)) return true;

  const menuClicked = await run(win, `(() => {
    const menu = document.querySelector('.titlebar-workspace-btn');
    if (menu) menu.click();
    return Boolean(menu);
  })()`);
  if (!menuClicked) {
    console.log(`       no DOCKS menu button; ${missedWait(layout)}`);
    return false;
  }
  /* The dropdown is rendered by a state change: wait for the entry it is about
     to offer, so a menu that never opened fails here and says so. */
  const itemReady = await waitFor(win, `(() => {
    const item = Array.from(document.querySelectorAll('.workspace-dock-dropdown button'))
      .find((el) => (el.textContent || '').trim() === ${JSON.stringify(tabName)});
    return item ? true : false;
  })()`, `the DOCKS menu to list ${tabName}`);
  if (!itemReady.ok) {
    console.log(`       ${missedWait(itemReady)}`);
    return false;
  }
  const opened = await run(win, `(() => {
    const item = Array.from(document.querySelectorAll('.workspace-dock-dropdown button'))
      .find((el) => (el.textContent || '').trim() === ${JSON.stringify(tabName)});
    if (!item) return false;
    item.click();
    return true;
  })()`);
  if (!opened) return false;
  /* And the dock's tab, once the dock it opened has drawn its chrome. */
  const drawn = await waitFor(win, `(() => {
    const tab = Array.from(document.querySelectorAll('.dv-tab'))
      .find((el) => (el.textContent || '').trim() === ${JSON.stringify(tabName)});
    return tab ? true : false;
  })()`, `the ${tabName} dock to draw its tab after opening it`);
  if (!drawn.ok) console.log(`       ${missedWait(drawn)}`);
  return run(win, byTab);
}

/** Open the surface's fx button and wait for the panel it draws. */
async function openPanel(win, buttonTitle) {
  const clicked = await run(win, `(() => {
    const button = document.querySelector('button[title=${JSON.stringify(buttonTitle)}]');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!clicked) return null;
  return until(() => readPanel(win), 8000, 100);
}

/** Choose a transition in the panel's select, as picking one does. */
const choose = (win, type) => run(win, `(() => {
  const panel = ${PANEL};
  const select = panel && panel.querySelector('select');
  if (!select) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, ${JSON.stringify(type)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);

/** Move the slider, or double-click it: the two gestures a reset is judged by. */
const sliderGesture = (win, gesture) => run(win, `(() => {
  const panel = ${PANEL};
  const range = panel && panel.querySelector('input[type="range"]');
  if (!range) return false;
  ${gesture === 'move'
    ? `const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(range, '2.5');
  range.dispatchEvent(new Event('input', { bubbles: true }));`
    : `range.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));`}
  return true;
})()`);

const closePanel = (win) => run(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);

/**
 * One surface's whole story: cut has no slider, a fade brings it back at the
 * shipped duration, the slider moves, and a double-click puts it back.
 */
async function checkSurface(win, label, badge, buttonTitle, storeKey, shippedSeconds) {
  try {
    const cutPanel = await openPanel(win, buttonTitle);
    check(`the ${label} FX panel opens from its own button`, Boolean(cutPanel), `badge ${cutPanel ? cutPanel.badge : 'none'}`);
    if (!cutPanel) return;
    check(`the button opens the ${label} panel`, cutPanel.badge === badge, `badge ${cutPanel.badge}`);
    check(
      `the ${label} panel opens on Cut as a fresh profile ships`,
      cutPanel.type === 'cut',
      cutPanel.type || 'no transition read',
    );
    check(
      `with Cut selected the ${label} panel draws no duration slider`,
      !cutPanel.hasSlider && !cutPanel.durationLabel,
      `range ${cutPanel.hasSlider ? 'present' : 'absent'}, Duration label ${cutPanel.durationLabel ? 'present' : 'absent'}`,
    );
    check(
      `the ${label} panel says a cut arrives at once instead`,
      cutPanel.note,
      cutPanel.text.slice(0, 90),
    );

    /* On Slides the option is named Dissolve; its value is the same 'fade'. */
    await choose(win, 'fade');
    const faded = await until(async () => {
      const panel = await readPanel(win);
      return panel && panel.hasSlider ? panel : null;
    }, 5000, 100);
    check(`choosing a fade brings the ${label} duration slider back`, Boolean(faded));
    if (!faded) return;
    check(
      `that slider starts at the shipped ${label} fade, ${shippedSeconds} s`,
      faded.sliderValue === shippedSeconds && faded.header === `${shippedSeconds.toFixed(1)}s`,
      `slider ${faded.sliderValue}, panel shows ${faded.header}`,
    );

    await sliderGesture(win, 'move');
    const moved = await until(async () => {
      const panel = await readPanel(win);
      return panel && panel.sliderValue === 2.5 ? panel : null;
    }, 5000, 100);
    const movedStore = (await run(win, SETTINGS))[storeKey];
    check(
      `moving the ${label} slider sets its duration`,
      Boolean(moved) && movedStore.duration === 2.5,
      moved ? `slider ${moved.sliderValue}, store ${movedStore.duration}s` : 'the slider never moved',
    );

    await sliderGesture(win, 'dblclick');
    const reset = await until(async () => {
      const panel = await readPanel(win);
      return panel && panel.sliderValue === shippedSeconds ? panel : null;
    }, 5000, 100);
    const resetStore = (await run(win, SETTINGS))[storeKey];
    check(
      `a double-click resets the ${label} slider to the shipped ${shippedSeconds} s`,
      Boolean(reset) && resetStore.duration === shippedSeconds && reset.header === `${shippedSeconds.toFixed(1)}s`,
      reset ? `slider ${reset.sliderValue}, panel shows ${reset.header}, store ${resetStore.duration}s` : 'the slider never reset',
    );
  } finally {
    await closePanel(win);
    await wait(300);
  }
}

const DECK_TITLE = 'FX panel deck';

/** A deck of the shape the Pro Slides page 1 lists, so its card can be opened. */
const ADD_DECK = `(() => {
  const state = window.__BSP_TEST__.store.getState();
  state.addPresentationDeck({
    id: 'fx-panel-deck',
    title: ${JSON.stringify(DECK_TITLE)},
    slides: [{
      id: 'fx-panel-slide',
      title: 'FX panel slide',
      body: 'FX panel body',
      label: '1',
      notes: '',
      transition: 'fade',
      durationMs: 3000,
      hidden: false,
      buildCount: 0,
      buildStep: 0,
      background: { type: 'color', value: '#0c0b0b' },
      elements: [],
    }],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  return true;
})()`;

async function main() {
  const win = await operatorReady();
  if (!win) throw new Error('the operator window never exposed the store');
  await wait(1200);

  const shipped = await run(win, SETTINGS);
  check(
    'a fresh profile ships both surfaces as cuts',
    Boolean(shipped && shipped.verse.type === 'cut' && shipped.slide.type === 'cut'),
    shipped ? `verse ${shipped.verse.type} ${shipped.verse.duration}s, slide ${shipped.slide.type} ${shipped.slide.duration}s` : 'no reading',
  );

  check('the Bible dock opens', Boolean(await ensureDock(win, 'Bible')));
  await wait(700);
  await checkSurface(win, 'Scripture', 'Bible', 'Animation FX', 'verse', 0.8);

  await run(win, ADD_DECK);
  check('the Pro Slides dock opens', Boolean(await ensureDock(win, 'Pro Slides')));
  const card = await until(() => run(win, `(() => {
    const el = Array.from(document.querySelectorAll('div[draggable="true"]'))
      .find((node) => (node.textContent || '').includes(${JSON.stringify(DECK_TITLE)}));
    if (!el) return false;
    el.click();
    return true;
  })()`), 12000, 200);
  check('a project opens onto its slides page', Boolean(card));
  if (card) {
    await wait(700);
    await checkSurface(win, 'Slides', 'Slides', 'Slide Animation FX', 'slide', 0.5);
  }

  if (failures.length > 0) {
    console.log(`fx-panel: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('fx-panel: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
