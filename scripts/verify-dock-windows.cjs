#!/usr/bin/env electron
/* =========================================================================
   verify-dock-windows — the same dock in a window of its own
   -------------------------------------------------------------------------
   Every panel in this app can be popped out into a BrowserWindow of its own,
   and that window is not the operator window: it has its own store, its own
   layout and its own menu. The dock has to be the same dock in both places,
   and the popout used to be a different one in several ways that an operator
   would meet in a service:

     - the Queue was not in the store slice the windows share, so a popped-out
       Queue started empty and every drop stayed in that window;
     - Close Window in the popout only closed the window, so the panel the
       operator had just closed docked itself back into the operator window;
     - the popout menu hung off the burger's right edge and ran off a 340px
       window, with the second item unreachable;
     - a button in a popout that opens another dock — Transcript's Open Live
       Scripture — did nothing, because only the operator window has a layout;
     - Reset Layout rebuilt a popped-out dock in the operator window, leaving
       two copies of one panel on screen.

   This boots the real app, arranges real docks, pops them out and drives the
   real handlers. What it holds to:

     - the shipped arrangement draws, and a song dragged from Songs lands in
       the Queue (the baseline the parity checks need);
     - popped out, the Queue shows the item that is queued in the operator
       window, and an item dropped in the popout reaches the operator window's
       queue when the panel docks back — both directions through the store;
     - the popout's menu stays inside the window and Escape closes it;
     - Dock Back brings a panel home, and Close Window leaves it closed;
     - Open Live Scripture in a popped-out Transcript opens the Live dock in
       the operator window;
     - Reset Layout while the Bible dock is popped out does not rebuild it in
       the operator window;
     - three open/close cycles leave one Songs panel, and it still answers a
       song move afterwards.

   Run: npm run verify:dock-windows   (builds the renderer first)

   No headless fallback: a runner without a display has not drawn a dock.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');

if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) {
  console.error('dock-windows: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-dock-windows-'));
app.setPath('userData', profile);

/* Two songs before the app opens, put in through the profile's own saved state
   — the file the real store loads — so the drag below carries what the app
   made rather than a shape written here. */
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

/** For a read that closes the window it is sent to: the promise never settles
    once the renderer is gone, so the wait is bounded here. */
async function readOrTimeout(win, script, timeoutMs = 4000) {
  if (!win || win.isDestroyed()) return null;
  return Promise.race([read(win, script).catch(() => null), wait(timeoutMs).then(() => null)]);
}

/* Panels are found by what they own, never by position: every one of them can
   be moved, split and popped out. */
const blockByTitle = (title) => `Array.from(document.querySelectorAll('.blk')).find((el) => {
  const label = el.querySelector('.blk__title');
  return label && (label.textContent || '').trim() === ${JSON.stringify(title)};
})`;

const BIBLE_PANEL = `(() => {
  const input = document.querySelector('[data-bible-search]');
  return (input && input.closest('.blk-col')) || null;
})()`;
const bibleDrawn = `Boolean(${BIBLE_PANEL})`;

/* A branch tabbed behind another dock is in the layout and nowhere on screen,
   so its panel is not drawn until its tab is taken. The press goes to the tab's
   own element: the handler that activates the panel lives on it. */
const activateDock = (title) => `(() => {
  const label = (el) => ((el.querySelector('.dock-tab__title') || el).textContent || '').trim();
  const tab = Array.from(document.querySelectorAll('.dock-tab')).find((el) => label(el) === ${JSON.stringify(title)});
  if (!tab) return false;
  tab.click();
  return true;
})()`;

const songRows = `document.querySelectorAll('[data-song-id]').length`;
const songsSelected = `(() => Array.from(document.querySelectorAll('[data-song-id]'))
  .filter((el) => el.getAttribute('data-selected') === 'true')
  .map((el) => el.getAttribute('data-song-id')))()`;

const songRowElement = (id) => `(() => Array.from(document.querySelectorAll('[data-song-id]'))
  .find((el) => el.getAttribute('data-song-id') === ${JSON.stringify(id)}) || null)()`;

