#!/usr/bin/env electron
/* =========================================================================
   verify-crew-qr-tab — the pairing code on the console, in a real window
   -------------------------------------------------------------------------
   The QR tab exists so the team scans the card already on screen instead of
   walking the operator into Settings. A source-level check can see that the
   right props are passed; it cannot see the card open, the matrix draw, or the
   link the running server actually built. This boots the real main process and
   the real renderer on a throwaway profile and drives what an operator does:

     - the chat card is on the console, and its tabs are QR, Messages, Media;
     - the QR tab draws a real matrix, not an empty square;
     - the link under it is the same secure-first link Settings hands out, and
       it carries /remote.html and this session's token;
     - the other networks this machine is on are listed under the code, in the
       order the main process ranked them, each with its own copy control;
     - the copy control writes the link and says so;
     - the app reports the version package.json names, and Settings shows it.

   Run: npm run verify:crew-qr-tab   (needs a build in dist/)

   There is no headless fallback: a runner without a display has not seen the
   card, so it fails. The CI step supplies the display with xvfb-run.
   ========================================================================= */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const VERSION = require(path.resolve(__dirname, '../package.json')).version;

/* A throwaway profile, so the operator's own dock layout and session do not
   decide whether the card is on screen. */
const profile = path.join(os.tmpdir(), 'bsp-crew-qr-tab-profile');
fs.rmSync(profile, { recursive: true, force: true });
app.setPath('userData', profile);

// Booting the real main process registers the real handlers and the server.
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
        .executeJavaScript('!!(window.BSP && window.BSP.crew && window.BSP.display)')
        .catch(() => false);
      if (hasBridge) return win;
    }
    await wait(300);
  }
  throw new Error(`No window exposed the console bridge. Windows seen: ${seen.join(', ') || 'none'}`);
}

const run = (win, script) => win.webContents.executeJavaScript(script);

async function until(win, expression, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await run(win, expression).catch(() => false);
    if (value) return value;
    await wait(250);
  }
  return false;
}

const clickText = (win, selector, text) => run(win, `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((node) => new RegExp(${JSON.stringify(`^${text}`)}).test((node.textContent || '').trim()));
  if (!el) return false;
  el.click();
  return true;
})()`);

