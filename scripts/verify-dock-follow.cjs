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
   detection path. What it holds to:

     - the switch ships off;
     - a quoted verse is detected but the dock does not move, and no dock sync
       is sent;
     - the display is not part of that bargain: the quoted verse reaches the
       projector while the dock stays where it was, since projection has its
       own switches and this one must not touch them;
     - with the switch still off, clicking the best match and then a close
       match lands the dock on each — that chapter, that verse's row
       highlighted, and that row scrolled into view. The operator's own click
       is the part that has to keep working, so it is clicked here rather than
       assumed. A close match in another chapter is preferred so the jump is
       visible, but a detection whose only neighbours sit in its own chapter is
       still clicked and held to its verse: that is the detector's ranking, not
       a dock-follow failure;
     - a spoken reference still moves it with the switch off;
     - switched on from a dock parked away from the match — a close match
       clicked while the switch was still off — the dock comes back to the
       current best match, chapter and verse;
     - and from there the next quoted verse takes the dock with it;
     - and both ways across a popout: a click in a popped-out Live dock moves
       the Bible panel here, and a click in the Live dock here moves a Bible
       panel that was popped out into a window of its own. The dock move is a
       window event, so neither works without the relay between windows — and
       when a dock is popped out its panel is closed in this window, which is
       what leaves the click nowhere else to land;
     - and the same for songs, which had the same leak: a Queue click takes the
       Songs panel with it, so a popped-out Queue has to move the Songs panel
       here, and a popped-out Songs panel has to follow a click made here.

   Run: npm run verify:dock-follow   (builds the renderer first)

   No headless fallback: a runner without a display has not drawn a dock.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');

if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) {
  console.error('dock-follow: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-dock-follow-'));
app.setPath('userData', profile);

/* Two songs in the library before the app opens, because the song half of this
   needs a Queue item it can click and a panel that can be parked elsewhere
   first. They go in through the profile's own saved state — the file the real
   store loads — rather than through a fake bridge, so everything after this is
   the shipped code path. */
const SEED_SING = 'seed-amazing-grace';
const SEED_OTHER = 'seed-how-great';
fs.writeFileSync(
  path.join(profile, 'app-state.json'),
  JSON.stringify({
    state: {
      songs: [
        {
          id: SEED_SING,
          title: 'Amazing Grace (seed)',
          artist: 'John Newton',
          key: 'G',
          slides: [{ id: 'seed-ag-1', label: 'Verse 1', text: 'Amazing grace how sweet the sound\nThat saved a wretch like me' }],
          categories: ['Seed'],
        },
        {
          id: SEED_OTHER,
          title: 'How Great Thou Art (seed)',
          artist: 'Carl Boberg',
          key: 'Bb',
          slides: [{ id: 'seed-hg-1', label: 'Verse 1', text: 'O Lord my God when I in awesome wonder\nConsider all the worlds Thy hands have made' }],
          categories: ['Seed'],
        },
      ],
    },
    version: 3,
  }),
  'utf8',
);

require(path.join(ROOT, 'src/electron/main.cjs'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];

function check(name, ok, detail) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(name);
}

/** Re-reads until the page answers with something, so a wait is a state, not a sleep. */
async function until(read, timeoutMs, everyMs = 200) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read().catch(() => null);
    if (value) return value;
    await wait(everyMs);
  }
  return null;
}

const read = (win, script) => win.webContents.executeJavaScript(script);

/* Verbatim KJV, so the quote tier answers at the confidence the dock gate needs;
   different verses per phase, because a repeated transcript is de-duplicated
   and would never reach detection twice. */
const QUOTED_JOHN = 'For God so loved the world that he gave his only begotten Son that whosoever believeth in him should not perish but have everlasting life';
const SPOKEN_ROMANS = 'turn with me to Romans chapter eight verse twenty eight';
const QUOTED_ROMANS = 'And we know that all things work together for good to them that love God to them who are the called according to his purpose';
const QUOTED_ISAIAH = 'but they that wait upon the Lord shall renew their strength they shall mount up with wings as eagles';

const DOCK_FOLLOW = 'Follow detections in Bible dock';
const QUOTED_PROJECT = 'Project quoted matches';
const BEST_MATCH = 'Best Match';
/* The Bible-mode match column, which the operator calls Close Match. */
const CANDIDATE_INDEX = 'Close Match';
const QUEUE = 'Queue';

/* The Bible panel is found by its own search box, and its block title is the
   chapter label ("Psalms 117"), so the panel's text is the dock's position.
   Every probe below starts from this one expression. */
const BIBLE_PANEL = `(() => {
  const input = document.querySelector('[data-bible-search]');
  return (input && input.closest('.blk-col')) || null;
})()`;

const bibleShows = (label) => `(() => {
  const root = ${BIBLE_PANEL};
  return Boolean(root && (root.innerText || '').includes(${JSON.stringify(label)}));
})()`;

const bibleText = `(() => {
  const root = ${BIBLE_PANEL};
  return root ? (root.innerText || '').slice(0, 240).replace(/\\n+/g, ' | ') : 'no bible panel';
})()`;

