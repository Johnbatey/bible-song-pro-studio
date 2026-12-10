const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const {
  LAYOUT_KEY,
  loadWithNoSavedLayout,
  pressPanelChip,
  pressStartFromDefaultLayout,
} = require('./lib/dock-layout.cjs');
const { waitForPaint, missedPaint } = require('./lib/paint.cjs');

const targetUrl = process.argv[2] || 'http://127.0.0.1:5173/';
const outDir = path.join(process.cwd(), 'artifacts', 'operator-layout');

/* A reading once the docks have a real size and their titles are drawn, or the
   last reading when the limit passes: the limit is a hang guard, and a miss says
   what was waited for. */
async function untilArrangement(win, timeoutMs = 60000) {
  const startedAt = Date.now();
  let value = null;
  const read = () => win.webContents.executeJavaScript(`(() => {
    const root = document.querySelector('.bsp-dock-root');
    const rect = root ? root.getBoundingClientRect() : null;
    return {
      root: rect ? { w: rect.width, h: rect.height } : null,
      titles: Array.from(document.querySelectorAll('.dock-tab__title'))
        .map((el) => el.textContent.trim()).filter(Boolean),
      panels: document.querySelectorAll('.dock-panel').length,
    };
  })()`);
  while (Date.now() - startedAt < timeoutMs) {
    value = await read().catch(() => null);
    const drawn = value && value.root && value.root.w > 300 && value.root.h > 160
      && value.titles.length >= 2 && value.panels >= 2;
    if (drawn) return { ok: true, waitedMs: Date.now() - startedAt, value };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { ok: false, waitedMs: Date.now() - startedAt, value };
}

function assertBox(name, box) {
  if (!box || box.w <= 0 || box.h <= 0) {
    throw new Error(`${name} region is missing or collapsed`);
  }
}

async function main() {
  await app.whenReady();
  fs.mkdirSync(outDir, { recursive: true });

  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
    },
  });

  // ── State 1: first launch ──────────────────────────────────────────────────
  // No saved layout means the welcome canvas, not an arrangement the app built
  // for the operator. That is the documented first-launch behaviour (see
  // DockHost.onReady), so it is asserted here before the restore path — the
  // earlier version of this check only ever measured a layout that already
  // existed, which is how the empty app root went unnoticed.
  await loadWithNoSavedLayout(win, targetUrl);

  const firstLaunch = await win.webContents.executeJavaScript(`(() => ({
    savedLayout: localStorage.getItem(${JSON.stringify(LAYOUT_KEY)}),
    tabTitles: Array.from(document.querySelectorAll('.dock-tab__title'))
      .map((el) => el.textContent.trim())
      .filter(Boolean),
    groups: document.querySelectorAll('.dv-groupview').length,
    welcomeCanvas: Boolean(document.querySelector('[data-testid="dock-empty"]')),
    startChip: document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary')?.textContent.trim() || null,
  }))()`);

  if (!firstLaunch.welcomeCanvas) {
    throw new Error('First launch (no saved layout) did not show the welcome canvas');
  }
  if (firstLaunch.tabTitles.length || firstLaunch.groups) {
    throw new Error(`First launch should start with an empty desk, saw ${firstLaunch.tabTitles.length} dock tabs in ${firstLaunch.groups} groups: ${firstLaunch.tabTitles.join(', ')}`);
  }
  if (firstLaunch.savedLayout !== null) {
    throw new Error(`First launch should not have a saved layout yet, found ${firstLaunch.savedLayout.length} bytes`);
  }
  if (!firstLaunch.startChip) {
    throw new Error('Welcome canvas has no "Start from the default layout" chip, so first launch has no way into the shipped arrangement');
  }

  // ── State 2: one panel chip opens one dock ────────────────────────────────
  // Every dock is its own chip. Picking one must open exactly that dock, not
  // rebuild the whole desk — otherwise "I only want Songs" is impossible from
  // the one surface offering the choice — and that choice has to save, or the
  // next launch hands the operator the welcome canvas again.
  const SINGLE_PANEL = 'Songs';
  await pressPanelChip(win, SINGLE_PANEL);

  const singlePanel = await win.webContents.executeJavaScript(`(async () => {
    // The save is debounced by 250ms after the layout change; wait for it
    // rather than racing the first read.
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (localStorage.getItem(${JSON.stringify(LAYOUT_KEY)})) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return {
      savedLayout: localStorage.getItem(${JSON.stringify(LAYOUT_KEY)}),
      tabTitles: Array.from(document.querySelectorAll('.dock-tab__title'))
        .map((el) => el.textContent.trim())
        .filter(Boolean),
      groups: document.querySelectorAll('.dv-groupview').length,
      welcomeCanvas: Boolean(document.querySelector('[data-testid="dock-empty"]')),
      transcriptPanel: Boolean(document.querySelector('.transcript-panel')),
      programDock: Boolean(document.querySelector('.pv-dock')),
    };
  })()`);

  if (singlePanel.welcomeCanvas) {
    throw new Error(`Opening one panel left the welcome canvas up (tabs: ${singlePanel.tabTitles.join(', ') || 'none'})`);
  }
  if (singlePanel.tabTitles.length !== 1 || singlePanel.tabTitles[0].toLowerCase() !== SINGLE_PANEL.toLowerCase()) {
    throw new Error(`Opening the "${SINGLE_PANEL}" chip should open exactly that dock, saw ${singlePanel.tabTitles.length}: ${singlePanel.tabTitles.join(', ') || 'none'}`);
  }
  if (singlePanel.groups !== 1) {
    throw new Error(`One panel chip should open one group, saw ${singlePanel.groups} groups`);
  }
  if (singlePanel.transcriptPanel || singlePanel.programDock) {
    throw new Error('Opening one panel chip also opened docks from the default arrangement');
  }
  if (!singlePanel.savedLayout) {
    throw new Error(`Opening "${SINGLE_PANEL}" did not save a layout, so the next launch would start empty`);
  }

  // The save is only worth anything if the next launch comes back to it.
  await win.loadURL(targetUrl);
  const singleRelaunch = await win.webContents.executeJavaScript(`(async () => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (document.querySelector('.dock-tab__title')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return {
      savedLayout: localStorage.getItem(${JSON.stringify(LAYOUT_KEY)}),
      tabTitles: Array.from(document.querySelectorAll('.dock-tab__title'))
        .map((el) => el.textContent.trim())
        .filter(Boolean),
      welcomeCanvas: Boolean(document.querySelector('[data-testid="dock-empty"]')),
    };
  })()`);

  if (singleRelaunch.welcomeCanvas || !singleRelaunch.savedLayout) {
    throw new Error(`Relaunch after opening "${SINGLE_PANEL}" lost the saved layout (welcome canvas: ${singleRelaunch.welcomeCanvas})`);
  }
  if (singleRelaunch.tabTitles.length !== 1 || singleRelaunch.tabTitles[0].toLowerCase() !== SINGLE_PANEL.toLowerCase()) {
    throw new Error(`Relaunch should restore only "${SINGLE_PANEL}", saw ${singleRelaunch.tabTitles.length}: ${singleRelaunch.tabTitles.join(', ') || 'none'}`);
  }

  // ── State 3: the operator chooses the shipped arrangement ─────────────────
  // Back to a clean origin first, so the single panel cannot leak into the
  // arrangement this state measures.
  await loadWithNoSavedLayout(win, targetUrl);
  await pressStartFromDefaultLayout(win);
  /* The arrangement is a render, and its picture and boxes are the assertion:
     wait for the painted dock root and its real size, not 1000 ms. */
  const painted = await waitForPaint(win, { selector: '.bsp-dock-root' });
  if (!painted.ok) throw new Error(missedPaint(painted, 'the shipped dock layout'));
  const arrangement = await untilArrangement(win);
  if (!arrangement.ok) {
    throw new Error(`waited ${arrangement.waitedMs} ms (limit 60000) for the shipped arrangement to draw; last saw ${JSON.stringify(arrangement.value)}`);
  }

  const image = await win.webContents.capturePage();
  const pngPath = path.join(outDir, 'layout.png');
  fs.writeFileSync(pngPath, image.toPNG());

  const layout = await win.webContents.executeJavaScript(`(() => {
    const box = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
    };
    return {
      dockRoot: box('.bsp-dock-root'),
      groups: Array.from(document.querySelectorAll('.dv-groupview')).map((el) => {
        const rect = el.getBoundingClientRect();
        return { w: rect.width, h: rect.height };
      }),
      tabTitles: Array.from(document.querySelectorAll('.dock-tab__title'))
        .map((el) => el.textContent.trim())
        .filter(Boolean),
      // Panel options now live behind the active tab's burger menu.
      burgers: Array.from(document.querySelectorAll('.dock-tab__burger')).length,
      panels: Array.from(document.querySelectorAll('.dock-panel')).length,
      transcriptPanel: Boolean(document.querySelector('.transcript-panel')),
      programDock: Boolean(document.querySelector('.pv-dock')),
      bottomTranscriptBar: Boolean(document.querySelector('.transcription-bar')),
    };
  })()`);

  // The arrangement is the operator's to change, so position is no longer
  // assertable. What must hold is that the dock host is up, every dock in the
  // default layout is present, and none of them collapsed to nothing.
  assertBox('dock root', layout.dockRoot);

  // Mirrors DEFAULT_LAYOUT_JSON in src/renderer/components/dock/DockHost.tsx.
  // History is still available from the dock menu, but it is not part of the
  // shipped arrangement. "Bible", not "Scripture": the app is Bible Song Pro,
  // so the panel carries the word the product name already teaches — see the
  // note in docks.tsx.
  const EXPECTED = ['Live transcript', 'Bible', 'Songs', 'Output', 'Announce', 'Live', 'Media', 'Queue'];
  for (const title of EXPECTED) {
    if (!layout.tabTitles.some((t) => t.toLowerCase() === title.toLowerCase())) {
      throw new Error(`Default layout is missing the "${title}" dock (saw: ${layout.tabTitles.join(', ') || 'none'})`);
    }
  }

  if (layout.burgers < layout.groups.length) {
    throw new Error(`Every dock group needs a panel-options button, saw ${layout.burgers} for ${layout.groups.length} groups`);
  }

  if (layout.groups.length < 2) {
    throw new Error(`Expected the default layout to be split across several groups, saw ${layout.groups.length}`);
  }

  const tabMenu = await win.webContents.executeJavaScript(`(async () => {
    const burger = document.querySelector('.dock-tab__burger');
    if (!burger) return [];
    burger.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const items = Array.from(document.querySelectorAll('.dock-tab-menu__item'))
      .map((el) => el.textContent.trim());
    document.querySelector('.dock-tab-menu-backdrop')?.click();
    return items;
  })()`);
  if (!tabMenu.some((item) => item.includes('Close Panel')) || !tabMenu.some((item) => /Pop Out Panel|Dock Back/.test(item))) {
    throw new Error(`Panel options menu is missing close/pop-out actions (saw: ${tabMenu.join(' | ') || 'none'})`);
  }
  layout.groups.forEach((g, i) => assertBox(`dock group ${i}`, g));

  if (!layout.transcriptPanel) {
    throw new Error('Transcript panel is not rendered in any dock');
  }
  if (!layout.programDock) {
    throw new Error('Preview/Program dock is not rendered');
  }
  if (layout.bottomTranscriptBar) {
    throw new Error('Legacy bottom transcription bar is still rendered');
  }

  // ── State 4: relaunch restores the arrangement it saved ───────────────────
  // Choosing the default layout has to persist: the next launch must come back
  // to it, not to the welcome canvas, and that save is the other half of the
  // first-launch contract.
  await win.loadURL(targetUrl);
  const relaunch = await win.webContents.executeJavaScript(`(async () => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (document.querySelector('.dock-tab__title')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return {
      savedLayout: localStorage.getItem(${JSON.stringify(LAYOUT_KEY)}),
      tabTitles: Array.from(document.querySelectorAll('.dock-tab__title'))
        .map((el) => el.textContent.trim())
        .filter(Boolean),
      welcomeCanvas: Boolean(document.querySelector('[data-testid="dock-empty"]')),
    };
  })()`);

  if (!relaunch.savedLayout) {
    throw new Error('Choosing the default layout did not save an arrangement, so the next launch would start empty');
  }
  if (relaunch.welcomeCanvas) {
    throw new Error('Relaunch showed the welcome canvas although an arrangement was saved');
  }
  for (const title of EXPECTED) {
    if (!relaunch.tabTitles.some((t) => t.toLowerCase() === title.toLowerCase())) {
      throw new Error(`Relaunch lost the "${title}" dock (saw: ${relaunch.tabTitles.join(', ') || 'none'})`);
    }
  }

  console.log(`Dock layout verified (first launch: welcome canvas \u2192 "${SINGLE_PANEL}" chip opens and restores only that dock \u2192 ${layout.groups.length} groups restored on relaunch: ${relaunch.tabTitles.join(', ')}), screenshot ${pngPath}`);
  win.destroy();
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  /* app.exit, not app.quit: a quit with a captured window still open can
     stall forever, which is how this check hung after reporting the failure. */
  app.exit(1);
});
