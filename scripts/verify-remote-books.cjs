/* ── The phone's book chips against the app's own server ───────────────────
 *
 * The chips were built and checked against a stand-in backend that answered
 * /api/bible/books from the Bible service directly. That proves the chip logic
 * and nothing about the way the phone really gets its list: through the token
 * gate, as a served page, with the desk's own translation.
 *
 * So this boots the actual main process — with `electron` stubbed here, so no
 * desk window appears and no profile is touched — and drives the actual remote
 * page in a hidden window, typing and tapping it the way a phone does:
 *
 *   "jo"      → the chips are exactly the books the server says begin with jo
 *   tap       → the box holds that name and the chips step aside
 *   refocus   → a name already accepted is not offered again
 *   "1 "      → the numbered books, once more from the server's own list
 *   "ecc "    → Ecclesiastes, completed by the space
 *   translation → the chips on screen are repainted in the new names, with no
 *                 keystroke in between, and a row already down stays down
 *
 * Run: npm run verify:remote-books   (needs a build in dist/, which the server
 * serves; the page is read from there, not from public/)
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const Module = require('node:module');

/* Held before main.cjs is loaded: the stub below swaps `electron` out for the
   main process, and this run still needs the real one for its phone window. */
const electron = require('electron');
const { app, BrowserWindow } = electron;

const TOKEN = '62'.repeat(18); // 18 bytes of 0x62, hex-encoded
const realRandomBytes = crypto.randomBytes;
crypto.randomBytes = (size, cb) => {
  if (size === 18) {
    const buf = Buffer.from('b'.repeat(18), 'utf8');
    return cb ? cb(null, buf) : buf;
  }
  return realRandomBytes(size, cb);
};

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-remote-books-'));

function fakeContents() {
  return {
    id: 1,
    send() {}, on() {}, once() {}, removeListener() {},
    openDevTools() {}, setAudioMuted() {}, setVisualZoomLevelLimits() {},
    setWindowOpenHandler() {}, reload() {},
    getURL: () => '',
    session: {},
  };
}

function fakeWin() {
  const win = {
    webContents: fakeContents(),
    __isFrameless: true,
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isMaximized: () => false,
    isFullScreen: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1400, height: 900 }),
  };
  const noops = [
    'loadURL', 'once', 'on', 'setResizable', 'setMinimumSize', 'setBounds',
    'setContentBounds', 'setAspectRatio', 'setMenuBarVisibility', 'setAudioMuted',
    'center', 'setAlwaysOnTop', 'destroy', 'show', 'hide', 'focus', 'maximize',
    'unmaximize', 'restore', 'close', 'setFullScreen', 'openDevTools',
  ];
  for (const name of noops) win[name] = () => {};
  return win;
}

const mainWin = fakeWin();

const electronStub = {
  app: {
    name: 'Bible Song Pro Studio',
    isPackaged: false,
    commandLine: { appendSwitch() {} },
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    quit() {},
    on() {},
    getVersion: () => '3.5.2-test',
    getPath: () => userData,
    getAppPath: () => process.cwd(),
  },
  BrowserWindow: Object.assign(function BrowserWindow() { return fakeWin(); }, {
    getAllWindows: () => [mainWin],
    fromWebContents: () => mainWin,
  }),
  ipcMain: { handle() {}, on() {}, removeHandler() {}, removeListener() {} },
  screen: {
    getAllDisplays: () => [{
      id: 1, internal: true, scaleFactor: 2, label: 'Built-in',
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
    }],
    getPrimaryDisplay: () => ({ id: 1, internal: true, bounds: { x: 0, y: 0, width: 1440, height: 900 } }),
    on() {},
  },
  session: {
    defaultSession: {
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      webRequest: { onHeadersReceived() {} },
    },
  },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
  MenuItem: function MenuItem() {},
  shell: { openExternal: async () => {}, showItemInFolder() {}, openPath() {} },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    showMessageBox: async () => ({ response: 0 }),
  },
  systemPreferences: { askForMediaAccess: async () => true },
  desktopCapturer: { getSources: async () => [] },
  nativeTheme: { themeSource: '' },
  globalShortcut: { register() {}, unregisterAll() {} },
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return electronStub;
  return originalLoad.apply(this, arguments);
};

