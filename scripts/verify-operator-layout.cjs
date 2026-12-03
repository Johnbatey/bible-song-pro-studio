const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const {
  LAYOUT_KEY,
  loadWithNoSavedLayout,
  pressStartFromDefaultLayout,
} = require('./lib/dock-layout.cjs');

const targetUrl = process.argv[2] || 'http://127.0.0.1:5173/';
const outDir = path.join(process.cwd(), 'artifacts', 'operator-layout');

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

  // ── State 2: the operator chooses the shipped arrangement ─────────────────
  await pressStartFromDefaultLayout(win);
  await new Promise((resolve) => setTimeout(resolve, 1000));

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

  // ── State 3: relaunch restores the arrangement it saved ───────────────────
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

  console.log(`Dock layout verified (first launch: welcome canvas \u2192 ${layout.groups.length} groups restored on relaunch: ${relaunch.tabTitles.join(', ')}), screenshot ${pngPath}`);
  win.destroy();
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  /* app.exit, not app.quit: a quit with a captured window still open can
     stall forever, which is how this check hung after reporting the failure. */
  app.exit(1);
});
