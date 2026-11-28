#!/usr/bin/env electron
/* =========================================================================
   verify-bible-autocomplete — typing a book name in the real app
   -------------------------------------------------------------------------
   Boots the actual main process and the actual Bible panel, then types into
   the reference box with real key events (sendInputEvent), the way an
   operator would during a service:

     "Ecc" + Space  →  "Ecclesiastes "        (book completed while typing)
     + "3" + Space  →  "Ecclesiastes 3:"      (chapter separator)
     + "16" + Enter →  Ecclesiastes 3:16 live

   It also checks that the completion does not hijack keyword searches: a
   word that is also a book name ("mark") is left exactly as typed.

   Run: npm run verify:bible-autocomplete   (needs a build in dist/)
   ========================================================================= */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

/* A throwaway profile, so the operator's own saved dock layout is neither read
   nor written by this run — a profile showing Songs instead of Bible would
   otherwise decide the outcome. */
const profile = path.join(os.tmpdir(), 'bsp-bible-autocomplete-profile');
fs.rmSync(profile, { recursive: true, force: true });
app.setPath('userData', profile);

// Booting the real main process registers the real handlers.
require('../src/electron/main.cjs');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function windowReady(timeoutMs = 60000) {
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

/* The panel's unified search box is the only input that advertises "3:16". */
const INPUT_FINDER = `([...document.querySelectorAll('input')]
  .find((el) => /3:16/.test(el.placeholder || '') && el.offsetParent !== null) || null)`;

async function focusInput(win) {
  return win.webContents.executeJavaScript(`(() => {
    const el = ${INPUT_FINDER};
    if (!el) return false;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    return document.activeElement === el;
  })()`);
}

async function clearInput(win) {
  return win.webContents.executeJavaScript(`(() => {
    const el = ${INPUT_FINDER};
    if (!el) return null;
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return el.value;
  })()`);
}

async function readInput(win) {
  return win.webContents.executeJavaScript(`(() => {
    const el = ${INPUT_FINDER};
    return el ? el.value : null;
  })()`);
}

/* The faint completion drawn over the input, and where it starts: it has to
   begin exactly where the typed text ends, or the preview reads as gibberish. */
async function readGhost(win) {
  return win.webContents.executeJavaScript(`(() => {
    const ghost = document.querySelector('[data-bible-book-ghost]');
    const input = ${INPUT_FINDER};
    if (!ghost || !input) return null;
    const faint = ghost.lastElementChild;
    const style = getComputedStyle(input);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = style.font || style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    const typedEnds = input.getBoundingClientRect().left
      + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
      + ctx.measureText(input.value).width;
    return {
      text: ghost.textContent,
      faint: faint.textContent,
      offset: Math.round(faint.getBoundingClientRect().left - typedEnds),
      colour: getComputedStyle(ghost).color,
      typedColour: style.color,
    };
  })()`);
}

async function readLive(win) {
  return win.webContents.executeJavaScript(`(() => {
    const s = window.__BSP_TEST__ && window.__BSP_TEST__.store.getState();
    if (!s) return null;
    return {
      live: (s.display.currentScene && s.display.currentScene.name) || null,
      preview: (s.display.previewScene && s.display.previewScene.name) || null,
    };
  })()`);
}

/* The list of books a prefix could still become, as the operator sees it. */
async function readPicker(win) {
  return win.webContents.executeJavaScript(`(() => {
    const list = document.querySelector('[data-bible-book-picker]');
    if (!list) return null;
    const input = ${INPUT_FINDER};
    const box = input ? input.getBoundingClientRect() : null;
    const rows = [...list.querySelectorAll('[data-bible-book]')];
    return {
      books: rows.map((el) => el.getAttribute('data-bible-book')),
      selected: rows.findIndex((el) => el.getAttribute('aria-selected') === 'true'),
      above: box ? list.getBoundingClientRect().bottom <= box.top + 1 : null,
    };
  })()`);
}

/* Sending a verse crosses IPC and may refetch a chapter, so wait for the
   program to change rather than for a fixed delay. */
async function waitForLive(win, reference, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await readLive(win);
    if (last && last.live === reference) return last;
    await wait(150);
  }
  return last;
}