// The real server, its real token, its real handlers.
require('../src/electron/main.cjs');
crypto.randomBytes = realRandomBytes;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function request(port, pathname, headers = {}) {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method: 'GET', headers },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      },
    );
    req.on('error', () => resolve({ status: 0, headers: {}, body: '' }));
    req.end();
  });
}

/* Only this process's server accepts this process's token, which is what makes
   the probe an identity check and not just a port scan. */
async function findPort() {
  for (let attempt = 0; attempt < 80; attempt++) {
    for (let port = 8942; port < 8950; port++) {
      if ((await request(port, `/api/status?token=${TOKEN}`)).status === 200) return port;
    }
    await wait(250);
  }
  return null;
}

/* The page folds names the same way; the expectation has to be computed with
   that rule, or the check would be testing a hardcoded list. */
function foldName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const failures = [];
const check = (name, ok, detail) => {
  if (ok) {
    console.log(`  ok   ${name}`);
  } else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

const pageEval = (win, expression) => win.webContents.executeJavaScript(expression).catch(() => null);

async function waitForPage(win, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await pageEval(win, 'Boolean(document.getElementById("q"))');
    if (ready) return true;
    await wait(150);
  }
  return false;
}

/* The faint completion drawn after the typed letters, and where it starts: it
   has to begin exactly where the typed text ends, or the preview reads as
   gibberish. The same probe the desk's own script uses. */
function ghostState(win) {
  return pageEval(win, `(() => {
    const ghost = document.getElementById('qGhost');
    const q = document.getElementById('q');
    if (!ghost || !q) return null;
    const style = getComputedStyle(q);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = style.font || (style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily);
    const typedEnds = q.getBoundingClientRect().left
      + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
      + ctx.measureText(q.value).width;
    const rest = ghost.lastElementChild;
    return {
      hidden: ghost.hidden || getComputedStyle(ghost).display === 'none',
      text: rest.textContent,
      offset: Math.round(rest.getBoundingClientRect().left - typedEnds),
      colour: getComputedStyle(ghost).color,
      typedColour: style.color,
      value: q.value,
    };
  })()`);
}

function chipsState(win) {
  return pageEval(win, `(() => {
    const sug = document.getElementById('bookSug');
    const q = document.getElementById('q');
    return {
      hidden: sug.hidden || getComputedStyle(sug).display === 'none',
      chips: [...sug.querySelectorAll('.booksug__chip')].map((chip) => chip.textContent),
      value: q.value,
      focused: document.activeElement === q,
    };
  })()`);
}