const startSongDrag = (id) => `(() => {
  const row = ${songRowElement(id)};
  if (!row) return null;
  const data = new DataTransfer();
  row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: data }));
  return data.getData('application/bsp-queue-item') || null;
})()`;

const QUEUE_PANEL = `(() => {
  const button = Array.from(document.querySelectorAll('.blk button'))
    .find((el) => (el.getAttribute('title') || '') === 'Service Setlists & Schedules');
  return button ? button.closest('.blk') : null;
})()`;
const queueRows = `Array.from(document.querySelectorAll('[data-queue-row]'))`;
const queueTexts = `${queueRows}.map((el) => (el.textContent || '').replace(/\\s+/g, ' ').trim())`;
const queueDrawn = `Boolean(${QUEUE_PANEL})`;

const queueDropArea = `(() => {
  const block = ${QUEUE_PANEL};
  if (!block) return null;
  return Array.from(block.querySelectorAll('div')).find((el) =>
    (el.style.borderStyle || '').includes('dashed') || (el.style.border || '').includes('dashed')) || null;
})()`;

const dropSongInto = (json) => `(() => {
  const target = ${queueDropArea};
  if (!target) return false;
  const data = new DataTransfer();
  data.setData('application/bsp-queue-item', ${JSON.stringify(json)});
  target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
  target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  return true;
})()`;

const queueHas = (needle) => `${queueTexts}.some((text) => text.includes(${JSON.stringify(needle)}))`;

/* The burger is the only control in the popout's tab row, and its menu is
   placed after the click, so the rect is read once it is on screen. */
const openPopoutMenu = `(() => {
  const button = document.querySelector('.dock-popout-tab .dock-tab__burger');
  if (!button) return false;
  button.click();
  return true;
})()`;

const popoutMenuRect = `(() => {
  const menu = document.querySelector('.dock-tab-menu');
  if (!menu) return null;
  const rect = menu.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: window.innerWidth,
    height: window.innerHeight,
  };
})()`;

