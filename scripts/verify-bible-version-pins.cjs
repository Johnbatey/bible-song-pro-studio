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

   There is no headless fallback: a runner that cannot put this window on screen
   has not tested the bar, so it fails. The CI step supplies the display itself
   with xvfb-run rather than hoping the runner has one.
   ========================================================================= */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

/* A throwaway profile, so the operator's own dock layout, pins and labels are
   neither read nor written by this run — a profile showing Songs instead of
   Bible would otherwise decide the outcome. */
const profile = path.join(os.tmpdir(), 'bsp-bible-version-pins-profile');
fs.rmSync(profile, { recursive: true, force: true });
app.setPath('userData', profile);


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

/* A value the page has to show, waited for rather than slept at. The limit is
   a hang guard; the time it took is reported with a miss, beside what was
   asked and what was there at the end. */
async function watch(win, expression, what, timeoutMs = 6000) {
  const startedAt = Date.now();
  let value = null;
  while (Date.now() - startedAt < timeoutMs) {
    value = await run(win, expression).catch(() => null);
    if (value) return { ok: true, waitedMs: Date.now() - startedAt, value, what };
    await wait(50);
  }
  return { ok: false, waitedMs: Date.now() - startedAt, value, what };
}

const missed = (result) =>
  `waited ${result.waitedMs} ms (limit 6000) for ${result.what}; last saw ${JSON.stringify(result.value)}`;

