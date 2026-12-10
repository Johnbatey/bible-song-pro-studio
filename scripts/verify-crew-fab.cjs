#!/usr/bin/env electron
/* =========================================================================
   verify-crew-fab — the crew launcher is there unless the Crew dock is in front
   -------------------------------------------------------------------------
   The launcher hides while the Crew dock is on screen, because it would land on
   that dock's reply composer. It used to hide whenever the dock merely existed,
   which is a different thing: a Crew panel tabbed behind another one is nowhere
   in the operator's view, and the button had vanished with no thread to replace
   it. The operator's saved arrangement had Crew behind Bible and the way into
   the thread was gone.

   Nothing in the component can show the difference — the panel list and what is
   in front of the operator both come out of dockview at runtime. So this boots
   the real app on a throwaway profile, hands it a saved layout of that shape
   through the same restore path the app uses on launch, and then:

     - Crew is open behind Bible: the launcher is on the console;
     - the Crew tab is clicked: the launcher steps aside for the dock on screen;
     - the Bible tab is clicked again: the launcher comes back, dock still open.

   Run: npm run verify:crew-fab   (needs a build in dist/)

   No headless fallback: without a window there is no dockview to be in front.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('crew-fab: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}

/* A profile of this check's own: the arrangement is handed to the app rather
   than inherited from whoever runs the check. */
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-crew-fab-'));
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

const LAYOUT_KEY = 'bsp_dockLayout';

/* An arrangement of the operator's shape — Crew tabbed behind Bible — built
   from the layout the app writes itself, so every field dockview's restore
   wants is already right and only the two facts that matter are changed here. */
const BUILD_ARRANGEMENT = `(() => {
  const layout = JSON.parse(localStorage.getItem(${JSON.stringify(LAYOUT_KEY)}) || 'null');
  if (!layout || !layout.grid) return 'the app saved no layout to build on';
  let leaf = null;
  const walk = (node) => {
    if (!node || leaf) return;
    if (node.type === 'leaf') {
      if ((node.data && node.data.views || []).includes('bible')) leaf = node;
      return;
    }
    (node.data || []).forEach(walk);
  };
  walk(layout.grid.root);
  if (!leaf) return 'no Bible tab in the saved layout';
  leaf.data.views.push('crew');
  layout.panels.crew = { ...layout.panels.bible, id: 'crew', contentComponent: 'crew', title: 'Crew' };
  localStorage.setItem(${JSON.stringify(LAYOUT_KEY)}, JSON.stringify(layout));
  return 'crew behind ' + leaf.data.activeView;
})()`;

/* The launcher, and the two dock lists it is decided by: open is every panel,
   visible is the tab each group has in front. */
const FAB_PRESENT = `Boolean(document.querySelector('.crewcard-fab'))`;
const DOCKS = `(() => {
  const s = window.__BSP_TEST__.store.getState();
  return { open: s.openDockIds, visible: s.visibleDockIds };
})()`;

const fabPresent = (win) => run(win, FAB_PRESENT);
const docks = (win) => run(win, DOCKS);

/** Hand the app the saved arrangement and let it restore the way it does on
    launch, rather than rebuilding the tabs here. */
async function restoreArrangement(win) {
  /* The shipped arrangement first: its restore is what teaches the app to
     write a layout this check can then add a Crew tab to. */
  await run(win, `(() => {
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (restore) restore.click();
    return Boolean(restore);
  })()`);
  await until(() => run(win, `Boolean(document.querySelector('.dv-tab'))`), 8000, 150);
  await wait(900);

  const built = await until(() => run(win, BUILD_ARRANGEMENT), 5000, 200);
  check('the app\u2019s own saved layout takes a Crew tab behind Bible', typeof built === 'string' && built.startsWith('crew behind'), built || 'nothing built');

  await run(win, 'location.reload()');
  await wait(1500);
  return until(async () => {
    const lists = await docks(win);
    return lists.open.includes('crew') && lists.open.includes('bible') ? lists : null;
  }, 30000, 250);
}

/* dockview brings a tab forward on pointerdown, so a bare click changes
   nothing; both ends of the press are dispatched the way a mouse sends them. */
const clickTab = (win, title) => run(win, `(() => {
  const tab = Array.from(document.querySelectorAll('.dv-tab'))
    .find((el) => (el.textContent || '').trim() === ${JSON.stringify(title)});
  if (!tab) return false;
  for (const type of ['pointerdown', 'pointerup']) {
    tab.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, view: window, button: 0, pointerId: 1, isPrimary: true,
    }));
  }
  return true;
})()`);

/** Wait until the tab named is the one in front, and report the dock lists. */
const untilInFront = (win, title) => until(async () => {
  const lists = await docks(win);
  return lists.visible.includes(title) ? lists : null;
}, 6000, 150);

async function main() {
  const win = await operatorReady();
  if (!win) throw new Error('the operator window never exposed the store');
  await wait(1200);

  const restored = await restoreArrangement(win);
  check('the saved arrangement restores with Crew behind Bible', Boolean(restored), restored ? `open ${restored.open}` : 'the layout never restored');
  if (!restored) throw new Error('no Crew panel to judge the launcher against');
  check('Crew is open but not the tab in front', !restored.visible.includes('crew'), `visible ${restored.visible}`);
  check('the launcher is on the console for a Crew dock that is only a tab behind', Boolean(await fabPresent(win)));

  check('the Crew tab is clicked', Boolean(await clickTab(win, 'Crew')));
  const crewFront = await untilInFront(win, 'crew');
  check('the Crew dock comes to the front', Boolean(crewFront), crewFront ? `visible ${crewFront.visible}` : 'it never came forward');
  check('the launcher steps aside for the Crew dock on screen', Boolean(await until(async () => !(await fabPresent(win)), 6000, 150)));

  check('the Bible tab is clicked again', Boolean(await clickTab(win, 'Bible')));
  const bibleFront = await untilInFront(win, 'bible');
  const behind = await docks(win);
  check(
    'the Crew dock is still open, now behind the operator',
    Boolean(bibleFront) && behind.open.includes('crew'),
    `open ${behind.open}, visible ${behind.visible}`,
  );
  check('the launcher comes back', Boolean(await fabPresent(win)));

  if (failures.length > 0) {
    console.log(`crew-fab: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('crew-fab: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