async function main() {
  const win = await windowReady();
  /* The operator's window is the focused one when Copy is pressed. Electron's
     async clipboard requires that focus, so the check has to start where a
     person would. */
  win.show();
  win.focus();
  win.webContents.focus();
  await wait(400);

  /* ── The card ─────────────────────────────────────────────────────────── */

  const fab = await until(win, `Boolean(document.querySelector('.crewcard-fab'))`, 20000);
  check('the chat card launcher is on the console', Boolean(fab));
  if (!fab) throw new Error('No crew chat launcher, so the card could not be opened');

  await run(win, `document.querySelector('.crewcard-fab').click()`);
  const opened = await until(win, `Boolean(document.querySelector('.crewcard'))`);
  check('the card opens', Boolean(opened));
  if (!opened) throw new Error('The chat card did not open');

  const labels = await run(win, `[...document.querySelectorAll('.crewcard-tabs button')]
    .map((b) => (b.textContent || '').trim())`);
  check('the tabs are QR, Messages and Media in that order',
    labels.length === 3 && labels[0] === 'QR' && labels[1] === 'Messages' && labels[2].startsWith('Media'),
    JSON.stringify(labels));

  check('the QR tab is clicked', await clickText(win, '.crewcard-tabs button', 'QR'));
  const drawn = await until(win, `Boolean(document.querySelector('[data-testid="remote-qr"]'))`);
  check('the pairing code is drawn', Boolean(drawn));

  /* A code that renders nothing, or a quiet zone with no modules, still leaves
     an svg behind — so the matrix itself is counted, not just the element. */
  const modules = drawn ? await run(win, `document.querySelectorAll('[data-testid="remote-qr"] rect').length`) : 0;
  check('the code is a real matrix', modules > 100, `${modules} rects`);

  /* ── The link ─────────────────────────────────────────────────────────── */

  const status = await run(win, `window.BSP.display.getStatus()`);
  const expected = status.secureRemoteUrl || status.remoteUrl || '';
  const shown = expected
    ? await until(win, `(() => {
      const el = document.querySelector('.crewpair-link input');
      return el && el.value ? el.value : '';
    })()`)
    : '';

  if (expected) {
    check('the link under the code is the one the server built', shown === expected, `${shown} vs ${expected}`);
    check('the link opens the remote page with this session key',
      /\/remote\.html\?token=[^&]+/.test(shown), shown);
    check('the link is the secure one when this machine made one',
      !status.secureRemoteUrl || /^https:\/\//.test(shown), `${shown} vs ${status.secureRemoteUrl}`);
  } else {
    /* Offline is a real state: the card has to say so rather than show a code
       pointing nowhere. */
    const empty = await until(win, `(() => {
      const el = document.querySelector('.crewpair .crewpair-empty');
      return el ? (el.textContent || '').trim() : '';
    })()`);
    check('with no phone link the card says so instead of drawing a code', Boolean(empty), String(empty));
    check('with no phone link no matrix is drawn', (await run(win, `!document.querySelector('[data-testid="remote-qr"]')`)) === true);
  }

  /* ── The other networks ───────────────────────────────────────────────── */

  let others = (status.remoteUrls || []).filter((url) => url !== expected).slice(0, 2);
  let staged = false;
  if (!others.length && expected) {
    /* A laptop is usually on one network, and so is a CI runner, which would
       leave these rows — and the copy on them — untested everywhere. Stage the
       ranked list the main process builds for a machine on more than one
       network: three addresses, so the two-row cap is exercised as well. */
    const extra = await run(win, `(() => {
      const base = ${JSON.stringify(expected)};
      const extra = ['10.8.0.9', '172.16.4.2', '192.168.56.1'].map((host) => {
        const url = new URL(base);
        url.hostname = host;
        return url.toString();
      });
      window.__BSP_TEST__.store.getState().setOutputStatus({ remoteUrls: [base].concat(extra) });
      return extra;
    })()`);
    others = extra.slice(0, 2);
    staged = true;
    await until(win, `document.querySelectorAll('.crewpair-altrow').length === 2`, 5000);
    console.log('      staged a second network: this machine has only one address');
  }

  /* Chromium refuses a clipboard write from a document that is not focused
     (NotAllowedError), and an operator's click always lands in the focused
     window. A hidden harness window has no focus, so under load these two copy
     checks were reading a refused write as a button that never said "Copied".
     Take the focus the real window has, and fail on not getting it. */
  const focusForCopy = async () => {
    /* A window owns the document's focus only while its application is the
       active one. Focusing the contents alone is refused when another app is
       in front — the operator's browser, or a dev instance left running — so
       this asks the app for the front first, then the contents, and judges the
       state the clipboard actually reads. */
    app.focus({ steal: true });
    win.focus();
    win.webContents.focus();
    return until(win, 'document.hasFocus()', 5000);
  };

  const rows = await run(win, `[...document.querySelectorAll('.crewpair-altrow span')]
    .map((el) => (el.textContent || '').trim())`);
  check('the fallback links are exactly the other ranked addresses',
    JSON.stringify(rows) === JSON.stringify(others), `${JSON.stringify(rows)} vs ${JSON.stringify(others)}`);
  if (staged) {
    check('the list stops at two fallbacks', rows.length === 2, `${rows.length} rows`);
  }
  if (others.length) {
    check('every fallback has a copy control',
      (await run(win, `document.querySelectorAll('.crewpair-altrow button').length`)) === others.length);
    /* The last row, not the first: a copy confirmation keyed to one row would
       otherwise pass while every other row's button does nothing. */
    const last = others.length - 1;
    check('the window can take focus for the clipboard', Boolean(await focusForCopy()), 'document.hasFocus() stayed false');
    await run(win, `document.querySelectorAll('.crewpair-altrow button')[${last}].click()`);
    const label = await until(win, `(() => {
      const el = document.querySelectorAll('.crewpair-altrow button')[${last}];
      return el && el.textContent.trim() === 'Copied' ? 'Copied' : '';
    })()`, 3000);
    check('the last fallback copies and says so', Boolean(label), String(label));
  } else {
    console.log('  ..   only one address on this machine, so no fallbacks to list');
  }

  /* ── Copy ─────────────────────────────────────────────────────────────── */

  const copyLabel = await run(win, `document.querySelector('.crewpair-link button').textContent.trim()`);
  check('the copy control starts unsaid', copyLabel === 'Copy', copyLabel);
  check('the window can take focus for the clipboard again', Boolean(await focusForCopy()), 'document.hasFocus() stayed false');
  await run(win, `document.querySelector('.crewpair-link button').click()`);
  const copied = await until(win, `(() => {
    const el = document.querySelector('.crewpair-link button');
    return el && el.textContent.trim() === 'Copied' ? 'Copied' : '';
  })()`, 3000);
  check('the copy control wrote the link and says so', Boolean(copied), String(copied));
  if (!copied) {
    const why = await run(win, `navigator.clipboard.writeText('probe').then(() => 'ok', (err) => String(err && err.name))
      .then((answer) => ({ answer, focused: document.hasFocus() }))`);
    console.log(`      clipboard probe: ${JSON.stringify(why)}`);
  }

  /* ── Evidence ─────────────────────────────────────────────────────────── */

  const outDir = path.join(process.cwd(), 'artifacts', 'crew-qr-tab');
  fs.mkdirSync(outDir, { recursive: true });
  const png = path.join(outDir, 'qr-tab.png');
  fs.writeFileSync(png, (await win.webContents.capturePage()).toPNG());
  console.log(`      screenshot ${png}`);

  /* ── The dock, with the card closed ───────────────────────────────────── */

  /* The card's launcher is hidden while the Crew dock is open, so the dock has
     to carry the same three views or the code is unreachable at exactly the
     moment it is asked for. */
  await run(win, `document.querySelector('.crewcard-x').click()`);
  const cardGone = await until(win, `!document.querySelector('[data-testid="remote-qr"]')`, 5000);
  check('closing the card takes the code with it', Boolean(cardGone));

  check('the Crew dock opens from the workspace launcher', await clickText(win, 'button, [role="button"]', 'Crew'));
  const dockViews = await until(win, `(() => {
    const labels = [...document.querySelectorAll('button')]
      .map((b) => (b.textContent || '').trim())
      .filter((text) => ['QR', 'Messages', 'Media'].includes(text));
    return labels.length === 3 ? labels : false;
  })()`, 15000);
  check('the dock offers the card\u2019s three views, in its order',
    JSON.stringify(dockViews) === JSON.stringify(['QR', 'Messages', 'Media']), JSON.stringify(dockViews));

  await clickText(win, 'button', 'QR');
  const dockDrawn = await until(win, `Boolean(document.querySelector('.crewpair [data-testid="remote-qr"]'))`, 10000);
  check('the dock draws the same code', Boolean(dockDrawn));

  const dockLink = expected
    ? await until(win, `(() => {
      const el = document.querySelector('.crewpair-link input');
      return el && el.value ? el.value : '';
    })()`, 5000)
    : '';
  check('the dock hands out the same link', dockLink === expected, `${dockLink} vs ${expected}`);

  /* The code is an invite with a window, so the window is stated next to it. */
  const countdown = await until(win,
    `document.body.innerText.includes('This code stops pairing in')`, 5000);
  check('the dock says how long the code still pairs for', Boolean(countdown));

  /* ── A phone pairs, and the desk can take it away ─────────────────────── */

  const invite = expected ? new URL(expected).searchParams.get('token') : '';
  const base = `http://127.0.0.1:${status.port}`;
  const pairPhone = (key, name) => fetch(`${base}/api/crew/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-bsp-token': invite },
    body: JSON.stringify({ invite, key, name }),
  }).then((res) => res.json());

  const first = await pairPhone('phone-ci-one', 'CI One');
  check('a phone pairs from the code and is handed its own credential',
    Boolean(first.ok && first.token && first.token !== invite), JSON.stringify(first).slice(0, 140));
  const withCredential = await fetch(`${base}/api/status`, { headers: { 'x-bsp-token': first.token } });
  check('the phone\u2019s own credential opens the API', withCredential.status === 200, `${withCredential.status}`);

  const listedName = await until(win, `document.querySelectorAll('.crewpair-list li').length === 1
    ? (document.querySelector('.crewpair-name') || {}).textContent : ''`, 8000);
  check('the dock lists the phone that just paired', String(listedName || '').trim() === 'CI One', String(listedName));

  const listedPng = path.join(outDir, 'dock-pairing.png');
  fs.writeFileSync(listedPng, (await win.webContents.capturePage()).toPNG());
  console.log(`      screenshot ${listedPng}`);

  check('the dock offers a revoke beside it', await run(win, `(() => {
    const button = document.querySelector('.crewpair-list button');
    if (!button) return false;
    button.click();
    return true;
  })()`));
  const emptied = await until(win, `document.querySelectorAll('.crewpair-list li').length === 0`, 8000);
  check('revoking forgets the phone', Boolean(emptied));
  const revoked = await fetch(`${base}/api/status`, { headers: { 'x-bsp-token': first.token } });
  check('the revoked credential stops working at once', revoked.status === 401, `${revoked.status}`);

  /* Locking is every phone at once, and a code that has to be asked for again:
     the invite that paired those two must not pair a third. */
  const second = await pairPhone('phone-ci-one', 'CI One');
  const third = await pairPhone('phone-ci-two', 'CI Two');
  await until(win, `document.querySelectorAll('.crewpair-list li').length === 2`, 8000);
  await clickText(win, 'button', 'Lock crew link');
  await clickText(win, 'button', 'Lock all?');
  const locked = await until(win, `document.querySelectorAll('.crewpair-list li').length === 0`, 8000);
  check('locking clears every paired phone', Boolean(locked));
  const afterLock = await fetch(`${base}/api/status`, { headers: { 'x-bsp-token': second.token } });
  const thirdAfter = await fetch(`${base}/api/status`, { headers: { 'x-bsp-token': third.token } });
  check('a locked link leaves no credential working',
    afterLock.status === 401 && thirdAfter.status === 401, `${afterLock.status}/${thirdAfter.status}`);
  const freshStatus = await until(win, `(async () => {
    const fresh = await window.BSP.display.getStatus();
    const token = new URL(fresh.secureRemoteUrl || fresh.remoteUrl).searchParams.get('token');
    return token && token !== ${JSON.stringify(invite)} ? { token, port: fresh.port } : false;
  })()`, 8000);
  const freshInvite = freshStatus ? freshStatus.token : '';
  const freshPort = freshStatus ? freshStatus.port : 0;
  check('locking issues a new code', Boolean(freshInvite), String(freshInvite).slice(0, 12));
  const staleInvite = await fetch(`${base}/api/status`, { headers: { 'x-bsp-token': invite } });
  check('the old code cannot pair after a lock', staleInvite.status === 401, `${staleInvite.status}`);

  /* ── The page itself, as a phone loads it ─────────────────────────────── */

  /* The desk's half of pairing is only half the feature: the phone has to
     trade the code for a credential, drop the code from its own address bar,
     keep working on a reload without one, and lose access when revoked. */
  const phone = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } });
  await phone.loadURL(`http://127.0.0.1:${freshPort}/remote.html?token=${freshInvite}`);
  await wait(1200);
  const phoneToken = await phone.webContents.executeJavaScript(
    `localStorage.getItem('bsp.remote.crew.token') || ''`,
  ).catch(() => '');
  check('the phone page trades the code for a credential of its own',
    Boolean(phoneToken) && phoneToken !== freshInvite, String(phoneToken).slice(0, 10));
  const phoneSearch = await phone.webContents.executeJavaScript('location.search').catch(() => '?');
  check('the code does not stay in the phone\u2019s address bar',
    !String(phoneSearch).includes('token='), String(phoneSearch));
  const listedAfterPage = await until(win, `document.querySelectorAll('.crewpair-list li').length >= 1`, 8000);
  check('the desk sees the page pair itself', Boolean(listedAfterPage));

  /* A reload, with the invite gone from the URL: the credential it keeps is
     what has to keep it on the desk. */
  await phone.webContents.reload();
  await wait(1200);
  const reloaded = await until(phone, `fetch('/api/status', {
    headers: { 'x-bsp-token': localStorage.getItem('bsp.remote.crew.token') || '' },
  }).then((res) => res.status)`, 8000);
  check('a reload keeps the phone paired', reloaded === 200, `${reloaded}`);

  await run(win, `(() => {
    const button = [...document.querySelectorAll('.crewpair-list li')]
      .find((row) => (row.textContent || '').length)
      ?.querySelector('button');
    if (button) button.click();
    return Boolean(button);
  })()`);
  const phoneLost = await until(phone, `localStorage.getItem('bsp.remote.crew.token') === null`, 8000);
  check('revoking reaches the phone and drops its credential', Boolean(phoneLost));
  phone.destroy();

  /* The dock's third view is what the team sent along with the words. */
  await clickText(win, 'button', 'Media');
  const mediaView = await until(win, `document.body.innerText.includes('Nothing is on air until')`, 5000);
  check('the dock\u2019s Media view lists what was attached', Boolean(mediaView));

  /* ── Settings shows the same code, and the same two things about it ───── */

  /* The dock is closed first: it draws the same details, so a check that read
     its copy would pass without Settings rendering anything at all. */
  await run(win, `window.__BSP_TEST__.store.getState().setOpenDockIds([])`);
  await wait(400);

  /* Pair once more, so the list the check below reads has a phone in it. */
  await fetch(`${base}/api/crew/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-bsp-token': freshInvite },
    body: JSON.stringify({ invite: freshInvite, key: 'phone-ci-settings', name: 'CI Settings' }),
  }).then((res) => res.json());

  /* ── The version ──────────────────────────────────────────────────────── */

  const reported = await run(win, `window.BSP.version()`);
  check('the app reports the version package.json names', reported === VERSION, `${reported} vs ${VERSION}`);

  const settings = await run(win, `(() => {
    const el = [...document.querySelectorAll('button')]
      .find((b) => /settings/i.test(b.getAttribute('aria-label') || b.title || ''));
    if (!el) return false;
    el.click();
    return true;
  })()`);
  check('Settings opens', settings);
  const footer = await until(win, `(() => {
    const el = [...document.querySelectorAll('span')]
      .find((s) => /^v\\d+\\.\\d+\\.\\d+$/.test((s.textContent || '').trim()));
    return el ? el.textContent.trim() : '';
  })()`, 15000);
  check('Settings shows that same version', footer === `v${VERSION}`, `${footer || 'nothing'} vs v${VERSION}`);

  /* Settings opens on Output, where the link lives: the two things the panel
     has to say about it are the code's window and the phones it paired. */
  /* Case-insensitive on the heading: its style uppercases it, and innerText
     reports the rendered text. */
  const settingsPairing = await until(win, `(() => {
    const text = document.body.innerText;
    const list = /paired phones/i.test(text);
    const countdown = /this code (stops pairing in|pairs for 10 minutes)/i.test(text);
    return list && countdown ? 'both' : false;
  })()`, 12000);
  check('Settings counts the code down and lists the paired phones', Boolean(settingsPairing));
  const settingsName = await until(win, `document.body.innerText.includes('CI Settings') ? 'yes' : ''`, 5000);
  check('Settings lists the phone that paired', Boolean(settingsName));

  const settingsPng = path.join(outDir, 'settings-pairing.png');
  fs.writeFileSync(settingsPng, (await win.webContents.capturePage()).toPNG());
  console.log(`      screenshot ${settingsPng}`);

  if (failures.length > 0) {
    console.log(`crew-qr-tab: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('crew-qr-tab: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