/* Two paints, so a row that was just filled has reached the screen. */
const twoPaints = (win) => pageEval(win, `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);

/* A reading once the box holds what was typed, or the last reading when the
   limit passes. A completion may have made the value longer, so the test is
   that it still starts with the typed letters. */
async function untilTyped(win, text, timeoutMs = 8000) {
  const wanted = text.trim().toLowerCase();
  const deadline = Date.now() + timeoutMs;
  let state = await chipsState(win);
  while (Date.now() < deadline) {
    if (state && typeof state.value === 'string' && state.value.toLowerCase().startsWith(wanted)) {
      return { ok: true, value: state };
    }
    await wait(50);
    state = await chipsState(win);
  }
  return { ok: false, value: state };
}

async function clearAndType(win, text) {
  await pageEval(win, `(() => { const q = document.getElementById('q'); q.focus(); q.select(); return true; })()`);
  for (const ch of text) {
    const keyCode = ch === ' ' ? 'Space' : ch;
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    await wait(20);
  }
  /* The keys are sent one at a time and land one at a time, so the pause was a
     guess at how long the page takes to hold them all. Wait for the box to
     carry what was typed, then for two paints of the row it drives. */
  await untilTyped(win, text);
  await twoPaints(win);
}

/** Real pointer press and release on a chip, as the panel sends it. */
async function tapChip(win, name) {
  const before = await chipsState(win);
  const box = await pageEval(win, `(() => {
    const chip = [...document.querySelectorAll('.booksug__chip')]
      .find((candidate) => candidate.dataset.book === ${JSON.stringify(name)});
    if (!chip) return null;
    const rect = chip.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  })()`);
  if (!box) return false;
  win.webContents.sendInputEvent({ type: 'mouseMove', x: box.x, y: box.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  /* The press has an effect on the box and on the row, so wait for the effect
     and not for 260 ms: the value the tap fills in, or the row stepping aside. */
  const deadline = Date.now() + 8000;
  const moved = (now) => !now || !before || now.value !== before.value || now.hidden !== before.hidden;
  let state = await chipsState(win);
  while (Date.now() < deadline && !moved(state)) {
    await wait(50);
    state = await chipsState(win);
  }
  await twoPaints(win);
  return true;
}

/** Pick a translation from the select, the way a thumb does. */
async function switchVersion(win, versionId) {
  const applied = await pageEval(win, `(() => {
    const select = document.getElementById('version');
    if (![...select.options].some((option) => option.value === ${JSON.stringify(versionId)})) return null;
    select.value = ${JSON.stringify(versionId)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value;
  })()`);
  await wait(250);
  return applied;
}

/** The chips, waiting for the row to reach an expected set. The repaint follows
    a fetch, so it is awaited; nothing typed here could have caused it. */
async function waitForChips(win, expected, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  let state = await chipsState(win);
  while (Date.now() < deadline && JSON.stringify(state.chips) !== JSON.stringify(expected)) {
    await wait(100);
    state = await chipsState(win);
  }
  return state;
}

/** Leave the box and come back to it, the way a thumb does. */
async function refocusSearch(win) {
  const info =   await pageEval(win, `(() => {
    const q = document.getElementById('q');
    q.blur();
    const blurred = document.activeElement !== q;
    q.focus();
    return { blurred, focused: document.activeElement === q, value: q.value };
  })()`);
  /* Kept as a window, not a wait for a render: the rule under test is that
     refocusing offers no row, so time must pass in which it could have
     appeared. Nothing else here is being drawn. */
  await wait(400);
  return info;
}

/* An Electron main process does not leave on process.exit() alone: the app it
   keeps alive outlives the call and the file carries on to the line after it.
   That is how a run with checks to report still printed "all checks passed"
   and exited 0, so the failures were only ever visible in the output. app.exit()
   is the way out, as verify-crew-voice's finish() is. */
function finish(code) {
  try { app.exit(code); } catch { /* not running under Electron */ }
  process.exit(code);
}

(async () => {
  const port = await findPort();
  if (!port) {
    console.error('Remote books FAILED: no server on 8942-8949 accepted this process\'s token.');
    finish(1);
    return;
  }
  console.log(`phone chips against the app's own server on port ${port}`);

  /* The server's answer, fetched the way the page fetches it: token and all. */
  const shelf = await request(port, '/api/bible/books?versionId=KJV', { 'x-bsp-token': TOKEN });
  let books = [];
  try {
    books = JSON.parse(shelf.body).books;
  } catch { /* reported below */ }
  check(
    'the server answers the book list behind its token',
    shelf.status === 200 && Array.isArray(books) && books.length === 66,
    `${shelf.status}, ${Array.isArray(books) ? books.length : 'no'} books`,
  );
  check(
    'a tokenless request is still refused',
    (await request(port, '/api/bible/books?versionId=KJV')).status === 401,
    'the list must not be readable without the token',
  );

  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    width: 390,
    height: 844,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  const pageErrors = [];
  win.webContents.on('console-message', (...args) => {
    const message = args.map((part) => (typeof part === 'string' ? part : '')).join(' ');
    if (/error|not a function|undefined/i.test(message)) pageErrors.push(message.slice(0, 200));
  });
  await win.loadURL(`http://127.0.0.1:${port}/remote.html?token=${TOKEN}`);
  check('the phone page is served to an authorized client', await waitForPage(win), 'the search box never appeared');

  /* "jo": the chips must be the server's own books, in its own order. */
  await clearAndType(win, 'jo');
  let state = await chipsState(win);
  const expectedJo = books.filter((book) => foldName(book.name).startsWith('jo')).map((book) => book.name);
  check('typing jo lists the books the server says start with jo',
    JSON.stringify(state.chips) === JSON.stringify(expectedJo) && expectedJo.length > 1,
    `chips ${JSON.stringify(state.chips)} vs server ${JSON.stringify(expectedJo)}`);
  check('the chips are on screen above the search box', !state.hidden, 'the row stayed hidden');
  /* Several books still fit: a completion would be a guess, so none is drawn. */
  const ambiguous = await ghostState(win);
  check('a prefix that fits several books shows no preview',
    ambiguous && ambiguous.hidden, JSON.stringify(ambiguous));

  /* Tapping one fills the name and puts the chips away. */
  const tapped = await tapChip(win, 'Jonah');
  state = await chipsState(win);
  check('tapping a chip fills in the name', tapped && state.value === 'Jonah ', `value ${JSON.stringify(state.value)}`);
  check('the chips step aside once a name is taken', state.hidden, `chips ${JSON.stringify(state.chips)}`);

  /* The point of this change: coming back to the box does not re-offer it. */
  const backAgain = await refocusSearch(win);
  state = await chipsState(win);
  check('refocusing after a name is accepted leaves the chips down',
    state.hidden && state.value === 'Jonah ',
    `${JSON.stringify({ ...state, backAgain, pageErrors })}`);


  /* A part-typed name does come back — this is a rule about names already
     accepted, not about silence after the first tap. */
  await clearAndType(win, 'j');
  await refocusSearch(win);
  state = await chipsState(win);
  check('a part-typed name still offers its chips on refocus',
    !state.hidden && state.chips.includes('Joel'),
    `hidden ${state.hidden}, chips ${JSON.stringify(state.chips)}`);

  /* Numbered books, again from the server's list rather than a local one. */
  await clearAndType(win, '1 ');
  state = await chipsState(win);
  const expectedOne = books.filter((book) => foldName(book.name).startsWith('1')).map((book) => book.name);
  check('typing "1 " lists the numbered books from the server',
    JSON.stringify(state.chips) === JSON.stringify(expectedOne) && expectedOne.length > 1,
    `chips ${JSON.stringify(state.chips)} vs server ${JSON.stringify(expectedOne)}`);

  /* Space finishes a name only the letters can mean, then stays quiet. */
  await clearAndType(win, 'ecc ');
  state = await chipsState(win);
  check('space completes ecc to Ecclesiastes', state.value === 'Ecclesiastes ', `value ${JSON.stringify(state.value)}`);
  const backToEcc = await refocusSearch(win);
  state = await chipsState(win);
  check('and refocusing after it leaves the chips down', state.hidden && state.value === 'Ecclesiastes ',
    `${JSON.stringify({ ...state, backToEcc, pageErrors })}`);

  /* The ghost: the rest of the name, drawn faintly after the typed letters —
     the desk's own preview, now on the phone. */
  await clearAndType(win, 'ecc');
  let ghost = await ghostState(win);
  check('the rest of the book name is previewed while typing',
    ghost && !ghost.hidden && ghost.text === 'lesiastes', JSON.stringify(ghost));
  check('the preview starts where the typed text ends',
    ghost && Math.abs(ghost.offset) <= 2, JSON.stringify(ghost));
  check('the preview is fainter than the typed text',
    ghost && ghost.colour !== ghost.typedColour, JSON.stringify(ghost));
  await clearAndType(win, 'ecc ');
  ghost = await ghostState(win);
  check('the preview goes once the name is accepted', ghost && ghost.hidden, JSON.stringify(ghost));

  /* Two letters are a word as often as a book — "am", "he", "is" — and the
     desk waits for a third before it names anything. So does the phone. */
  await clearAndType(win, 'am');
  ghost = await ghostState(win);
  check('two letters preview no book, as on the desk', ghost && ghost.hidden, JSON.stringify(ghost));
  await clearAndType(win, 'am ');
  state = await chipsState(win);
  check('and a space after two letters leaves the word as typed',
    state.value === 'am ', `value ${JSON.stringify(state.value)}`);

  /* An optional leading book number is previewed with the rest of the name. */
  await clearAndType(win, '1 the');
  ghost = await ghostState(win);
  check('numbered books preview too',
    ghost && !ghost.hidden && ghost.text === 'ssalonians', JSON.stringify(ghost));

  /* A translation change repaints the row that is already up: the names on it
     are the new translation's, and no keystroke went in between. The second
     translation is found through the server's own lists, so the check does not
     depend on this file knowing which translation is which language. */
  const versionList = await request(port, '/api/bible/versions', { 'x-bsp-token': TOKEN });
  let otherId = null;
  let otherBooks = [];
  try {
    for (const version of JSON.parse(versionList.body).versions || []) {
      if (version.id === 'KJV') continue;
      const answer = await request(port, `/api/bible/books?versionId=${encodeURIComponent(version.id)}`, { 'x-bsp-token': TOKEN });
      const list = JSON.parse(answer.body).books;
      if (!Array.isArray(list) || !list.length) continue;
      if (JSON.stringify(list.map((book) => book.name)) === JSON.stringify(books.map((book) => book.name))) continue;
      otherId = version.id;
      otherBooks = list;
      break;
    }
  } catch { /* reported below */ }
  check('the server offers a translation that names the books differently',
    Boolean(otherId), `${versionList.status}, no differing book list`);

  /* One book left belongs to the ghost, not the row: the box previews the
     name and Space takes it, so no chip is drawn for it. */
  await clearAndType(win, 'gen');
  state = await chipsState(win);
  const kjvGen = books.filter((book) => foldName(book.name).startsWith('gen')).map((book) => book.name);
  check('a prefix only one book can be leaves the row down',
    kjvGen.length === 1 && state.hidden,
    `kjv gen ${JSON.stringify(kjvGen)}, hidden ${state.hidden}, chips ${JSON.stringify(state.chips)}`);
  ghost = await ghostState(win);
  check('and the box previews that book instead',
    ghost && !ghost.hidden && ghost.text === kjvGen[0].slice('gen'.length),
    JSON.stringify(ghost));

  /* The row itself, in a prefix several books fit — the names have to follow
     the translation on screen. */
  await clearAndType(win, 'j');
  state = await chipsState(win);
  const kjvJ = books.filter((book) => foldName(book.name).startsWith('j')).map((book) => book.name).slice(0, 8);
  check('typing j lists the books it could be',
    !state.hidden && JSON.stringify(state.chips) === JSON.stringify(kjvJ),
    `chips ${JSON.stringify(state.chips)} vs server ${JSON.stringify(kjvJ)}`);

  if (otherId) {
    const otherJ = otherBooks.filter((book) => foldName(book.name).startsWith('j')).map((book) => book.name).slice(0, 8);
    const switched = await switchVersion(win, otherId);
    state = await waitForChips(win, otherJ);
    check('switching translation repaints the chips with no keystroke',
      switched === otherId && JSON.stringify(state.chips) === JSON.stringify(otherJ)
        && JSON.stringify(otherJ) !== JSON.stringify(kjvJ),
      `switched ${JSON.stringify(switched)}, chips ${JSON.stringify(state.chips)} vs ${otherId} ${JSON.stringify(otherJ)}`);
    check('the row stays up through the switch and its chips still work',
      !state.hidden && await tapChip(win, otherJ[0] || ''),
      `hidden ${state.hidden}, chips ${JSON.stringify(state.chips)}`);
    state = await chipsState(win);
    check('a chip in the new translation fills in its own name',
      state.value === `${otherJ[0]} ` && state.hidden,
      `value ${JSON.stringify(state.value)}, chips ${JSON.stringify(state.chips)}`);

    /* The other half of it: a row that is down is not opened by a switch. */
    await switchVersion(win, 'KJV');
    state = await chipsState(win);
    check('a translation change leaves a row that is down down',
      state.hidden && state.value === `${otherJ[0]} `,
      `hidden ${state.hidden}, value ${JSON.stringify(state.value)}, chips ${JSON.stringify(state.chips)}`);
  }

  /* A chapter number means the operator has moved on to the reference. */
  await clearAndType(win, 'Joel 3');
  state = await chipsState(win);
  check('a chapter number puts the chips away', state.hidden && state.chips.length === 0,
    `hidden ${state.hidden}, chips ${JSON.stringify(state.chips)}`);
  const referenceGhost = await ghostState(win);
  check('a chapter number draws no book preview',
    referenceGhost && referenceGhost.hidden, JSON.stringify(referenceGhost));

  win.destroy();
  fs.rmSync(userData, { recursive: true, force: true });
  if (failures.length) {
    console.error(`remote-books: ${failures.length} check(s) failed`);
    finish(1);
    return;
  }
  console.log('remote-books: all checks passed');
  finish(0);
})().catch((err) => {
  console.error('remote-books FAILED:', err?.message || err);
  finish(1);
});
