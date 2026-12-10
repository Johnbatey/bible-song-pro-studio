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

/* The passage "Ps 23-24" names, in the words the panel would send for it. */
async function psalmPassage(win, versionId = 'KJV') {
  return win.webContents.executeJavaScript(`Promise.all([
    window.BSP.bible.getChapter({ versionId: ${JSON.stringify(versionId)}, book: 'Psalms', chapter: 23 }),
    window.BSP.bible.getChapter({ versionId: ${JSON.stringify(versionId)}, book: 'Psalms', chapter: 24 }),
  ]).then(([first, second]) => ({
    firstRef: first[0].reference,
    lastRef: second[second.length - 1].reference,
    name: first[0].reference + ' \u2013 ' + second[second.length - 1].reference,
    openText: first[0].text,
    nextText: second[0].text,
  }))`);
}

/* Opening a chapter crosses IPC and a fetch, so wait for its words to land. */
async function waitForBody(win, text, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let body = '';
  while (Date.now() < deadline) {
    body = await win.webContents.executeJavaScript('document.body.innerText');
    if (body.includes(text)) return body;
    await wait(150);
  }
  return body;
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

/* The panel answers a key through a state update and an effect, so the new
   value is not there the instant the key goes up. Read it until it is the
   expected one; a single look after a fixed delay is what made this check
   fail on a loaded machine. The result says what it waited for and how long. */
async function waitForValue(win, expected, timeoutMs = 5000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readInput(win);
    if (last === expected) return { ok: true, waited: Date.now() - started, last };
    await wait(100);
  }
  return { ok: false, waited: Date.now() - started, last };
}

/* The same for anything the page shows: the preview, the book list, a list
   closing. True means the condition was met; otherwise the caller reports
   what was asked, for how long, and what was there at the end. */
async function waitForTruthy(win, expression, what, timeoutMs = 5000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await win.webContents.executeJavaScript(expression).catch(() => null);
    if (last) return { ok: true, waited: Date.now() - started, last, what };
    await wait(100);
  }
  return { ok: false, waited: Date.now() - started, last, what };
}

const missed = (result, expected) =>
  `waited ${result.waited}ms for ${JSON.stringify(expected)}; last saw ${JSON.stringify(result.last)}`;

