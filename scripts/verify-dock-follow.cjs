#!/usr/bin/env electron
/* =========================================================================
   verify-dock-follow — the Bible dock follows detections only when asked
   -------------------------------------------------------------------------
   Live Scripture ranks verses from the sermon, and every detection used to
   take the Bible dock with it: while a preacher moved between paraphrases the
   dock wandered, so the verse the operator had chosen was gone by the time
   they went to click it.

   The rule now is the operator's: the Live config window's "Follow detections
   in Bible dock" switch decides. Off — the default — a detected paraphrase or
   quoted verse fills Best Match and moves nothing; the dock stays on the verse
   in focus, and only a spoken reference (or a click) takes it elsewhere. On,
   the dock follows what is detected, as it always did. The display is not
   involved either way: projection stays governed by its own switches.

   This boots the real app, opens the default layout's Bible and Live docks
   side by side, and drives real transcription events through the real
   detection path, reading the dock's position out of the Bible panel's own
   chapter label:

     - the switch ships off;
     - a quoted verse is detected but the dock does not move, and no dock sync
       is sent;
     - with the switch still off, clicking the best match and then a close
       match lands the dock on each: the chapter the verse belongs to, the row
       for that verse highlighted, and that row scrolled into view — the
       operator's own click is the part that has to keep working, so it is
       clicked here rather than assumed. The
       close match is preferred from another chapter, so the jump is visible,
       but a detection whose only neighbours sit in its own chapter is still
       clicked and held to its verse: that is the detector's ranking, not a
       dock-follow failure;
     - the display is not part of that bargain: the quoted verse reaches the
       projector while the dock stays where it was, since projection has its
       own switches and this one must not touch them;
     - a spoken reference still moves it with the switch off;
     - switched on, the next quoted verse takes the dock with it.

   Run: npm run verify:dock-follow   (builds the renderer first)

   No headless fallback: a runner without a display has not drawn a dock.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('dock-follow: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-dock-follow-'));
app.setPath('userData', profile);

require(path.join(ROOT, 'src/electron/main.cjs'));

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

/* Verbatim KJV, so the quote tier answers at the confidence the dock gate needs;
   different verses per phase, because a repeated transcript is de-duplicated
   and would never reach detection twice. */
const QUOTED_JOHN = 'For God so loved the world that he gave his only begotten Son that whosoever believeth in him should not perish but have everlasting life';
const SPOKEN_ROMANS = 'turn with me to Romans chapter eight verse twenty eight';
const QUOTED_ISAIAH = 'but they that wait upon the Lord shall renew their strength they shall mount up with wings as eagles';

/* The Bible panel's block title is its chapter label ("Psalms 117"), so the
   panel's own text is the dock's position. */
const bibleShows = (label) => `(() => {
  const input = document.querySelector('[data-bible-search]');
  if (!input) return false;
  const root = input.closest('.blk-col');
  if (!root) return false;
  return (root.innerText || '').includes(${JSON.stringify(label)});
})()`;

const bibleText = `(() => {
  const input = document.querySelector('[data-bible-search]');
  const root = input && input.closest('.blk-col');
  return root ? (root.innerText || '').slice(0, 240).replace(/\\n+/g, ' | ') : 'no bible panel';
})()`;

/* The verse the panel is sitting on, as the panel itself states it: the
   highlighted row's number, and whether that row is inside the scroller rather
   than below it. A click that only gets the chapter right is the failure this
   reads — the operator wants the verse they clicked, in front of them. */
const focusState = `(() => {
  const input = document.querySelector('[data-bible-search]');
  const root = input && input.closest('.blk-col');
  if (!root) return null;
  const lit = Array.from(root.querySelectorAll('[data-verse]')).find((el) => el.getAttribute('data-highlighted') === 'true');
  if (!lit) return null;
  let scroller = lit.parentElement;
  while (scroller && scroller.scrollHeight <= scroller.clientHeight + 2) scroller = scroller.parentElement;
  const row = lit.getBoundingClientRect();
  const view = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
  return {
    verse: Number(lit.getAttribute('data-verse')),
    inView: row.top >= view.top - 2 && row.bottom <= view.bottom + 2,
    text: (lit.innerText || '').slice(0, 32).replace(/\\n+/g, ' '),
  };
})()`;

const bodyHas = (needle) => `(document.body.innerText || '').includes(${JSON.stringify(needle)})`;
const syncCount = `(window.__bspSyncs ? window.__bspSyncs.length : -1)`;

/* A switch's row is the deepest div holding its label text and a toggle; every
   ancestor holds it too, and an ancestor's first toggle is a different setting
   — so take the shortest candidate. Reading the knob is how the test knows
   which state the row is actually in. */
