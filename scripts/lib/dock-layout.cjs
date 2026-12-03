/* Verifier support: what a launch is supposed to look like, and the path from
 * a blank desk to the shipped arrangement.
 *
 * Product decision — a launch with no saved layout opens on the welcome canvas
 * (DockEmptyState), not on an auto-built arrangement. DockHost.onReady says so,
 * the canvas copy is written for a first-time operator ("Open the panels this
 * service needs"), it is localized in all four locales, and it is the same
 * surface an operator reaches by closing the last panel. Auto-building on first
 * launch would hide that copy behind a rare, deliberate act and give the app two
 * different "nothing arranged yet" behaviours to keep in step. The canvas is not
 * a dead end: its primary chip rebuilds the shipped layout in one click.
 *
 * So the checks below cover the contract as three states, not just the click:
 *   1. first launch, no saved layout  -> welcome canvas, zero dock tabs;
 *   2. press "Start from the default layout" -> the shipped arrangement;
 *   3. relaunch -> that arrangement is restored, no welcome canvas.
 *
 * Electron's localStorage persists per origin in the shared "Electron" userData
 * directory, so bsp_dockLayout outlives a run. A check that just loads the app
 * inherits whatever arrangement was saved last — including one left behind by an
 * older build that still opened on the default layout, which is how the
 * verifiers stayed green after the auto-build was removed (528b625) and went red
 * the moment the display stack moved to an OS-assigned port. Clearing the key
 * and reloading is what makes state 1 reachable at all.
 */
const LAYOUT_KEY = 'bsp_dockLayout';
const WELCOME_CANVAS = '[data-testid="dock-empty"]';
const START_DEFAULT_CHIP = '[data-testid="dock-empty"] .dock-empty__chip--primary';

/* Polls in the page until `selector` is there; rejects with `failure` otherwise. */
function waitForSelectorScript(selector, failure) {
  return `(async () => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (document.querySelector(${JSON.stringify(selector)})) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(${JSON.stringify(failure)});
  })()`;
}

/**
 * Loads `url` with no saved dock layout and waits for the welcome canvas — the
 * documented first-launch surface. Throws if the app builds docks instead, so
 * re-introducing an auto-built default layout fails this check rather than
 * quietly changing what a new operator sees.
 */
async function loadWithNoSavedLayout(win, url) {
  await win.loadURL(url);
  await win.webContents.executeJavaScript(
    `localStorage.removeItem(${JSON.stringify(LAYOUT_KEY)})`,
  );
  // A second navigation, so onReady reads the store after the key is gone.
  await win.loadURL(url);
  await win.webContents.executeJavaScript(waitForSelectorScript(
    WELCOME_CANVAS,
    'First launch did not show the welcome canvas — the app built a dock layout unasked',
  ));
}

/**
 * Presses one panel chip on the welcome canvas by its dock title, then waits for
 * the dock to appear. The chips open a single panel; a chip that rebuilt the
 * whole desk would make "I only want Songs" impossible.
 */
async function pressPanelChip(win, title) {
  const clicked = await win.webContents.executeJavaScript(`(async () => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const chip = Array.from(document.querySelectorAll(
        '[data-testid="dock-empty"] .dock-empty__section-chips button',
      )).find((button) => button.textContent.trim() === ${JSON.stringify(title)});
      if (chip) {
        chip.click();
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  })()`);
  if (!clicked) {
    throw new Error(`Welcome canvas has no "${title}" panel chip`);
  }
  await win.webContents.executeJavaScript(waitForSelectorScript(
    '.dock-tab__title',
    `Opening "${title}" from the welcome canvas produced no dock`,
  ));
}

/** Presses the welcome canvas's "Start from the default layout" chip. */
async function pressStartFromDefaultLayout(win) {
  const clicked = await win.webContents.executeJavaScript(`(async () => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (document.querySelector(${JSON.stringify(WELCOME_CANVAS)})) {
        const chip = document.querySelector(${JSON.stringify(START_DEFAULT_CHIP)});
        if (chip) {
          chip.click();
          return true;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  })()`);
  if (!clicked) {
    throw new Error('Welcome canvas never offered "Start from the default layout"');
  }

  // resetDockLayout() rebuilds the tree synchronously, but dockview paints the
  // tabs on the next frames; wait for the first title rather than a fixed sleep.
  await win.webContents.executeJavaScript(waitForSelectorScript(
    '.dock-tab__title',
    'Default layout produced no dock tabs',
  ));
}

/** The whole path: clean origin -> welcome canvas -> shipped arrangement. */
async function startFromDefaultLayout(win, url) {
  await loadWithNoSavedLayout(win, url);
  await pressStartFromDefaultLayout(win);
}

module.exports = {
  LAYOUT_KEY,
  WELCOME_CANVAS,
  loadWithNoSavedLayout,
  pressPanelChip,
  pressStartFromDefaultLayout,
  startFromDefaultLayout,
};