const bibleDrawn = `(() => {
  const root = ${BIBLE_PANEL};
  return Boolean(root && root.offsetParent !== null);
})()`;

/* The verse the panel is sitting on, as the panel itself states it: the
   highlighted row's number, and whether that row is inside the scroller rather
   than below it. A click that only gets the chapter right is the failure this
   reads — the operator wants the verse they clicked, in front of them. */
const focusState = `(() => {
  const root = ${BIBLE_PANEL};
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
  };
})()`;

const bodyHas = (needle) => `(document.body.innerText || '').includes(${JSON.stringify(needle)})`;

/* A switch's row is the deepest div holding its label text and a toggle; every
   ancestor holds it too, and an ancestor's first toggle is a different setting
   — so take the shortest candidate. Reading the knob is how the test knows
   which state the row is actually in. */
const toggleRowElement = (label) => `(Array.from(document.querySelectorAll('div'))
  .filter((el) => (el.textContent || '').includes(${JSON.stringify(label)}) && el.querySelector('label'))
  .sort((a, b) => (a.textContent || '').length - (b.textContent || '').length)[0] || null)`;

const toggleRowFor = (label) => `(() => {
  const row = ${toggleRowElement(label)};
  const knob = row && row.querySelector('label > div > div');
  return knob ? { left: knob.style.left || '', checked: knob.style.left === '18px' } : null;
})()`;

const clickToggleFor = (label) => `(() => {
  const row = ${toggleRowElement(label)};
  const toggle = row && row.querySelector('label');
  if (!toggle) return false;
  toggle.click();
  return true;
})()`;

const clickButton = (text) => `(() => {
  const button = Array.from(document.querySelectorAll('button')).find((el) => (el.textContent || '').trim() === ${JSON.stringify(text)});
  if (!button) return false;
  button.click();
  return true;
})()`;

const openConfig = clickButton('Config');
const closeConfig = clickButton('Done');

/* Both match panels are Blocks under their own titles, and they can be moved
   and resized, so the title is what finds them — never a position. */