const toggleRowFor = (label) => `(() => {
  const candidates = Array.from(document.querySelectorAll('div')).filter((el) =>
    (el.textContent || '').includes(${JSON.stringify(label)}) && el.querySelector('label'));
  if (!candidates.length) return null;
  candidates.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
  const knob = candidates[0].querySelector('label > div > div');
  return { left: knob.style.left || '', checked: knob.style.left === '18px' };
})()`;

const clickToggleFor = (label) => `(() => {
  const candidates = Array.from(document.querySelectorAll('div')).filter((el) =>
    (el.textContent || '').includes(${JSON.stringify(label)}) && el.querySelector('label'));
  if (!candidates.length) return false;
  candidates.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
  candidates[0].querySelector('label').click();
  return true;
})()`;

const DOCK_FOLLOW = 'Follow detections in Bible dock';
const QUOTED_PROJECT = 'Project quoted matches';

const toggleRow = toggleRowFor(DOCK_FOLLOW);

const openConfig = `(() => {
  const btn = Array.from(document.querySelectorAll('button')).find((el) => (el.textContent || '').trim() === 'Config');
  if (!btn) return false;
  btn.click();
  return true;
})()`;

const closeConfig = `(() => {
  const btn = Array.from(document.querySelectorAll('button')).find((el) => (el.textContent || '').trim() === 'Done');
  if (!btn) return false;
  btn.click();
  return true;
})()`;

const clickToggle = clickToggleFor(DOCK_FOLLOW);

/* What the projector is showing, as main retains it for the display window and
   the browser output: the scene sent through display:sendState. Reading it is
   how "the display kept working" is checked without painting a fullscreen
   output over whatever the machine is being used for. */
const displayScene = `(async () => {
  const state = await window.BSP.display.getState();
  const scene = state && state.scene;
  if (!scene) return { scene: null, outputMode: state ? state.outputMode : null };
  return {
    scene: (scene.content && scene.content.reference) || scene.name || null,
    name: scene.name || null,
    outputMode: state.outputMode || null,
  };
})()`;

/* Both match panels are Blocks under their own titles, and they can be moved
   and resized, so the title is what finds them — never a position. */
const blockByTitle = (title) => `Array.from(document.querySelectorAll('.blk')).find((el) => {
  const label = el.querySelector('.blk__title');
  return label && (label.textContent || '').trim() === ${JSON.stringify(title)};
})`;

const BEST_MATCH = 'Best Match';
const CANDIDATE_INDEX = 'Candidate Index';

const bestMatchRef = `(() => {
  const block = ${blockByTitle(BEST_MATCH)};
  const strong = block && block.querySelector('button strong');
  return strong ? (strong.textContent || '').trim() : null;
})()`;

const closeMatchRefs = `(() => {
  const block = ${blockByTitle(CANDIDATE_INDEX)};
  if (!block) return [];
  return Array.from(block.querySelectorAll('button strong')).map((el) => (el.textContent || '').trim());
})()`;

const clickBestMatch = `(() => {
  const block = ${blockByTitle(BEST_MATCH)};
  const btn = block && block.querySelector('button');
  if (!btn) return false;
  btn.click();
  return true;
})()`;

const clickCloseMatch = (ref) => `(() => {
  const block = ${blockByTitle(CANDIDATE_INDEX)};
  if (!block) return false;
  const btn = Array.from(block.querySelectorAll('button')).find((el) => {
    const strong = el.querySelector('strong');
    return strong && (strong.textContent || '').trim() === ${JSON.stringify(ref)};
  });
  if (!btn) return false;
  btn.click();
  return true;
})()`;

const lastSync = `(() => {
  const all = window.__bspSyncs || [];
  const detail = all[all.length - 1];
  return detail ? detail.book + ' ' + detail.chapter + ':' + detail.verse : null;
})()`;

/* "1 John 4:9" is a book with a space in it, so the chapter is what follows the
   last space before the numbers, and the panel's label is book and chapter. */
const parseRef = (ref) => {
  const match = /^(.*?)\s(\d+):(\d+)$/.exec(typeof ref === 'string' ? ref.trim() : '');
  return match
    ? { ref: match[0], label: `${match[1]} ${match[2]}`, verse: Number(match[3]) }
    : null;
};