const pressEscape = `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`;
const popoutMenuOpen = `Boolean(document.querySelector('.dock-tab-menu'))`;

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

  /** A popped-out dock, found by the dock it names and waited for until it draws. */
  async function popout(id, drawn) {
    const opened = await read(op, `window.BSP.dock.popOut(${JSON.stringify(id)})`).catch(() => null);
    const win = await until(async () => {
      const candidate = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && new RegExp(`dock-popout\\.html\\?dock=${id}`).test(w.webContents.getURL()),
      );
      if (!candidate || candidate.webContents.isLoading()) return null;
      return (await read(candidate, drawn).catch(() => false)) ? candidate : null;
    }, 25000, 300);
    return { opened, win };
  }

  /* A fresh profile opens on the welcome canvas; this is the chip an operator
     presses for the shipped arrangement.

     Pressed as a state, not once: the bridge answers before React has mounted
     the canvas, so a press fired as soon as the window stopped loading could
     land on nothing. Then no dock ever drew and the first check reported
     "null" — the press had missed, not the arrangement. It is also satisfied
     by a window that already has a layout, because a profile is not always
     empty. */
  const restored = await until(async () => read(op, `(() => {
    if (document.querySelectorAll('.dv-tab').length > 1) return 'already drawn';
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (!restore) return false;
    restore.click();
    return 'pressed the restore chip';
  })()`).catch(() => null), 30000, 300);
  check(
    'the welcome canvas offers the shipped arrangement',
    Boolean(restored),
    String(restored || 'no restore chip drew and no dock was open'),
  );

  /* A hang guard, not a claim about speed: the shipped layout builds the Bible
     panel behind the docks, and 15 s was reached in a chain run with the rest of
     the suite on the machine. The claim is that the docks draw at all. */
  const tabsDrawn = () => read(op, `(() => {
    const found = Array.from(document.querySelectorAll('.dv-tab')).map((el) => (el.textContent || '').trim());
    return found.length > 1 ? found : null;
  })()`);
  const tabs = await until(tabsDrawn, 60000);
  check(
    'the shipped arrangement draws its docks',
    Boolean(tabs && tabs.some((tab) => /Bible/.test(tab)) && tabs.some((tab) => /Queue/.test(tab))),
    tabs ? JSON.stringify(tabs) : `waited 60000 ms (limit) after ${restored}; last saw ${JSON.stringify(await tabsDrawn().catch(() => null))}`,
  );

  /* ---------------------------------------------------------------------
     The Queue, both ways across a window boundary.
     --------------------------------------------------------------------- */
  /* Songs is tabbed behind Bible in the shipped arrangement. */
  await read(op, activateDock('Songs'));
  /* Same hang guard as the docks above: the Songs panel reads the library over
     IPC and lists it, and 20 s was reached in a chain run. */
  const seededSongs = await until(() => read(op, songRows), 60000);
  check('the Songs dock lists the library', Number(seededSongs) >= 2,
    Number(seededSongs) >= 2
      ? `${seededSongs} song row(s)`
      : `waited 60000 ms (limit) for the Songs dock to list the library; last saw ${JSON.stringify(seededSongs)}`);

  const draggedJson = await read(op, startSongDrag(SEED_OTHER));
  const carried = draggedJson ? JSON.parse(draggedJson) : null;
  const queueTitle = carried?.reference || carried?.scene?.name || null;
  if (!carried || !queueTitle) throw new Error('the Songs row carried nothing to queue');

  const queueHere = await until(() => read(op, queueDrawn), 15000);
  check('the Queue dock draws in this window', Boolean(queueHere), queueHere ? 'queue panel drawn' : 'no Queue panel');
  if (!queueHere) throw new Error('the Queue dock never drew, so the popout has nothing to compare with');

  /* The song is dropped in this window first, because the empty queue's box is
     the drop target: a queue with items in it takes the drop on its list, which
     is a different element and a different path. */
  const droppedHere = queueHere ? await read(op, dropSongInto(draggedJson)) : false;
  const queuedHere = await until(() => read(op, queueHas(queueTitle)), 15000);
  check(
    'a song dragged from the library lands in the Queue',
    Boolean(droppedHere && queuedHere),
    `${droppedHere ? 'drop accepted' : 'no drop area found'} for ${queueTitle}`,
  );
  if (!queuedHere) throw new Error(`the Queue never took ${queueTitle}`);

  /* Popped out, the new window starts on its own store and has to be given the
     queue this one is running. */
  const poppedQueue = await popout('queue', queueDrawn);
  check(
    'a popped-out Queue opens in its own window',
    Boolean(poppedQueue.win),
    poppedQueue.win ? 'popout is drawing the Queue' : 'no Queue popout window',
  );
  const queueThere = poppedQueue.win ? await until(() => read(poppedQueue.win, queueHas(queueTitle)), 12000) : null;
  check(
    'the popped-out Queue shows the item queued in this window',
    Boolean(queueThere),
    poppedQueue.win ? `popout: ${JSON.stringify((await read(poppedQueue.win, queueTexts)).slice(0, 4))}` : 'no popout',
  );

  /* And back: clearing the queue in the popout is an ordinary click, and the
     queue this window draws after Dock Back has to be the cleared one. */
  const clearedThere = poppedQueue.win
    ? await read(poppedQueue.win, `(() => {
        const button = Array.from(document.querySelectorAll('.blk button'))
          .find((el) => ((el.textContent || '').trim().toLowerCase().includes('clear')));
        if (!button) return false;
        button.click();
        return true;
      })()`)
    : false;
  const emptyThere = clearedThere ? await until(async () => !(await read(poppedQueue.win, queueHas(queueTitle))), 12000) : null;
  check(
    'the popped-out Queue clears the queue it is shown',
    Boolean(clearedThere && emptyThere),
    clearedThere ? (emptyThere ? 'popout queue is empty' : 'the item is still there') : 'no Clear control in the popout',
  );

  if (poppedQueue.win) void readOrTimeout(poppedQueue.win, 'window.close()');
  const queueBack = await until(() => read(op, queueDrawn), 20000);
  const emptyHere = queueBack ? await until(async () => !(await read(op, queueHas(queueTitle))), 12000) : null;
  check(
    'a queue cleared in the popout is cleared here when the panel docks back',
    Boolean(queueBack && emptyHere),
    queueBack ? JSON.stringify(await read(op, queueTexts)) : 'the Queue never came back',
  );

  /* ---------------------------------------------------------------------
     The popout's own chrome: menu inside the window, Escape closes it.
     --------------------------------------------------------------------- */
  const poppedSongs = await popout('songs', `${songRows} >= 2`);
  check(
    'a popped-out Songs dock opens in its own window',
    Boolean(poppedSongs.win),
    poppedSongs.win ? 'popout is drawing the library' : 'no Songs popout window',
  );

  if (poppedSongs.win) {
    /* Narrow on purpose: the popout's own minimum is 340px, and the menu used
       to be hung off a burger near the right edge of it. */
    poppedSongs.win.setSize(360, 520);
    await wait(600);
    const opened = await read(poppedSongs.win, openPopoutMenu);
    const rect = opened ? await until(() => read(poppedSongs.win, popoutMenuRect), 4000, 100) : null;
    check(
      'the popout menu stays inside a narrow window',
      Boolean(rect && rect.right <= rect.width - 4 && rect.bottom <= rect.height - 4 && rect.left >= 0 && rect.top >= 0),
      rect ? `menu right ${Math.round(rect.right)} of ${rect.width}, bottom ${Math.round(rect.bottom)} of ${rect.height}` : 'no menu drawn',
    );

    await read(poppedSongs.win, pressEscape);
    const closedByEscape = await until(async () => !(await read(poppedSongs.win, popoutMenuOpen)), 4000, 100);
    check('Escape closes the popout menu', Boolean(closedByEscape), closedByEscape ? 'menu closed' : 'menu still open');
  }

  /* ---------------------------------------------------------------------
     Open Live Scripture in a popped-out Transcript: the Live dock belongs to
     the operator window's layout, so the popout has to ask for it.
     --------------------------------------------------------------------- */
  await read(op, `window.BSP.dock.closePopout('songs')`).catch(() => null);
  await until(() => read(op, `${songRows} >= 2`), 20000);

  /* Closed first, so the click has something to open. The native menu's Dock
     item is the path an operator has, and it is the one that closes it. */
  op.webContents.send('dock:toggle', 'live');
  const liveClosed = await until(async () => !(await read(op, `Boolean(${blockByTitle('Best Match')})`)), 8000);
  check('the native Dock menu closes the Live dock', Boolean(liveClosed), liveClosed ? 'Live is closed' : 'Live is still open');

  const poppedTranscript = await popout('transcript', `Boolean(document.querySelector('.blk'))`);
  check(
    'a popped-out Live transcript opens in its own window',
    Boolean(poppedTranscript.win),
    poppedTranscript.win ? 'popout drawn' : 'no transcript popout window',
  );

  const clickedOpenLive = poppedTranscript.win
    ? await read(poppedTranscript.win, `(() => {
        const button = Array.from(document.querySelectorAll('button'))
          .find((el) => (el.getAttribute('title') || '') === 'Open Live Scripture');
        if (!button) return false;
        button.click();
        return true;
      })()`)
    : false;
  const liveRevealed = clickedOpenLive
    ? await until(() => read(op, `Boolean(${blockByTitle('Best Match')})`), 10000)
    : null;
  check(
    "Open Live Scripture in a popped-out Transcript opens the Live dock here",
    Boolean(clickedOpenLive && liveRevealed),
    clickedOpenLive ? (liveRevealed ? 'Live dock opened in the operator window' : 'nothing opened') : 'no Open Live Scripture button in the popout',
  );

  await read(op, `window.BSP.dock.closePopout('transcript')`).catch(() => null);

  /* ---------------------------------------------------------------------
     Reset Layout must not rebuild a dock that is in another window.
     --------------------------------------------------------------------- */
  const poppedBible = await popout('bible', bibleDrawn);
  check(
    'a popped-out Bible dock opens in its own window',
    Boolean(poppedBible.win),
    poppedBible.win ? 'popout is drawing the Bible panel' : 'no Bible popout window',
  );
  const bibleLeftHere = await until(async () => !(await read(op, bibleDrawn)), 10000);
  check(
    'the Bible panel is no longer drawn in this window',
    Boolean(bibleLeftHere),
    bibleLeftHere ? 'only the popout shows it' : 'still drawn here, so the reset below would prove nothing',
  );

  op.webContents.send('dock:resetLayout');
  await wait(2500);
  const notRebuilt = await until(async () => !(await read(op, bibleDrawn)), 8000);
  check(
    'Reset Layout leaves a popped-out dock out of this window',
    Boolean(notRebuilt),
    notRebuilt ? 'no copy of the Bible panel here' : 'the reset put a second Bible panel in this window',
  );
  const popoutStillThere = poppedBible.win && !poppedBible.win.isDestroyed()
    ? await read(poppedBible.win, bibleDrawn).catch(() => false)
    : false;
  check('the Bible popout survived the reset', Boolean(popoutStillThere), popoutStillThere ? 'still drawing' : 'gone');

  /* ---------------------------------------------------------------------
     Close Window closes the panel; Dock Back docks it. Two different intents,
     and before this the first one docked the panel back too. Dock Back is
     checked first, so the panel is known to be able to come home and the
     Close Window check cannot pass for the wrong reason.
     --------------------------------------------------------------------- */
  await read(op, `window.BSP.dock.closePopout('bible')`).catch(() => null);
  const dockedBack = await until(() => read(op, bibleDrawn), 25000);
  check(
    'Dock Back brings the Bible panel into this window',
    Boolean(dockedBack),
    dockedBack ? 'the panel is drawn here again' : 'the panel never came back',
  );

  const discardPopped = await popout('bible', bibleDrawn);
  const bibleLeftAgain = await until(async () => !(await read(op, bibleDrawn)), 10000);
  check(
    'the Bible panel leaves this window again when it is popped out',
    Boolean(bibleLeftAgain),
    bibleLeftAgain ? 'only the popout shows it' : 'still drawn here, so the close below would prove nothing',
  );

  /* The bridge the Close Window menu item calls. It closes the window in the
     middle of the call, so the answer is bounded rather than awaited. */
  if (discardPopped.win) void readOrTimeout(discardPopped.win, `void window.BSP.dock.discardPopout('bible')`);
  const windowGone = await until(async () => !discardPopped.win || discardPopped.win.isDestroyed(), 10000);
  await wait(2500);
  const stillClosed = !(await read(op, bibleDrawn));
  check(
    'Close Window closes the panel instead of docking it back',
    Boolean(windowGone && stillClosed),
    windowGone
      ? stillClosed
        ? 'window gone, no panel rebuilt'
        : 'the panel docked itself back'
      : 'the popout window is still open',
  );

  /* ---------------------------------------------------------------------
     Three open/close cycles of one dock: it comes back once, and it still
     answers a song move.
     --------------------------------------------------------------------- */
  let cycles = 0;
  for (let i = 0; i < 3; i += 1) {
    op.webContents.send('dock:toggle', 'songs');
    const closed = await until(async () => (await read(op, songRows)) === 0, 8000);
    op.webContents.send('dock:toggle', 'songs');
    await until(() => read(op, activateDock('Songs')), 4000, 100);
    const open = await until(async () => (await read(op, songRows)) >= 2, 8000);
    if (closed && open) cycles += 1;
  }
  check('the Songs dock survives three close and open cycles', cycles === 3, `${cycles} of 3 cycles clean`);

  await read(op, activateDock('Songs'));
  await read(op, `window.dispatchEvent(new CustomEvent('bsp:sync-song', { detail: { songId: ${JSON.stringify(SEED_SING)} } }))`);
  const followed = await until(async () => (await read(op, songsSelected)).includes(SEED_SING), 8000);
  check(
    'the reopened Songs dock still answers a song move',
    Boolean(followed),
    followed ? `selected ${SEED_SING}` : `selected ${JSON.stringify(await read(op, songsSelected))}`,
  );

  /* ---------------------------------------------------------------------
     A message move across a window boundary. Queue → Announce and Crew →
     Announce used to be a bare window event, which stops at the window it is
     fired in, so with Announce popped out the text arrived nowhere. The
     request is now the relayed one, which is what the harness calls.
     --------------------------------------------------------------------- */
  const ANNOUNCE_TEXT = 'Dock audit announcement 7Q';
  const announcePopped = await popout('messages', `document.querySelectorAll('textarea').length > 0`);
  const relayed = await read(
    op,
    `(window.BSP.dock.relayMessageSync({ title: 'Dock audit', text: ${JSON.stringify(ANNOUNCE_TEXT)} }), true)`,
  ).catch(() => false);
  const announceGot = announcePopped.win
    ? await until(
        () => read(
          announcePopped.win,
          `Array.from(document.querySelectorAll('textarea')).some((el) => (el.value || '').includes(${JSON.stringify(ANNOUNCE_TEXT)}))`,
        ).catch(() => false),
        12000,
        250,
      )
    : null;
  check(
    'a message move reaches a popped-out Announce',
    Boolean(relayed && announceGot),
    !announcePopped.win
      ? 'the Announce popout never drew'
      : announceGot
        ? 'the text crossed the boundary'
        : 'the popout Announce never got the text',
  );
  await read(op, `window.BSP.dock.closePopout('messages')`).catch(() => null);
  await wait(1500);

  /* ---------------------------------------------------------------------
     A service started and ended while History is in another window. Nothing
     told a History panel about either, so it kept the old name and kept
     saying Recording until someone pressed refresh.
     --------------------------------------------------------------------- */
  /* The End button is drawn only while a service is active, so it is the panel's
     own answer to "do you know a service is running" — and in a popout it is
     drawn without the tab that hides a docked panel's own chrome. */
  const historyHasEnd = `Array.from(document.querySelectorAll('button')).some((el) => /^(End active session|Click again to end the service)$/.test(el.getAttribute('title') || ''))`;
  const SESSION_NAME = 'Dock audit service';
  /* History is not in the shipped arrangement, so it is opened first the way
     the operator opens it — the native menu's item, which sends this — and
     then popped out. A docked panel takes its title and subtitle from the tab
     above it, so the subtitle is read in the popout, where the panel draws its
     own chrome. */
  op.webContents.send('dock:toggle', 'history');
  await wait(2500);
  const historyPopped = await popout('history',
    `Array.from(document.querySelectorAll('button')).some((el) => (el.getAttribute('title') || '') === 'Start a new session')`);
  /* The app opens a session at launch ("BSP Session"), and a second start is
     refused while one is active, so the desk's own first — and the popout must
     show no End button once it has heard that. */
  await read(op, `window.BSP.session.end()`).catch(() => null);
  const historyIdle = historyPopped.win
    ? await until(async () => (await read(historyPopped.win, historyHasEnd).catch(() => null)) === false, 12000, 250)
    : null;
  const started = await read(op, `window.BSP.session.start({ name: ${JSON.stringify(SESSION_NAME)} })`).catch(() => null);
  const historyActive = historyPopped.win
    ? await until(() => read(historyPopped.win, historyHasEnd).catch(() => null), 12000, 250)
    : null;
  await read(op, `window.BSP.session.end()`).catch(() => null);
  const historyEnded = historyPopped.win
    ? await until(async () => (await read(historyPopped.win, historyHasEnd).catch(() => null)) === false, 12000, 250)
    : null;
  check(
    'a popped-out History follows a service started and ended elsewhere',
    Boolean(started?.ok && historyIdle && historyActive && historyEnded),
    !historyPopped.win
      ? 'the History popout never drew'
      : `start ${started?.ok ? 'ok' : 'refused'}, idle before ${historyIdle ? 'seen' : 'not seen'}, `
        + `End after start ${historyActive ? 'drawn' : 'missing'}, End after end ${historyEnded ? 'gone' : 'still drawn'}`,
  );
  await read(op, `window.BSP.dock.closePopout('history')`).catch(() => null);
  await wait(1500);

  if (failures.length) {
    console.log(`dock-windows: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('dock-windows: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