async function typeText(win, text) {
  for (const ch of text) {
    const keyCode = ch === ' ' ? 'Space' : ch;
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    if (ch !== ' ') win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    else win.webContents.sendInputEvent({ type: 'char', keyCode: ' ' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    await wait(18);
  }
  await wait(120);
}

async function pressKey(win, keyCode) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
  await wait(180);
}

/** Type a reference from an empty box. */
async function typeInto(win, text) {
  await clearInput(win);
  await focusInput(win);
  await typeText(win, text);
}

const failures = [];
const check = (name, ok, detail) => {
  if (ok) console.log(`  ok   ${name}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

/* A fresh profile opens with no panels; the Bible panel is added the way an
   operator adds it, by its name in the workspace launcher. */
async function openBiblePanel(win) {
  const deadline = Date.now() + 15000;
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

async function main() {
  await app.whenReady();
  const win = await windowReady();

  const panelOpen = await openBiblePanel(win);
  if (!panelOpen) {
    check('the Bible panel opens', false, 'no reference box appeared');
    console.log('bible-autocomplete: 1 failed');
    app.exit(1);
    return;
  }
  console.log('  ok   the Bible panel opens');

  /* Book lists arrive over IPC after the panel mounts; the first Space has to
     wait for the real 66-book list, not the 11-name placeholder. */
  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline && !ready) {
    await wait(1000);
    await typeInto(win, 'Ecc');
    await pressKey(win, 'Space');
    ready = (await readInput(win)) === 'Ecclesiastes ';
  }
  if (!ready) {
    check('Bible book list loads in the panel', false, `typed "Ecc" + Space gave ${JSON.stringify(await readInput(win))}`);
    console.log('bible-autocomplete: 1 failed');
    app.exit(1);
    return;
  }
  console.log('  ok   panel has the full book list');

  /* 1. The EasyWorship workflow: book, chapter, verse — each closed by Space. */
  await typeInto(win, 'Ecc');
  check('"Ecc" is not touched until the word ends', (await readInput(win)) === 'Ecc', await readInput(win));

  const ghost = await readGhost(win);
  check('the rest of the book name is previewed while typing', ghost && ghost.text === 'Ecclesiastes', JSON.stringify(ghost));
  check('only the missing letters are drawn', ghost && ghost.faint === 'lesiastes', JSON.stringify(ghost));
  check('the preview starts where the typed text ends', ghost && Math.abs(ghost.offset) <= 2, JSON.stringify(ghost));
  check('the preview is fainter than the typed text',
    ghost && ghost.colour !== ghost.typedColour, JSON.stringify(ghost));

  await pressKey(win, 'Space');
  check('"Ecc" + Space completes to "Ecclesiastes"', (await readInput(win)) === 'Ecclesiastes ', await readInput(win));
  check('the preview goes once the name is accepted', (await readGhost(win)) === null);
  await typeText(win, '3');
  await pressKey(win, 'Space');
  check('chapter + Space opens the verse after it', (await readInput(win)) === 'Ecclesiastes 3:', await readInput(win));
  await typeText(win, '16');
  await pressKey(win, 'Return');
  const sent = await waitForLive(win, 'Ecclesiastes 3:16');
  check('Enter puts Ecclesiastes 3:16 on the program', sent && sent.live === 'Ecclesiastes 3:16', JSON.stringify(sent));

  /* 2. Numbered books, Tab acceptance, and compact references. */
  await typeInto(win, '1 The');
  const numbered = await readGhost(win);
  check('numbered books preview too', numbered && numbered.text === '1 Thessalonians' && numbered.faint === 'ssalonians', JSON.stringify(numbered));
  await pressKey(win, 'Space');
  check('"1 The" + Space completes to "1 Thessalonians"', (await readInput(win)) === '1 Thessalonians ', await readInput(win));

  await typeInto(win, 'rev');
  await pressKey(win, 'Tab');
  check('Tab accepts the completion', (await readInput(win)) === 'Revelation ', await readInput(win));

  await typeInto(win, 'ecc 12:13');
  const typedCompact = await readInput(win);
  await pressKey(win, 'Return');
  const compact = await waitForLive(win, 'Ecclesiastes 12:13');
  check('"ecc 12:13" + Enter still sends (abbreviation carried by the reference)',
    compact && compact.live === 'Ecclesiastes 12:13', JSON.stringify({ typedCompact, compact }));

  /* 3. A prefix that fits several books lists them instead of guessing. */
  await typeInto(win, 'jo');
  const jo = await readPicker(win);
  check('"jo" lists the books it could become',
    jo && ['Job', 'Joel', 'John', 'Jonah', 'Joshua'].every((book) => jo.books.includes(book)),
    JSON.stringify(jo));
  check('the list sits above the box, where the dock cannot clip it', jo && jo.above === true, JSON.stringify(jo));
  check('the first book is highlighted', jo && jo.selected === 0, JSON.stringify(jo));
  check('a multi-book prefix shows no ghost', (await readGhost(win)) === null);

  await pressKey(win, 'Down');
  const stepped = await readPicker(win);
  check('the arrow keys walk the list', stepped && stepped.selected === 1, JSON.stringify(stepped));
  await pressKey(win, 'Return');
  check('Enter takes the highlighted book', (await readInput(win)) === `${stepped.books[1]} `, await readInput(win));
  check('the list closes once a book is taken', (await readPicker(win)) === null);

  await typeInto(win, '1 ');
  const numbered1 = await readPicker(win);
  check('"1 " lists the numbered books in canon order',
    numbered1 && numbered1.books[0] === '1 Samuel' && numbered1.books.length === 8, JSON.stringify(numbered1));
  await pressKey(win, 'Return');
  check('Enter takes the first numbered book', (await readInput(win)) === '1 Samuel ', await readInput(win));

  await typeInto(win, 'jo');
  await pressKey(win, 'Escape');
  check('Escape puts the list away and leaves the typing alone',
    (await readPicker(win)) === null && (await readInput(win)) === 'jo', await readInput(win));

  /* 4. A book on its own is a place to read from, not a keyword. */
  await typeInto(win, 'ecc');
  await pressKey(win, 'Return');
  const bookOnly = await waitForLive(win, 'Ecclesiastes 1:1');
  check('"ecc" + Enter opens Ecclesiastes 1', bookOnly && bookOnly.live === 'Ecclesiastes 1:1', JSON.stringify(bookOnly));

  /* 5. Keyword search keeps its words: these are book names too. */
  /* The box trims a trailing space once it starts searching, so compare the
     word itself: what matters is that it was not rewritten to "Mark". */
  await typeInto(win, 'mark');
  await pressKey(win, 'Space');
  check('the word "mark" is left as a keyword', (await readInput(win)).trim() === 'mark', await readInput(win));
  await typeInto(win, 'grace');
  await pressKey(win, 'Space');
  check('a non-book word is left alone', (await readInput(win)).trim() === 'grace', await readInput(win));
  await typeInto(win, 'am');
  await pressKey(win, 'Space');
  check('a two-letter word is not completed', (await readInput(win)).trim() === 'am', await readInput(win));

  await clearInput(win);

  if (failures.length > 0) {
    console.log(`bible-autocomplete: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('bible-autocomplete: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