const transcript = (text) => ({ type: 'transcript', text, isFinal: true });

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

  /* The panel keeps its old row highlighted until the new chapter's verses
     arrive, so "a verse is highlighted" is not yet "the verse I clicked": the
     wait is for that verse, in view, and the reading is kept for the report. */
  async function waitForVerse(target) {
    const deadline = Date.now() + 8000;
    let last = null;
    while (Date.now() < deadline) {
      last = await run(op, focusState).catch(() => null);
      if (last && last.verse === target.verse && last.inView) return last;
      await wait(200);
    }
    return last;
  }

  const chapterOf = (target) => `(() => {
    const input = document.querySelector('[data-bible-search]');
    const root = input && input.closest('.blk-col');
    return Boolean(root && (root.innerText || '').includes(${JSON.stringify(target.label)}));
  })()`;

  /* A fresh profile opens on the welcome canvas; this is the chip an operator
     presses for the shipped arrangement. */
  await run(op, `(() => {
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (restore) { restore.click(); return true; }
    return false;
  })()`);
  await wait(1200);

  const tabs = await run(op, `Array.from(document.querySelectorAll('.dv-tab')).map((el) => (el.textContent || '').trim())`);
  check(
    'the default layout draws the Bible and Live docks',
    Boolean(tabs && tabs.some((t) => /Bible/.test(t)) && tabs.some((t) => /Live/.test(t))),
    JSON.stringify(tabs),
  );

  /* Record what the panel sends, so "the dock stayed put" can say whether it
     stayed because nothing was sent or in spite of a sync. */
  await run(op, `(() => {
    window.__bspSyncs = [];
    window.addEventListener('bsp:sync-bible', (event) => window.__bspSyncs.push(event.detail));
    return true;
  })()`);

  const ready = await until(() => run(op, `(() => {
    const input = document.querySelector('[data-bible-search]');
    return Boolean(input && input.offsetParent !== null);
  })()`), 25000, 200);
  if (!ready) throw new Error('the Bible panel never drew');
  check('the Bible panel is on screen', Boolean(ready));

  /* A known dock position to defend — the same event an operator click sends
     once a verse is taken. */
  await run(op, `window.dispatchEvent(new CustomEvent('bsp:sync-bible', {
    detail: { book: 'Psalms', chapter: 117, verse: 1, version: 'KJV' },
  }))`);
  const parked = await until(() => run(op, bibleShows('Psalms 117')), 12000, 200);
  check('the dock can be parked on Psalms 117', Boolean(parked), await run(op, bibleText));
  if (!parked) throw new Error('could not establish a starting chapter');
  const parkedSyncs = await run(op, syncCount);

  const opened = await run(op, openConfig);
  await wait(400);
  const row = await until(() => run(op, toggleRow), 10000, 150);
  check('the Live config window shows the dock-follow switch', Boolean(opened && row), row ? `knob at ${row.left}` : 'row not found');
  check('the switch ships off', Boolean(row && row.checked === false), row ? `knob at ${row.left}` : 'no reading');

  /* The display half of the promise needs the display to have something to
     follow: quoted projection is off in a fresh profile, so it is switched on
     here, as an operator would, and the dock-follow switch is left alone. */
  const quotedRow = await run(op, toggleRowFor(QUOTED_PROJECT));
  if (quotedRow && !quotedRow.checked) await run(op, clickToggleFor(QUOTED_PROJECT));
  const quotedAfter = await run(op, toggleRowFor(QUOTED_PROJECT));
  check(
    'quoted projection is on, so the display has something to follow',
    Boolean(quotedAfter && quotedAfter.checked),
    quotedAfter ? `knob at ${quotedAfter.left}` : 'row not found',
  );
  await run(op, closeConfig);
  await wait(300);

  /* Off: a quoted verse is detected into Best Match and the dock stays put. */
  op.webContents.send('stt:event', transcript(QUOTED_JOHN));
  await wait(4000);
  const detectedJohn = await run(op, bodyHas('John 3:16'));
  check('a quoted verse reaches Best Match', Boolean(detectedJohn));
  check('the dock stays put with the switch off', Boolean(await run(op, bibleShows('Psalms 117'))), await run(op, bibleText));
  const afterPassive = await run(op, syncCount);
  check(
    'no dock sync is sent with the switch off',
    afterPassive === parkedSyncs,
    `${afterPassive} sync(s), was ${parkedSyncs}`,
  );

  /* The other half of the promise, and the one an operator would notice first:
     the dock is the only thing this switch holds back. The same detection that
     left the dock alone has to reach the projector. */
  const projected = await until(async () => {
    const state = await run(op, displayScene).catch(() => null);
    const shown = state && (state.scene || state.name || '');
    return shown && String(shown).includes('John 3:16') ? state : null;
  }, 8000, 250);
  check(
    'the display follows the detection while the dock stays put',
    Boolean(projected),
    projected
      ? `display ${projected.scene || projected.name}${projected.outputMode ? ` (${projected.outputMode})` : ''}, dock still ${await run(op, bibleShows('Psalms 117')) ? 'Psalms 117' : 'moved'}`
      : 'the projector never took John 3:16',
  );

  /* Off: the operator's own click is the part that has to keep working. The
     references are read off the panels, so the click lands on what an operator
     would see, and the dock's own sync event has to name the verse clicked. */
  const bestRef = await run(op, bestMatchRef);
  const bestTarget = parseRef(bestRef);
  const clickedBest = bestTarget ? await run(op, clickBestMatch) : false;
  const focusBest = bestTarget ? await waitForVerse(bestTarget) : null;
  const bestSync = await run(op, lastSync);
  const bestChapter = bestTarget ? await run(op, chapterOf(bestTarget)) : false;
  check(
    'clicking the best match lands the dock on that verse with the switch off',
    Boolean(
      bestTarget &&
        clickedBest &&
        bestSync === bestRef &&
        bestChapter &&
        focusBest &&
        focusBest.verse === bestTarget.verse &&
        focusBest.inView,
    ),
    `${bestRef || 'no best match'} -> ${bestTarget ? bestTarget.label : '?'}, verse ${focusBest ? focusBest.verse : 'none'}${focusBest && focusBest.inView ? ', on screen' : ', off screen'}`,
  );

  const closeRefs = (await run(op, closeMatchRefs)) || [];
  const candidates = closeRefs.map(parseRef).filter(Boolean);
  const elsewhere = candidates.filter((ref) => ref.label !== (bestTarget && bestTarget.label));
  /* A psalm's neighbours are the verses around it, so a detection can rank its
     whole candidate list inside the chapter Best Match already picked. That is
     still a verse an operator can click, and the sync event carries the verse
     number, so it is clicked and checked the same way — only the visible jump
     is smaller, and the detail line says so. What must not happen is an empty
     candidate list turning the step red: no close match was offered, which
     this reports without failing, since whether the detector ranks anyone else
     is not the dock-follow rule. */
  const closeTarget = elsewhere[0] || candidates[0] || null;
  const sharedChapter = Boolean(closeTarget && bestTarget && closeTarget.label === bestTarget.label);
  if (!closeTarget) {
    console.log('  info the candidate index offered no close match, so only the best match was clicked');
  } else {
    const clickedClose = await run(op, clickCloseMatch(closeTarget.ref));
    const focusClose = await waitForVerse(closeTarget);
    const closeSync = await run(op, lastSync);
    const closeChapter = await run(op, chapterOf(closeTarget));
    check(
      'clicking a close match lands the dock on that verse with the switch off',
      Boolean(
        clickedClose &&
          closeSync === closeTarget.ref &&
          closeChapter &&
          focusClose &&
          focusClose.verse === closeTarget.verse &&
          focusClose.inView,
      ),
      `${closeTarget.ref}${sharedChapter ? ' (same chapter as the best match)' : ''} -> ${closeTarget.label}, verse ${focusClose ? focusClose.verse : 'none'}${focusClose && focusClose.inView ? ', on screen' : ', off screen'}; offered ${candidates.map((ref) => ref.ref).join(', ')}`,
    );
  }

  /* Off: a spoken reference is the exception and still follows. */
  op.webContents.send('stt:event', transcript(SPOKEN_ROMANS));
  await wait(4000);
  const atRomans = await until(() => run(op, bibleShows('Romans 8')), 8000, 200);
  check('a spoken reference still moves the dock with the switch off', Boolean(atRomans), await run(op, bibleText));

  /* On: a quoted verse takes the dock with it, on its own. */
  await run(op, openConfig);
  await wait(400);
  const clicked = await run(op, clickToggle);
  await wait(600);
  const onRow = await run(op, toggleRow);
  check('the dock-follow switch turns on', Boolean(clicked && onRow && onRow.checked), onRow ? `knob at ${onRow.left}` : 'no reading');
  await run(op, closeConfig);
  await wait(2500);
  check(
    'switching it on takes the dock to the current best match',
    Boolean(await run(op, bibleShows('Romans 8'))),
    await run(op, bibleText),
  );

  op.webContents.send('stt:event', transcript(QUOTED_ISAIAH));
  await wait(4500);
  check('the next quoted verse reaches Best Match', Boolean(await run(op, bodyHas('Isaiah 40:31'))));
  const atIsaiah = await until(() => run(op, bibleShows('Isaiah 40')), 8000, 200);
  check('the dock follows the detection with the switch on', Boolean(atIsaiah), await run(op, bibleText));

  const syncs = await run(op, `(window.__bspSyncs || []).map((d) => d.book + ' ' + d.chapter + ':' + d.verse).join(', ')`);
  console.log(`  info dock syncs sent: ${syncs}`);

  if (failures.length > 0) {
    console.log(`dock-follow: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('dock-follow: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
