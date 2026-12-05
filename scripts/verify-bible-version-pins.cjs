#!/usr/bin/env electron
/* =========================================================================
   verify-bible-version-pins — the five fast-version slots and the rename dialog
   -------------------------------------------------------------------------
   Boots the real main process and the real Bible panel on a throwaway profile,
   then drives the controls an operator uses:

     - the bar starts with the first five installed translations, in order;
     - the pin editor shows exactly five slots and no add control while full;
     - removing a slot, moving a slot, and adding a translation all reach the
       bar in the same order, and the bar never grows past five;
     - a pill switches the translation it names;
     - the pins come back after the renderer restarts;
     - renaming a translation changes the label everywhere, leaves the id every
       saved scene resolves through untouched, and writes the label beside the
       bibles folder rather than inside it;
     - Reset restores the file's own name, and closing the dialog mid-rename
       does not reopen still in edit mode.

   Run: npm run verify:bible-version-pins   (needs a build in dist/)

   A runner with no interactive desktop never gets as far as the panel, which
   would read exactly like a broken bar: that case is reported as a skip through
   headless-desktop.cjs, and as a failure again when BSP_CI_REQUIRE_DESKTOP=1
   says the runner was supposed to have one.
   ========================================================================= */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');
const { headlessReason, reportHeadless } = require('./headless-desktop.cjs');

/* A throwaway profile, so the operator's own dock layout, pins and labels are
   neither read nor written by this run — a profile showing Songs instead of
   Bible would otherwise decide the outcome. */
const profile = path.join(os.tmpdir(), 'bsp-bible-version-pins-profile');
fs.rmSync(profile, { recursive: true, force: true });
app.setPath('userData', profile);

/* A Linux runner's chrome-sandbox is not setuid, so Chromium refuses to start
   there and no GPU is attached: the CI step asks for the software path. */
if (process.env.BSP_CI_NO_SANDBOX === '1') {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-gpu');
}

/* Only a run that never got a window may be called headless: a failure after
   the panel is on screen is this check's own verdict and stays red. */
let windowUp = false;