const pillsMatch = (expected) =>
  `(() => { const pills = ${READ_PILLS}; return pills.join() === ${JSON.stringify(expected)}.join() ? pills : null; })()`;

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
  /* The dialog is rendered by a state change: wait for it, and let a click that
     never reached the page fail here rather than on a clock. */
  const editorShown = await watch(win, `Boolean(document.querySelector('[role="dialog"][aria-label="Fast versions"]'))`, 'the pin editor to appear');
  check('the editor is on screen', editorShown.ok, missed(editorShown));
  const slots = await watch(win, `document.querySelectorAll('[data-pin-row]').length === 5`, 'five slots in the editor');
  check('the editor lists exactly five slots', slots.ok, missed(slots));
  check('a full bar offers no add control', (await hasAddControl(win)) === false);
  const header = await run(win, `document.querySelector('[role="dialog"][aria-label="Fast versions"]').innerText`);
  check('the editor reports five of five', /5 of 5/.test(header), header);

  const undone = [ids[0], ids[2], ids[3], ids[4]];
  check('a slot can be removed', await click(win, '[data-pin-row="1"] button[title="Remove from the bar"]'));
  const dropped = await watch(win, pillsMatch(undone), `the bar to drop slot 1 (${undone.join()})`);
  check('the bar drops that slot and keeps the rest in order', dropped.ok, missed(dropped));
  const addBack = await watch(win, `Boolean(document.querySelector('[data-pin-add]'))`, 'the add control in the freed slot');
  check('the freed slot offers the add control', addBack.ok, missed(addBack));

  const reordered = [ids[0], ids[3], ids[2], ids[4]];
  check('a slot can be moved up', await click(win, '[data-pin-row="2"] button[title="Move up"]'));
  const moved = await watch(win, pillsMatch(reordered), `the bar to follow the editor (${reordered.join()})`);
  check('the bar follows the editor order', moved.ok, missed(moved));

  const withOst = [ids[0], ids[3], ids[2], ids[4], 'OST'];
  check('a translation can be added to the free slot', await addPin(win, 'OST'));
  const added = await watch(win, pillsMatch(withOst), `the bar to end with OST (${withOst.join()})`);
  check('the added translation lands last and the bar is five again', added.ok, missed(added));
  const full = await watch(win, `Boolean(document.querySelector('[data-pin-add]')) === false`, 'the add control to go once the bar is full');
  check('with five pinned the add control is gone', full.ok, missed(full));

  check('a pill switches the translation', await click(win, '.bible-fast-version-pill[data-version-id="Darby"]'));
  const labelled = await watch(win, `(() => { const el = document.querySelector('button[title="Select Translation"]'); return el && el.innerText.includes('DBY') ? el.innerText : null; })()`, 'the dropdown to show DBY');
  check('the dropdown agrees with the pill', labelled.ok, missed(labelled));

  await click(win, 'button[aria-label="Choose fast versions"]');
  const closed = await watch(win, `Boolean(document.querySelector('[role="dialog"][aria-label="Fast versions"]')) === false`, 'the pin editor to close');
  check('the editor closes', closed.ok, missed(closed));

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
  const manage = await watch(win, `Boolean(document.querySelector('[data-manage-versions-modal]'))`, 'the Manage Translations dialog');
  check('the dialog is up', manage.ok, missed(manage));

  check('KJV offers a rename', await click(win, '[data-rename-version="KJV"]'));
  const renameOpen = await watch(win, `Boolean(document.querySelector('[data-version-name-input]'))`, "KJV's rename fields");
  check('the rename fields open', renameOpen.ok, missed(renameOpen));
  await fillInput(win, '[data-version-name-input]', 'Pulpit KJV');
  await fillInput(win, '[data-version-abbrev-input]', 'PKJ');
  await wait(150);
  check('Save is pressed', await click(win, '[data-version-save]'));
  const saved = await watch(win, `(() => { const row = document.querySelector('[data-version-row="KJV"]'); return row && row.innerText.includes('Pulpit KJV') ? row.innerText : null; })()`, 'the KJV row to show Pulpit KJV');
  check('the row shows the new name', saved.ok, missed(saved));

  const row = saved.value;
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
  const manageGone = await watch(win, `Boolean(document.querySelector('[data-manage-versions-modal]')) === false`, 'the Manage Translations dialog to close');
  check('the Manage dialog is gone before it is reopened', manageGone.ok, missed(manageGone));

  /* A half-finished rename must not come back on the next open. */
  await click(win, 'button[title="Manage and remove Bible translations"]');
  const reopened = await watch(win, `Boolean(document.querySelector('[data-manage-versions-modal]'))`, 'the Manage Translations dialog to reopen');
  check('the dialog reopens', reopened.ok, missed(reopened));
  await click(win, '[data-rename-version="ASV"]');
  const asvFields = await watch(win, `Boolean(document.querySelector('[data-version-name-input]'))`, "ASV's rename fields");
  check('ASV opens its rename fields', asvFields.ok, missed(asvFields));
  await closeManageDialog(win);
  const closedAgain = await watch(win, `Boolean(document.querySelector('[data-manage-versions-modal]')) === false`, 'the dialog to close after the half-finished rename');
  check('the dialog closes again', closedAgain.ok, missed(closedAgain));
  await click(win, 'button[title="Manage and remove Bible translations"]');
  const third = await watch(win, `(() => { const dialog = document.querySelector('[data-manage-versions-modal]'); if (!dialog) return null; return dialog.querySelector('[data-version-name-input]') ? 'edit' : 'list'; })()`, 'the dialog to reopen in list mode');
  check('reopening the dialog is not still in edit mode', third.ok && third.value === 'list', third.ok ? `came back in ${third.value} mode` : missed(third));

  /* Reset restores the file's own name. */
  await click(win, '[data-rename-version="KJV"]');
  const kjvFields = await watch(win, `Boolean(document.querySelector('[data-version-name-input]'))`, "KJV's rename fields to reopen");
  check('KJV opens its rename fields again', kjvFields.ok, missed(kjvFields));
  check('Reset is pressed', await click(win, '[data-version-reset]'));
  const reset = await watch(win, `window.BSP.bible.getVersions().then((v) => { const kjv = v.find((x) => x.id === 'KJV'); return kjv && kjv.name === 'King James Version (1769)' && kjv.isRenamed === false ? kjv : null; })`, "the KJV name to be reset");
  check('reset restores the file\'s own name', reset.ok, missed(reset));
  const resetRow = await watch(win, `(() => { const row = document.querySelector('[data-version-row="KJV"]'); return row && !row.innerText.includes('Renamed') ? row.innerText : null; })()`, 'the Renamed mark to go');
  check('the Renamed mark is gone', resetRow.ok, missed(resetRow));

  if (failures.length > 0) {
    console.log(`bible-version-pins: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('bible-version-pins: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