const blockByTitle = (title) => `Array.from(document.querySelectorAll('.blk')).find((el) => {
  const label = el.querySelector('.blk__title');
  return label && (label.textContent || '').trim() === ${JSON.stringify(title)};
})`;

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
  const card = block && block.querySelector('button');
  if (!card) return false;
  card.click();
  return true;
})()`;

const clickCloseMatch = (reference) => `(() => {
  const block = ${blockByTitle(CANDIDATE_INDEX)};
  if (!block) return false;
  const card = Array.from(block.querySelectorAll('button')).find((el) => {
    const strong = el.querySelector('strong');
    return strong && (strong.textContent || '').trim() === ${JSON.stringify(reference)};
  });
  if (!card) return false;
  card.click();
  return true;
})()`;

/* A song's row is where the Songs panel says which song it is on, and it says
   it in attributes rather than in its highlight colour — the same bargain the
   Bible rows make. */
const songRowElement = (id) => `(() => Array.from(document.querySelectorAll('[data-song-id]'))
  .find((el) => el.getAttribute('data-song-id') === ${JSON.stringify(id)}) || null)()`;

const songsSelected = `(() => Array.from(document.querySelectorAll('[data-song-id]'))
  .filter((el) => el.getAttribute('data-selected') === 'true')
  .map((el) => el.getAttribute('data-song-id')))()`;

const songsDrawn = `document.querySelectorAll('[data-song-id]').length`;

const clickSongRow = (id) => `(() => {
  const row = ${songRowElement(id)};
  if (!row) return false;
  row.click();
  return true;
})()`;

/* The drag a Songs row starts is the one the Queue accepts: its own handler
   fills a real DataTransfer with the item it would carry, so the queue entry is
   the app's, not a shape written here. The handle is kept on the page because
   the drop happens after the Queue tab has been brought to the front. */
const startSongDrag = (id) => `(() => {
  const row = ${songRowElement(id)};
  if (!row) return null;
  const data = new DataTransfer();
  window.__bspSongDrag = data;
  row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: data }));
  return data.getData('application/bsp-queue-item') || null;
})()`;

/* The Queue panel draws no block title — its header is tools only — so it is
   found by the one button only it has, and its rows by the attribute they
   carry. The panel is the outer block, whatever it is titled. */
const QUEUE_PANEL = `(() => {
  const button = Array.from(document.querySelectorAll('.blk button'))
    .find((el) => (el.getAttribute('title') || '') === 'Service Setlists & Schedules');
  return button ? button.closest('.blk') : null;
})()`;

const queueRows = `Array.from(document.querySelectorAll('[data-queue-row]'))`;

const queueDropArea = `(() => {
  const block = ${QUEUE_PANEL};
  if (!block) return null;
  return Array.from(block.querySelectorAll('div')).find((el) =>
    (el.style.borderStyle || '').includes('dashed') || (el.style.border || '').includes('dashed')) || null;
})()`;

/* The carry is a string, so the same item can be dropped in whichever window
   is showing a Queue — the one that made it or a popped-out one, which starts
   empty because the queue is that window's own state. */
const dropSongInto = (json) => `(() => {
  const target = ${queueDropArea};
  if (!target) return false;
  const data = new DataTransfer();
  data.setData('application/bsp-queue-item', ${JSON.stringify(json)});
  target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
  target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  return true;
})()`;

/* A queue row is taken by pressing it — the row's own pointer handler projects
   the item and, with it, asks the Songs panel to show the song. The target is
   the deepest element holding the reference that is not inside a button, so the
   press is the one an operator makes on the row rather than on a control. */
const clickQueueRow = (needle) => `(() => {
  const row = ${queueRows}.find((el) => (el.textContent || '').includes(${JSON.stringify(needle)}));
  if (!row) return false;
  row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  return true;
})()`;

const queueHas = (needle) => `${queueRows}.some((el) => (el.textContent || '').includes(${JSON.stringify(needle)}))`;

const queueDrawn = `Boolean(${QUEUE_PANEL})`;

/* A branch that is tabbed behind another dock is in the layout and nowhere on
   screen, so its panel is not drawn until its tab is taken. The press goes to
   the tab's own element (`.dock-tab`, inside dockview's wrapper): the handler
   that activates the panel lives on it, and an event dispatched on the wrapper
   above it never reaches that handler. */
const activateDock = (title) => `(() => {
  const tab = Array.from(document.querySelectorAll('.dock-tab, .dv-tab'))
    .find((el) => (el.textContent || '').trim() === ${JSON.stringify(title)});
  if (!tab) return false;
  tab.click();
  return true;
})()`;

/* Escape with nothing in focus clears the program, which is what makes a queue
   row pressable a second time: a row already on air is taken down, not sent. */
const clearProgram = `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`;

/* Every dock sync the panel has sent, in order. */
const SYNC_LOG = `(window.__bspSyncs || [])`;
const SONG_SYNC_LOG = `(window.__bspSongSyncs || [])`;

/* What the projector is showing, as main retains it for the display window and
   the browser output: the scene sent through display:sendState. Reading it is
   how "the display kept working" is checked without painting a fullscreen
   output over whatever the machine is being used for. */
const displayScene = `(async () => {
  const state = await window.BSP.display.getState();
  const scene = state && state.scene;
  return {
    scene: scene ? (scene.content && scene.content.reference) || scene.name || null : null,
    outputMode: (state && state.outputMode) || null,
  };
})()`;

/* "1 John 4:9" is a book with a space in it, so the chapter is what follows the
   last space before the numbers, and the panel's label is book and chapter. */
function parseRef(reference) {
  const match = /^(.*?)\s(\d+):(\d+)$/.exec(typeof reference === 'string' ? reference.trim() : '');
  return match ? { ref: match[0], label: `${match[1]} ${match[2]}`, verse: Number(match[3]) } : null;
}

const syncRef = (detail) => (detail ? `${detail.book} ${detail.chapter}:${detail.verse}` : null);

async function main() {
  const op = await until(async () => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isLoading()) continue;
      if (!/index\.html/.test(win.webContents.getURL())) continue;
      if (await read(win, '!!(window.BSP && window.BSP.bible)').catch(() => false)) return win;
    }
    return null;
  }, 90000, 300);
  if (!op) throw new Error('the operator window never exposed the bridge');

  /** Sends a transcript and waits for the panel to show the result detection produces. */
  async function detect(text, expect) {
    /* Two windows, because a quoted verse is a guess and the wall shows it
       only once the next window agrees. The live path asks every 2 s, and its
       rolling window grows by a word or two, so the second look is the same
       words with one more after them rather than an identical repeat, which
       the panel drops as a duplicate. */
    op.webContents.send('stt:event', { type: 'transcript', text, isFinal: true });
    /* The second window has to arrive after the first look has been answered.
       Two transcripts in one tick are one look: the panel starts the newer
       detection and drops the older result. */
    await wait(400);
    op.webContents.send('stt:event', { type: 'transcript', text: `${text}.`, isFinal: true });
    return until(() => read(op, expect), 20000, 250);
  }

  /* The panel keeps its old row highlighted until the new chapter's verses
     arrive, so "a verse is highlighted" is not yet "the verse I clicked": the
     wait is for that verse, in view, and the last reading is kept for the
     report when it never comes. */
  async function landOn(target) {
    const settled = await until(async () => {
      const focus = await read(op, focusState).catch(() => null);
      return focus && focus.verse === target.verse && focus.inView ? focus : null;
    }, 8000, 200);
    return settled || read(op, focusState).catch(() => null);
  }

  /** Turns a config switch on if it is off, and returns its reading once it is. */
  async function enable(label) {
    const before = await read(op, toggleRowFor(label));
    if (!before) return null;
    if (!before.checked) await read(op, clickToggleFor(label));
    return until(async () => {
      const reading = await read(op, toggleRowFor(label));
      return reading && reading.checked ? reading : null;
    }, 5000, 150);
  }

  const describeLanding = (target, focus) =>
    `${target} -> ${focus && focus.verse != null ? `verse ${focus.verse}` : 'no verse'}${focus && focus.inView ? ', on screen' : ', off screen'}`;

  /* A fresh profile opens on the welcome canvas; this is the chip an operator
     presses for the shipped arrangement.

     The chip is a render, so wait for it before pressing it, and require the
     press to land. Before this, a click sent while the page was still drawing
     hit nothing, and the check then spent 15 s waiting for docks nobody had
     asked for and reported `null` — a dropped action dressed as a missing
     layout. */
  const tabsDrawn = () => read(op, `(() => {
    const found = Array.from(document.querySelectorAll('.dv-tab')).map((el) => (el.textContent || '').trim());
    return found.length > 1 ? found : null;
  })()`);

  const already = await until(tabsDrawn, 3000);
  let pressed = 'the layout was already up';
  if (!already) {
    const chip = await until(() => read(op, `(() => {
      const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
      if (!restore) return null;
      restore.click();
      return 'pressed';
    })()`), 20000);
    pressed = chip ? 'pressed the default-layout chip' : 'the default-layout chip never appeared';
  }

  /* A hang guard, not a claim about speed: the shipped layout builds the Bible
     panel behind the docks, and 15 s was reached in a chain run with the rest of
     the suite on the machine. The check's claim is that the docks draw at all. */
  const tabs = already || await until(tabsDrawn, 60000);
  const lastTabs = tabs || await read(op, `Array.from(document.querySelectorAll('.dv-tab')).map((el) => (el.textContent || '').trim())`).catch(() => null);
  check(
    'the default layout draws the Bible and Live docks',
    Boolean(tabs && tabs.some((tab) => /Bible/.test(tab)) && tabs.some((tab) => /Live/.test(tab))),
    tabs ? JSON.stringify(tabs) : `waited 60000 ms (limit) for the docks after ${pressed}; last saw ${JSON.stringify(lastTabs)}`,
  );

  /* Record what the panel sends, so "the dock stayed put" can say whether it
     stayed because nothing was sent or in spite of a sync. */
  await read(op, `(() => {
    window.__bspSyncs = [];
    window.__bspSongSyncs = [];
    window.addEventListener('bsp:sync-bible', (event) => window.__bspSyncs.push(event.detail));
    window.addEventListener('bsp:sync-song', (event) => window.__bspSongSyncs.push(event.detail));
    return true;
  })()`);

  const drawn = await until(() => read(op, bibleDrawn), 25000);
  if (!drawn) throw new Error('the Bible panel never drew');
  check('the Bible panel is on screen', drawn);

  /* A known dock position to defend — the same event an operator click sends
     once a verse is taken. */
  await read(op, `window.dispatchEvent(new CustomEvent('bsp:sync-bible', {
    detail: { book: 'Psalms', chapter: 117, verse: 1, version: 'KJV' },
  }))`);
  const parked = await until(() => read(op, bibleShows('Psalms 117')), 12000);
  check('the dock can be parked on Psalms 117', Boolean(parked), await read(op, bibleText));
  if (!parked) throw new Error('could not establish a starting chapter');
  const parkedSyncs = (await read(op, SYNC_LOG)).length;

  const opened = await read(op, openConfig);
  const row = await until(() => read(op, toggleRowFor(DOCK_FOLLOW)), 10000, 150);
  check('the Live config window shows the dock-follow switch', Boolean(opened && row), row ? `knob at ${row.left}` : 'row not found');
  check('the switch ships off', Boolean(row && row.checked === false), row ? `knob at ${row.left}` : 'no reading');

  /* The display half of the promise needs the display to have something to
     follow: quoted projection is off in a fresh profile, so it is switched on
     here, as an operator would, and the dock-follow switch is left alone. */
  const quotedOn = await enable(QUOTED_PROJECT);
  check(
    'quoted projection is on, so the display has something to follow',
    Boolean(quotedOn),
    quotedOn ? `knob at ${quotedOn.left}` : 'row not found or did not turn on',
  );
  await read(op, closeConfig);

  /* Off: a quoted verse is detected into Best Match and the dock stays put. */
  const detectedJohn = await detect(QUOTED_JOHN, bodyHas('John 3:16'));
  check('a quoted verse reaches Best Match', Boolean(detectedJohn));
  const dockHeld = Boolean(await read(op, bibleShows('Psalms 117')));
  check('the dock stays put with the switch off', dockHeld, await read(op, bibleText));
  const afterPassive = (await read(op, SYNC_LOG)).length;
  check(
    'no dock sync is sent with the switch off',
    afterPassive === parkedSyncs,
    `${afterPassive} sync(s), was ${parkedSyncs}`,
  );

  /* The other half of the promise, and the one an operator would notice first:
     the dock is the only thing this switch holds back. The same detection that
     left the dock alone has to reach the projector. */
  const projected = await until(async () => {
    const state = await read(op, displayScene).catch(() => null);
    return state && state.scene && state.scene.includes('John 3:16') ? state : null;
  }, 8000, 250);
  check(
    'the display follows the detection while the dock stays put',
    Boolean(projected),
    projected
      ? `display ${projected.scene}${projected.outputMode ? ` (${projected.outputMode})` : ''}, dock still ${dockHeld ? 'Psalms 117' : 'moved'}`
      : 'the projector never took John 3:16',
  );

  /* Off: the operator's own click is the part that has to keep working. The
     references are read off the panels, so the click lands on what an operator
     would see, and the dock's own sync event has to name the verse clicked. */
  const bestRef = await read(op, bestMatchRef);
  const bestTarget = parseRef(bestRef);
  const clickedBest = bestTarget ? await read(op, clickBestMatch) : false;
  const focusBest = bestTarget ? await landOn(bestTarget) : null;
  const bestSyncs = await read(op, SYNC_LOG);
  check(
    'clicking the best match lands the dock on that verse with the switch off',
    Boolean(
      bestTarget &&
        clickedBest &&
        syncRef(bestSyncs[bestSyncs.length - 1]) === bestRef &&
        Boolean(await read(op, bibleShows(bestTarget.label))) &&
        focusBest &&
        focusBest.verse === bestTarget.verse &&
        focusBest.inView,
    ),
    `${describeLanding(bestRef || 'no best match', focusBest)} in ${bestTarget ? bestTarget.label : '?'}`,
  );

  const candidates = (await read(op, closeMatchRefs)).map(parseRef).filter(Boolean);
  /* A psalm's neighbours are the verses around it, so a detection can rank its
     whole candidate list inside the chapter Best Match already picked. That is
     still a verse an operator can click, and the sync event carries the verse
     number, so it is clicked and checked the same way — only the visible jump
     is smaller, and the detail line says so. What must not happen is an empty
     candidate list turning the step red: no close match was offered, which
     this reports without failing, since whether the detector ranks anyone else
     is not the dock-follow rule. */
  const closeTarget =
    candidates.find((ref) => ref.label !== (bestTarget && bestTarget.label)) || candidates[0] || null;

  if (!closeTarget) {
    console.log('  info the candidate index offered no close match, so only the best match was clicked');
  } else {
    const clickedClose = await read(op, clickCloseMatch(closeTarget.ref));
    const focusClose = await landOn(closeTarget);
    const closeSyncs = await read(op, SYNC_LOG);
    const sameChapter = Boolean(bestTarget && closeTarget.label === bestTarget.label);
    check(
      'clicking a close match lands the dock on that verse with the switch off',
      Boolean(
        clickedClose &&
          syncRef(closeSyncs[closeSyncs.length - 1]) === closeTarget.ref &&
          Boolean(await read(op, bibleShows(closeTarget.label))) &&
          focusClose &&
          focusClose.verse === closeTarget.verse &&
          focusClose.inView,
      ),
      `${describeLanding(closeTarget.ref, focusClose)} in ${closeTarget.label}${sameChapter ? ' (same chapter as the best match)' : ''}; offered ${candidates.map((ref) => ref.ref).join(', ')}`,
    );
  }

  /* Off: a spoken reference is the exception and still follows. */
  const atRomans = await detect(SPOKEN_ROMANS, bibleShows('Romans 8'));
  check('a spoken reference still moves the dock with the switch off', Boolean(atRomans), await read(op, bibleText));

  /* The same chapter quoted, so the match panels rank Romans 8:28 a second time
     and offer its neighbours — and, with the switch off, leave the dock on
     Romans 8 where the spoken reference put it. A direct citation ranks only
     the verse itself, which leaves nothing to click away to. */
  const quotedRomans = await detect(QUOTED_ROMANS, bodyHas('Romans 8:28'));
  check(
    'a quoted Romans verse is detected while the dock stays on Romans 8',
    Boolean(quotedRomans) && Boolean(await read(op, bibleShows('Romans 8'))),
    await read(op, bibleText),
  );

  /* Before the switch is turned on, the dock has to be somewhere else, or
     "switching it on takes the dock to the current best match" cannot fail: it
     is already there from the spoken reference. A close match is clicked for
     that — an operator's move, with the switch still off — and the best match
     is read off the panel, so the target is whatever is actually on screen
     rather than a reference hard-coded here. */
  const bestAtToggle = parseRef(await read(op, bestMatchRef));
  if (!bestAtToggle) throw new Error('the panel is showing no best match for the dock to come back to');
  const neighbours = (await read(op, closeMatchRefs)).map(parseRef).filter(Boolean);
  const detour = neighbours.find((ref) => ref.label !== bestAtToggle.label) || neighbours[0] || null;
  let detourHow;
  if (detour) {
    const clickedDetour = await read(op, clickCloseMatch(detour.ref));
    detourHow = `${clickedDetour ? 'clicked' : 'could not click'} ${detour.ref}`;
  } else {
    await read(op, `window.dispatchEvent(new CustomEvent('bsp:sync-bible', {
      detail: { book: 'Psalms', chapter: 119, verse: 1, version: 'KJV' },
    }))`);
    detourHow = 'no close match offered, so parked on Psalms 119';
  }

  /* Away means the chapter changed — or, when every neighbour sits in the same
     chapter, that the panel's focus moved to another verse. */
  const offBest = Boolean(
    await until(async () => {
      if (!(await read(op, bibleShows(bestAtToggle.label)))) return true;
      const focus = await read(op, focusState).catch(() => null);
      return Boolean(focus && focus.verse !== bestAtToggle.verse);
    }, 8000),
  );
  check(
    'the dock is away from the current best match before the switch is turned on',
    offBest,
    `${detourHow}; ${offBest ? 'dock moved off' : 'dock still on'} ${bestAtToggle.ref}`,
  );
  if (!offBest) throw new Error(`the dock never left ${bestAtToggle.ref}, so the switch could not be shown to bring it back`);

  /* On: a quoted verse takes the dock with it, on its own. */
  await read(op, openConfig);
  await until(() => read(op, toggleRowFor(DOCK_FOLLOW)), 10000, 150);
  const dockFollowOn = await enable(DOCK_FOLLOW);
  check(
    'the dock-follow switch turns on',
    Boolean(dockFollowOn),
    dockFollowOn ? `knob at ${dockFollowOn.left}` : 'row not found or did not turn on',
  );
  await read(op, closeConfig);
  const backOnBest = await until(async () => {
    if (!(await read(op, bibleShows(bestAtToggle.label)))) return null;
    const focus = await read(op, focusState).catch(() => null);
    return focus && focus.verse === bestAtToggle.verse ? focus : null;
  }, 8000);
  check(
    'switching it on takes the dock to the current best match',
    Boolean(backOnBest),
    backOnBest
      ? `${bestAtToggle.ref}, dock on ${bestAtToggle.label}, verse ${backOnBest.verse}`
      : `${bestAtToggle.ref} not reached; ${await read(op, bibleText)}`,
  );

  const detectedIsaiah = await detect(QUOTED_ISAIAH, bodyHas('Isaiah 40:31'));
  check('the next quoted verse reaches Best Match', Boolean(detectedIsaiah));
  const atIsaiah = await until(() => read(op, bibleShows('Isaiah 40')), 8000);
  check('the dock follows the detection with the switch on', Boolean(atIsaiah), await read(op, bibleText));

  /* A popped-out Live dock is a window of its own, and the dock move is a
     window event: without a relay the click would land in that window and
     nowhere else. The dock is parked here first, so the popout's click has
     somewhere to take the panel from. */
  const popped = await read(op, `window.BSP.dock.popOut('live')`).catch(() => null);
  const popout = await until(async () => {
    const win = BrowserWindow.getAllWindows().find(
      (candidate) => !candidate.isDestroyed() && /dock-popout\.html/.test(candidate.webContents.getURL()),
    );
    if (!win || win.webContents.isLoading()) return null;
    return (await read(win, `!!(${blockByTitle(BEST_MATCH)})`).catch(() => false)) ? win : null;
  }, 20000, 300);
  check('a popped-out Live dock opens in its own window', Boolean(popped && popout), popout ? 'popout on screen' : 'no popout window');

  await read(op, `window.dispatchEvent(new CustomEvent('bsp:sync-bible', {
    detail: { book: 'Psalms', chapter: 119, verse: 1, version: 'KJV' },
  }))`);
  await until(() => read(op, bibleShows('Psalms 119')), 8000);

  const popoutRef = popout ? await read(popout, bestMatchRef) : null;
  const popoutTarget = parseRef(popoutRef);
  const clickedPopout = popoutTarget ? await read(popout, clickBestMatch) : false;
  const arrived = popoutTarget
    ? await until(async () => {
        if (!(await read(op, bibleShows(popoutTarget.label)))) return null;
        const focus = await read(op, focusState).catch(() => null);
        return focus && focus.verse === popoutTarget.verse ? focus : null;
      }, 10000)
    : null;
  check(
    'a click in a popped-out Live dock moves the Bible panel in this window',
    Boolean(clickedPopout && arrived),
    popoutRef
      ? `${popoutRef} -> ${arrived ? `verse ${arrived.verse}, on screen` : `no move; dock still ${await read(op, bibleShows('Psalms 119')) ? 'Psalms 119' : 'elsewhere'}`}`
      : 'no best match in the popout to click',
  );

  /* The reverse: this time the Bible panel is the one in another window, and
     the click comes from the Live dock here. The same relay carries it. The
     panel is closed in this window while it is popped out, so there is nowhere
     else the move could be applied — a popout that lands on the verse landed
     there through the relay. */
  await read(op, `window.BSP.dock.closePopout('live')`).catch(() => null);
  const liveBackHere = await until(() => read(op, `!!(${blockByTitle(BEST_MATCH)})`), 25000, 300);
  check('the popped-out Live dock comes back into this window', Boolean(liveBackHere));

  const poppedBible = liveBackHere
    ? await read(op, `window.BSP.dock.popOut('bible')`).catch(() => null)
    : null;
  const bibleWindow = await until(async () => {
    const win = BrowserWindow.getAllWindows().find(
      (candidate) =>
        !candidate.isDestroyed() && /dock-popout\.html\?dock=bible/.test(candidate.webContents.getURL()),
    );
    if (!win || win.webContents.isLoading()) return null;
    return (await read(win, bibleDrawn).catch(() => false)) ? win : null;
  }, 25000, 300);
  check(
    'a popped-out Bible dock opens in its own window',
    Boolean(poppedBible && poppedBible.ok && bibleWindow),
    bibleWindow ? 'popout is drawing the Bible panel' : 'no Bible popout window',
  );

  const panelLeftHere = await until(async () => !(await read(op, `Boolean(${BIBLE_PANEL})`)), 10000);
  check(
    'the Bible panel is no longer drawn in this window',
    Boolean(panelLeftHere),
    panelLeftHere ? 'only the popout shows it' : 'still drawn here, so a local move would not prove the relay',
  );

  const reverseRef = bibleWindow ? await read(op, bestMatchRef) : null;
  const reverseTarget = parseRef(reverseRef);
  /* Parked away from the match first, so arriving on it is a move — and parked
     by dispatching in the popout itself, which is also how the panel is shown
     to be listening in its own window. */
  if (bibleWindow) {
    await read(bibleWindow, `window.dispatchEvent(new CustomEvent('bsp:sync-bible', {
      detail: { book: 'Psalms', chapter: 119, verse: 1, version: 'KJV' },
    }))`);
  }
  const parkedInPopout = bibleWindow ? await until(() => read(bibleWindow, bibleShows('Psalms 119')), 12000) : null;
  const clickedReverse = reverseTarget ? await read(op, clickBestMatch) : false;
  const landedReverse =
    bibleWindow && reverseTarget
      ? await until(async () => {
          if (!(await read(bibleWindow, bibleShows(reverseTarget.label)))) return null;
          const focus = await read(bibleWindow, focusState).catch(() => null);
          return focus && focus.verse === reverseTarget.verse && focus.inView ? focus : null;
        }, 12000)
      : null;
  check(
    "a click in this window's Live dock moves the popped-out Bible panel",
    Boolean(parkedInPopout && clickedReverse && landedReverse),
    reverseRef
      ? `${reverseRef} -> ${landedReverse ? `verse ${landedReverse.verse}, on screen` : `no move; popout ${parkedInPopout ? 'still on Psalms 119' : 'never reached Psalms 119'}`}`
      : 'no best match here to click',
  );

  /* ---------------------------------------------------------------------
     The song half. A Queue press takes the Songs panel with it, and that move
     was a window event too, so it had the same leak: with either dock in a
     window of its own, the panel that would answer was somewhere else.
     --------------------------------------------------------------------- */
  const songsTabbed = await read(op, activateDock('Songs'));
  const seededSongs = await until(() => read(op, songsDrawn), 20000);
  check(
    'the Songs dock lists the library',
    Boolean(songsTabbed && Number(seededSongs) >= 2),
    `${seededSongs} song row(s)`,
  );

  const draggedJson = await read(op, startSongDrag(SEED_OTHER));
  const carried = draggedJson ? JSON.parse(draggedJson) : null;
  const queueTitle = carried?.reference || carried?.scene?.name || null;
  if (!carried || !queueTitle) throw new Error('the Songs row carried nothing to queue, so there is no song to click');

  await read(op, activateDock(QUEUE));
  const queueTabbed = await until(() => read(op, queueDrawn), 15000);
  const dropped = queueTabbed ? await read(op, dropSongInto(draggedJson)) : false;
  const queued = await until(() => read(op, queueHas(queueTitle)), 15000);
  const queueText = await read(op, `(() => {
    const block = ${QUEUE_PANEL};
    return block ? (block.innerText || '').slice(0, 220).replace(/\\n+/g, ' | ') : 'no queue panel';
  })()`);
  check(
    'a song dragged out of the library lands in the Queue',
    Boolean(dropped && queued),
    `${dropped ? 'drop accepted' : 'no drop area found'} for ${queueTitle} — ${queueText}`,
  );
  if (!queued) throw new Error(`the Queue never took ${queueTitle}, so there is nothing to press`);

  /* Parked on the other song, so the Queue's move is a move. */
  await read(op, activateDock('Songs'));
  const parkedOnSing = await until(async () => {
    if (!(await read(op, songRowElement(SEED_SING)))) return null;
    await read(op, clickSongRow(SEED_SING));
    const selected = await read(op, songsSelected).catch(() => []);
    return selected.length === 1 && selected[0] === SEED_SING ? selected : null;
  }, 12000, 250);
  check(
    'the Songs panel is on another song before the Queue is pressed',
    Boolean(parkedOnSing),
    parkedOnSing ? `on ${SEED_SING}` : 'could not park it there',
  );

  const poppedQueue = await read(op, `window.BSP.dock.popOut('queue')`).catch(() => null);
  const queueWindow = await until(async () => {
    const win = BrowserWindow.getAllWindows().find(
      (candidate) =>
        !candidate.isDestroyed() && /dock-popout\.html\?dock=queue/.test(candidate.webContents.getURL()),
    );
    if (!win || win.webContents.isLoading()) return null;
    return (await read(win, queueDrawn).catch(() => false)) ? win : null;
  }, 25000, 300);
  check(
    'a popped-out Queue opens in its own window',
    Boolean(poppedQueue && poppedQueue.ok && queueWindow),
    queueWindow ? 'popout is drawing the Queue' : 'no Queue popout window',
  );

  /* The queue is one queue in both windows now, so this popout is given the
     item that is queued here. It used to start empty — the queue was that
     window's own state — and an empty queue is the box that took the drop.
     What the press below needs is the row, and where it came from is the
     shared store, so that is what is held to. */
  const queuedThere = queueWindow
    ? await until(() => read(queueWindow, queueHas(queueTitle)).catch(() => false), 15000)
    : null;
  check(
    'the popped-out Queue shows the item queued here',
    Boolean(queuedThere),
    queueWindow
      ? (queuedThere ? `${queueTitle} is on the popout's queue` : 'the popout queue is empty')
      : 'no Queue popout window',
  );

  const pressedInQueue = queueWindow ? await read(queueWindow, clickQueueRow(queueTitle)) : false;
  const songsFollowed = await until(async () => {
    const selected = await read(op, songsSelected).catch(() => []);
    return selected.includes(SEED_OTHER) ? selected : null;
  }, 12000);
  const songsStillOn = songsFollowed ? null : await read(op, songsSelected).catch(() => []);
  check(
    'a click in a popped-out Queue moves the Songs panel in this window',
    Boolean(pressedInQueue && songsFollowed),
    pressedInQueue
      ? `${queueTitle} -> ${songsFollowed ? `Songs on ${SEED_OTHER}` : `no move; Songs on ${songsStillOn.join(', ') || 'nothing'}`}`
      : `no queue row to press for ${queueTitle}`,
  );

  /* And back the other way: the Songs panel is the one in another window, and
     the queue press is made here. */
  await read(op, `window.BSP.dock.closePopout('queue')`).catch(() => null);
  await read(op, activateDock(QUEUE));
  const queueBackHere = await until(() => read(op, queueDrawn), 25000, 300);
  check('the popped-out Queue comes back into this window', Boolean(queueBackHere));

  const poppedSongs = await read(op, `window.BSP.dock.popOut('songs')`).catch(() => null);
  const songsWindow = await until(async () => {
    const win = BrowserWindow.getAllWindows().find(
      (candidate) =>
        !candidate.isDestroyed() && /dock-popout\.html\?dock=songs/.test(candidate.webContents.getURL()),
    );
    if (!win || win.webContents.isLoading()) return null;
    return (await read(win, songsDrawn).catch(() => 0)) >= 2 ? win : null;
  }, 25000, 300);
  check(
    'a popped-out Songs dock opens in its own window',
    Boolean(poppedSongs && poppedSongs.ok && songsWindow),
    songsWindow ? 'popout is drawing the library' : 'no Songs popout window',
  );

  const songsLeftHere = await until(async () => (await read(op, songsDrawn).catch(() => 0)) === 0, 10000);
  check(
    'the Songs panel is no longer drawn in this window',
    Boolean(songsLeftHere),
    songsLeftHere ? 'only the popout shows it' : 'still drawn here, so a local move would not prove the relay',
  );

  const nothingInPopout = songsWindow ? await read(songsWindow, songsSelected).catch(() => []) : [];
  /* A row already on air is taken down rather than sent again, so the press
     below needs the program clear — Escape with nothing in focus, as an
     operator would. */
  await read(op, clearProgram);
  await read(op, activateDock(QUEUE));
  const queueAgain = await until(() => read(op, queueDrawn), 15000);
  const pressedHere = queueAgain ? await read(op, clickQueueRow(queueTitle)) : false;
  const followedInPopout = await until(async () => {
    const selected = await read(songsWindow, songsSelected).catch(() => []);
    return selected.includes(SEED_OTHER) ? selected : null;
  }, 12000);
  check(
    "a click in this window's Queue moves the popped-out Songs panel",
    Boolean(pressedHere && !nothingInPopout.includes(SEED_OTHER) && followedInPopout),
    pressedHere
      ? `${queueTitle} -> ${followedInPopout ? `Songs popout on ${SEED_OTHER}` : `no move; popout Songs on ${nothingInPopout.join(', ') || 'nothing'}`}`
      : `no queue row to press for ${queueTitle}`,
  );

  console.log(`  info dock syncs sent: ${(await read(op, SYNC_LOG)).map(syncRef).join(', ')}`);
  console.log(`  info song syncs sent: ${(await read(op, SONG_SYNC_LOG)).map((detail) => `${detail.songTitle || detail.songId || '?'}`).join(', ') || 'none'}`);

  if (failures.length) {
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