// Booting the real main process registers the real handlers.
require(path.resolve(__dirname, '../src/electron/main.cjs'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (name, ok, detail) => {
  if (ok) console.log(`  ok   ${name}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

async function windowReady(timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  let seen = [];
  while (Date.now() < deadline) {
    const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
    seen = wins.map((w) => w.webContents.getURL());
    for (const win of wins) {
      if (win.webContents.isLoading()) continue;
      if (/splash/i.test(win.webContents.getURL())) continue;
      if (!/index\.html/.test(win.webContents.getURL())) continue;
      const hasBridge = await win.webContents
        .executeJavaScript('!!(window.BSP && window.BSP.bible && window.__BSP_TEST__)')
        .catch(() => false);
      if (hasBridge) return win;
    }
    await wait(300);
  }
  throw new Error(`No window exposed the Bible bridge. Windows seen: ${seen.join(', ') || 'none'}`);
}

const INPUT_FINDER = `([...document.querySelectorAll('input')]
  .find((el) => /3:16/.test(el.placeholder || '') && el.offsetParent !== null) || null)`;

/* A fresh profile opens with no panels; the Bible panel is added the way an
   operator adds it, by its name in the workspace launcher. */
async function openBiblePanel(win) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const open = await win.webContents.executeJavaScript(`Boolean(${INPUT_FINDER})`).catch(() => false);
    if (open) return true;
    await win.webContents.executeJavaScript(`(() => {
      const direct = [...document.querySelectorAll('button, [role="button"], [role="tab"]')]
        .find((el) => (el.textContent || '').trim() === 'Bible');
      if (direct) { direct.click(); return true; }
      const start = [...document.querySelectorAll('button')]
        .find((el) => /default layout/i.test(el.textContent || ''));
      if (start) { start.click(); return true; }
      return false;
    })()`).catch(() => false);
    await wait(700);
  }
  return false;
}

const run = (win, script) => win.webContents.executeJavaScript(script);
const click = (win, selector) => run(win, `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) return false;
  el.click();
  return true;
})()`);

const READ_PILLS = `[...document.querySelectorAll('.bible-fast-version-pill[data-version-id]')].map((b) => b.getAttribute('data-version-id'))`;
const READ_PILL_LABELS = `[...document.querySelectorAll('.bible-fast-version-pill[data-version-id]')].map((b) => b.innerText.trim())`;

async function until(win, expression, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await run(win, expression).catch(() => false);
    if (value) return value;
    await wait(250);
  }
  return false;
}

const pinEditorOpen = (win) => run(win, `Boolean(document.querySelector('[role="dialog"][aria-label="Fast versions"]'))`);
const rowCount = (win) => run(win, `document.querySelectorAll('[data-pin-row]').length`);
const hasAddControl = (win) => run(win, `Boolean(document.querySelector('[data-pin-add]'))`);

async function addPin(win, id) {
  return run(win, `(() => {
    const sel = document.querySelector('[data-pin-add]');
    if (!sel) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, ${JSON.stringify(id)});
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

async function fillInput(win, selector, value) {
  return run(win, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return el.value;
  })()`);
}

async function closeManageDialog(win) {
  return run(win, `(() => {
    const button = [...document.querySelectorAll('[data-manage-versions-modal] button')]
      .find((b) => (b.innerText || '').trim() === 'Close');
    if (!button) return false;
    button.click();
    return true;
  })()`);
}

const versionRowText = (win, id) => run(win, `(() => {
  const row = document.querySelector('[data-version-row="${id}"]');
  return row ? row.innerText : null;
})()`);

async function main() {
  await app.whenReady();
  const win = await windowReady();
  windowUp = true;

  if (!(await openBiblePanel(win))) throw new Error('the Bible panel did not open');
  await until(win, `window.BSP.bible.getVersions().then((v) => v.length >= 7)`);
  const versions = await run(win, `window.BSP.bible.getVersions()`);
  const ids = versions.map((v) => v.id);
  check('the bundled translations are listed', ids.length >= 7, JSON.stringify(ids));

  /* ── pins ─────────────────────────────────────────────── */
  let pills = await run(win, READ_PILLS);
  check('the bar starts with the first five installed, in order',
    JSON.stringify(pills) === JSON.stringify(ids.slice(0, 5)), JSON.stringify({ pills, expected: ids.slice(0, 5) }));

  check('the pin editor opens from the bar', await click(win, 'button[aria-label="Choose fast versions"]'));
  await wait(500);
  check('the editor is on screen', await pinEditorOpen(win));
  check('the editor lists exactly five slots', (await rowCount(win)) === 5, String(await rowCount(win)));
  check('a full bar offers no add control', (await hasAddControl(win)) === false);
  const header = await run(win, `document.querySelector('[role="dialog"][aria-label="Fast versions"]').innerText`);
  check('the editor reports five of five', /5 of 5/.test(header), header);

  check('a slot can be removed', await click(win, '[data-pin-row="1"] button[title="Remove from the bar"]'));
  await wait(400);
  pills = await run(win, READ_PILLS);
  check('the bar drops that slot and keeps the rest in order',
    JSON.stringify(pills) === JSON.stringify([ids[0], ids[2], ids[3], ids[4]]), JSON.stringify(pills));
  check('the freed slot offers the add control', await hasAddControl(win));

  check('a slot can be moved up', await click(win, '[data-pin-row="2"] button[title="Move up"]'));
  await wait(400);
  pills = await run(win, READ_PILLS);
  check('the bar follows the editor order',
    JSON.stringify(pills) === JSON.stringify([ids[0], ids[3], ids[2], ids[4]]), JSON.stringify(pills));

  check('a translation can be added to the free slot', await addPin(win, 'OST'));
  await wait(500);
  pills = await run(win, READ_PILLS);
  check('the added translation lands last and the bar is five again',
    JSON.stringify(pills) === JSON.stringify([ids[0], ids[3], ids[2], ids[4], 'OST']), JSON.stringify(pills));
  check('with five pinned the add control is gone', (await hasAddControl(win)) === false);

  check('a pill switches the translation', await click(win, '.bible-fast-version-pill[data-version-id="Darby"]'));
  await wait(700);
  const dropdown = await run(win, `document.querySelector('button[title="Select Translation"]').innerText`);
  check('the dropdown agrees with the pill', dropdown.includes('DBY'), dropdown);

  await click(win, 'button[aria-label="Choose fast versions"]');
  await wait(250);
  check('the editor closes', (await pinEditorOpen(win)) === false);

  win.reload();
  await wait(2500);
  await until(win, 'Boolean(window.BSP && window.__BSP_TEST__)', 60000);
  if (!(await openBiblePanel(win))) throw new Error('the Bible panel did not reopen after the reload');
  await until(win, `window.BSP.bible.getVersions().then((v) => v.length >= 7)`);
  const persisted = await until(win, `${READ_PILLS}.length === 5 ? ${READ_PILLS} : null`, 20000);
  check('the pins survive a restart of the renderer',
    JSON.stringify(persisted) === JSON.stringify([ids[0], ids[3], ids[2], ids[4], 'OST']), JSON.stringify(persisted));

  /* ── rename ───────────────────────────────────────────── */
  check('Manage Translations opens', await click(win, 'button[title="Manage and remove Bible translations"]'));
  await wait(600);
  check('the dialog is up', await run(win, `Boolean(document.querySelector('[data-manage-versions-modal]'))`));

  check('KJV offers a rename', await click(win, '[data-rename-version="KJV"]'));
  await wait(300);
  check('the rename fields open', await run(win, `Boolean(document.querySelector('[data-version-name-input]'))`));
  await fillInput(win, '[data-version-name-input]', 'Pulpit KJV');
  await fillInput(win, '[data-version-abbrev-input]', 'PKJ');
  await wait(150);
  check('Save is pressed', await click(win, '[data-version-save]'));
  await wait(1200);

  const row = await versionRowText(win, 'KJV');
  check('the row shows the new name', Boolean(row && row.includes('Pulpit KJV')), String(row));
  check('the row marks it as renamed', Boolean(row && row.includes('Renamed')), String(row));

  const afterRename = await run(win, `window.BSP.bible.getVersions()`);
  const kjv = afterRename.find((v) => v.id === 'KJV');
  check('the id is untouched and the label stored',
    Boolean(kjv && kjv.id === 'KJV' && kjv.name === 'Pulpit KJV' && kjv.abbreviation === 'PKJ' && kjv.isRenamed === true),
    JSON.stringify(kjv));
  check('the label file sits beside the bibles folder', fs.existsSync(path.join(profile, 'bible-version-labels.json')));

  const chapter = await run(win, `window.BSP.bible.getChapter({ versionId: 'KJV', book: 'John', chapter: 3 })`);
  check('the text still resolves through the same id',
    chapter.length > 30 && chapter.some((v) => v.verse === 16), String(chapter.length));

  const pillLabels = await run(win, READ_PILL_LABELS);
  check('the bar shows the new abbreviation', pillLabels.includes('PKJ'), JSON.stringify(pillLabels));

  check('the dialog closes', await closeManageDialog(win));
  await wait(400);

  /* A half-finished rename must not come back on the next open. */
  await click(win, 'button[title="Manage and remove Bible translations"]');
  await wait(500);
  await click(win, '[data-rename-version="ASV"]');
  await wait(300);
  check('ASV opens its rename fields', await run(win, `Boolean(document.querySelector('[data-version-name-input]'))`));
  await closeManageDialog(win);
  await wait(400);
  await click(win, 'button[title="Manage and remove Bible translations"]');
  await wait(500);
  check('reopening the dialog is not still in edit mode',
    (await run(win, `Boolean(document.querySelector('[data-version-name-input]'))`)) === false);

  /* Reset restores the file's own name. */
  await click(win, '[data-rename-version="KJV"]');
  await wait(300);
  check('Reset is pressed', await click(win, '[data-version-reset]'));
  await wait(1000);
  const resetKjv = (await run(win, `window.BSP.bible.getVersions()`)).find((v) => v.id === 'KJV');
  check('reset restores the file\'s own name',
    Boolean(resetKjv && resetKjv.name === 'King James Version (1769)' && resetKjv.isRenamed === false),
    JSON.stringify(resetKjv));
  const resetRow = await versionRowText(win, 'KJV');
  check('the Renamed mark is gone', Boolean(resetRow && !resetRow.includes('Renamed')), String(resetRow));

  if (failures.length > 0) {
    console.log(`bible-version-pins: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('bible-version-pins: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  if (!windowUp) {
    const reason = headlessReason();
    if (reason) {
      reportHeadless({
        title: 'Bible fast-version pins and rename dialog',
        reason,
        output: String((error && error.stack) || error),
        exit: (code) => app.exit(code),
      });
      return;
    }
  }
  console.error(error);
  app.exit(1);
});