const failures = [];
const check = (name, ok, detail) => {
  if (ok) console.log(`  ok   ${name}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

/* A translation whose books are named in another language, which is what makes
   the reference box translate the name the operator typed. Ruth 1 has 22
   verses, so verse 16 is on screen while John 3 is asked for — the case where a
   wrong answer would go live unnoticed. */
const LOCALIZED_VERSION_ID = 'BIBLE_XML_TEST';
const LOCALIZED_VERSION_NAME = 'Localized Books Test';
const LOCALIZED_FIXTURE = (() => {
  const chapter = (label) => Array.from({ length: 22 }, (_, i) =>
    `        <verse number="${i + 1}">${label} ${i + 1}</verse>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<bible translation="${LOCALIZED_VERSION_NAME}">
  <book name="路得記" number="8">
    <chapter number="1">
${chapter('路得記第一章')}
    </chapter>
  </book>
  <book name="約翰福音" number="43">
    <chapter number="3">
${chapter('約翰福音第三章')}
    </chapter>
  </book>
</bible>
`;
})();

/* Pick a translation the way an operator does: the toolbar dropdown. */
async function selectTranslation(win, name) {
  return win.webContents.executeJavaScript(`(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const began = Date.now();
    const trigger = document.querySelector('button[title="Select Translation"]');
    if (!trigger) return { ok: false, reason: 'no translation dropdown' };
    trigger.click();
    /* The menu is portalled to the body, so it is every button outside a dock.
       It is rendered by a state change, so wait for its entry instead of
       sleeping 400 ms: a click that never opened it is a dropped action and is
       reported as one. */
    const openDeadline = Date.now() + 4000;
    while (Date.now() < openDeadline) {
      const items = [...document.querySelectorAll('button')].filter((b) => !b.closest('.dock-panel'));
      const matches = items.filter((b) => (b.innerText || '').includes(${JSON.stringify(name)}));
      if (matches.length) {
        matches[matches.length - 1].click();
        /* Wait for the menu to close or the trigger to take the name: one of
           the two is what the pick did, and a second of sleep only guesses. */
        const settleDeadline = Date.now() + 4000;
        while (Date.now() < settleDeadline) {
          const currentTrigger = document.querySelector('button[title="Select Translation"]');
          const label = currentTrigger ? currentTrigger.innerText : '';
          const stillOpen = [...document.querySelectorAll('button')]
            .some((b) => !b.closest('.dock-panel') && (b.innerText || '').includes(${JSON.stringify(name)}));
          if (!stillOpen || label.includes(${JSON.stringify(name)})) {
            return { ok: true, waitedMs: Date.now() - began };
          }
          await frame();
        }
        return { ok: false, reason: 'the entry for ' + ${JSON.stringify(name)} + ' was clicked but the menu stayed open' };
      }
      await frame();
    }
    return { ok: false, reason: 'the menu never listed ' + ${JSON.stringify(name)} + ' — the dropdown click did not open it' };
  })()`);
}

/* The verse the dock should send, and the one it would send by accident: verse
   16 of the chapter the panel is showing. Both come from the service, so the
   check never depends on one spelling of a translated book name. */
async function verseReferences(win, versionId) {
  return win.webContents.executeJavaScript(`Promise.all([
    window.BSP.bible.getChapter({ versionId: ${JSON.stringify(versionId)}, book: 'John', chapter: 3 }),
    window.BSP.bible.getChapter({ versionId: ${JSON.stringify(versionId)}, book: 'Ruth', chapter: 1 }),
  ]).then(([john, ruth]) => {
    const asked = john.find((v) => v.verse === 16) || {};
    const shown = ruth.find((v) => v.verse === 16) || {};
    return {
      askedRef: asked.book ? asked.book + ' 3:16' : '',
      shownRef: shown.book ? shown.book + ' 1:16' : '',
      askedText: asked.text || '',
      shownText: shown.text || '',
    };
  })`);
}

/* What went live, and the words that went with it. */
async function readLiveScene(win) {
  return win.webContents.executeJavaScript(`(() => {
    const s = window.__BSP_TEST__ && window.__BSP_TEST__.store.getState();
    const scene = s && s.display.currentScene;
    return { live: scene ? scene.name : null, text: (scene && scene.content && scene.content.text) || '' };
  })()`);
}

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

  /* Imported before the panel mounts: the panel reads the translation list once,
     on mount, so a version added afterwards would not be in its dropdown. */
  const fixturePath = path.join(os.tmpdir(), `${LOCALIZED_VERSION_ID}.xml`);
  fs.writeFileSync(fixturePath, LOCALIZED_FIXTURE, 'utf8');
  const imported = await win.webContents.executeJavaScript(
    `window.BSP.bible.importFile({ filePath: ${JSON.stringify(fixturePath)}, overwrite: true })`);
  check('a translation with translated book names imports',
    Boolean(imported && imported.ok && imported.versionId === LOCALIZED_VERSION_ID), JSON.stringify(imported));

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
  let firstAttempt = null;
  while (Date.now() < deadline && !ready) {
    await typeInto(win, 'Ecc');
    await pressKey(win, 'Space');
    const answer = await waitForValue(win, 'Ecclesiastes ', 1500);
    ready = answer.ok;
    firstAttempt = firstAttempt || answer;
  }
  if (!ready) {
    check('Bible book list loads in the panel', false, `typed "Ecc" + Space gave ${missed(firstAttempt, 'Ecclesiastes ')}`);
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
  const acceptedName = await waitForValue(win, 'Ecclesiastes ');
  check('"Ecc" + Space completes to "Ecclesiastes"', acceptedName.ok, missed(acceptedName, 'Ecclesiastes '));
  const ghostGone = await waitForTruthy(win, `document.querySelector('[data-bible-book-ghost]') === null`, 'the preview to go');
  check('the preview goes once the name is accepted', ghostGone.ok, `${ghostGone.what}: waited ${ghostGone.waited}ms, still on screen`);
  await typeText(win, '3');
  await pressKey(win, 'Space');
  const chapterDone = await waitForValue(win, 'Ecclesiastes 3:');
  check('chapter + Space opens the verse after it', chapterDone.ok, missed(chapterDone, 'Ecclesiastes 3:'));
  await typeText(win, '16');
  await pressKey(win, 'Return');
  const sent = await waitForLive(win, 'Ecclesiastes 3:16');
  check('Enter puts Ecclesiastes 3:16 on the program', sent && sent.live === 'Ecclesiastes 3:16', JSON.stringify(sent));

  /* 2. Numbered books, Tab acceptance, and compact references. */
  await typeInto(win, '1 The');
  const numbered = await readGhost(win);
  check('numbered books preview too', numbered && numbered.text === '1 Thessalonians' && numbered.faint === 'ssalonians', JSON.stringify(numbered));
  await pressKey(win, 'Space');
  const numberedAccepted = await waitForValue(win, '1 Thessalonians ');
  check('"1 The" + Space completes to "1 Thessalonians"', numberedAccepted.ok, missed(numberedAccepted, '1 Thessalonians '));

  await typeInto(win, 'rev');
  await pressKey(win, 'Tab');
  const tabbed = await waitForValue(win, 'Revelation ');
  check('Tab accepts the completion', tabbed.ok, missed(tabbed, 'Revelation '));

  await typeInto(win, 'ecc 12:13');
  const typedCompact = await readInput(win);
  await pressKey(win, 'Return');
  const compact = await waitForLive(win, 'Ecclesiastes 12:13');
  check('"ecc 12:13" + Enter still sends (abbreviation carried by the reference)',
    compact && compact.live === 'Ecclesiastes 12:13', JSON.stringify({ typedCompact, compact }));

  /* 2b. A chapter range opens where it starts and goes out as one passage,
     not as the list of search results it used to become. */
  const psalms = await psalmPassage(win);
  await typeInto(win, 'Ps 23-24');
  const shown = await waitForBody(win, psalms.openText);
  check('"Ps 23-24" opens the passage at its first chapter',
    shown.includes(psalms.openText) && !shown.includes(psalms.nextText),
    JSON.stringify({ open: shown.includes(psalms.openText), next: shown.includes(psalms.nextText) }));
  await pressKey(win, 'Return');
  const passage = await waitForLive(win, psalms.name);
  check('Enter sends both chapters as one passage', passage && passage.live === psalms.name, JSON.stringify(passage));
  const passageScene = await readLiveScene(win);
  check('with the words of both chapters in it',
    passageScene.text.includes(psalms.openText) && passageScene.text.includes(psalms.nextText),
    JSON.stringify({ text: passageScene.text.slice(0, 60) }));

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
  const taken = await waitForValue(win, `${stepped.books[1]} `);
  check('Enter takes the highlighted book', taken.ok, missed(taken, `${stepped.books[1]} `));
  const closed = await waitForTruthy(win, `document.querySelector('[data-bible-book-picker]') === null`, 'the list to close');
  check('the list closes once a book is taken', closed.ok, `${closed.what}: waited ${closed.waited}ms, still listed`);

  await typeInto(win, '1 ');
  const numbered1 = await readPicker(win);
  check('"1 " lists the numbered books in canon order',
    numbered1 && numbered1.books[0] === '1 Samuel' && numbered1.books.length === 8, JSON.stringify(numbered1));
  await pressKey(win, 'Return');
  const firstNumbered = await waitForValue(win, '1 Samuel ');
  check('Enter takes the first numbered book', firstNumbered.ok, missed(firstNumbered, '1 Samuel '));

  await typeInto(win, 'jo');
  await pressKey(win, 'Escape');
  const escaped = await waitForTruthy(win,
    `document.querySelector('[data-bible-book-picker]') === null && ${INPUT_FINDER}.value === 'jo'`,
    'the list to close and the typing to stay');
  check('Escape puts the list away and leaves the typing alone', escaped.ok,
    `waited ${escaped.waited}ms; last saw ${JSON.stringify(await readInput(win))}`);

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

  /* 6. An English reference in a translation that names its books its own way.
     "John 3:16" has to be resolved through that translation's own list, and the
     chapter the panel happens to be showing must never answer for it. */
  const picked = await selectTranslation(win, LOCALIZED_VERSION_NAME);
  check('the translated-book translation can be selected', picked.ok, picked.reason);
  const refs = await verseReferences(win, LOCALIZED_VERSION_ID);
  check('its John 3:16 and the verse 16 on screen are both readable',
    Boolean(refs.askedRef && refs.shownRef && refs.askedRef !== refs.shownRef), JSON.stringify(refs));

  await typeInto(win, 'John 3:16');
  await pressKey(win, 'Return');
  const localized = await waitForLive(win, refs.askedRef);
  check('an English reference sends the chapter it names',
    localized && localized.live === refs.askedRef, JSON.stringify({ live: localized && localized.live, asked: refs.askedRef }));
  check('and not verse 16 of the chapter on screen',
    localized && localized.live !== refs.shownRef, JSON.stringify({ live: localized && localized.live, onScreen: refs.shownRef }));
  const liveScene = await readLiveScene(win);
  check('with the words of the verse asked for',
    liveScene.text.includes(refs.askedText) && !liveScene.text.includes(refs.shownText),
    JSON.stringify({ text: liveScene.text.slice(0, 60) }));

  await clearInput(win);
  await win.webContents.executeJavaScript(
    `window.BSP.bible.deleteVersion({ versionId: ${JSON.stringify(LOCALIZED_VERSION_ID)} })`);
  fs.rmSync(fixturePath, { force: true });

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
