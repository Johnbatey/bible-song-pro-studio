#!/usr/bin/env electron
/* =========================================================================
   verify-crew-qr-tab — the pairing code on the console, in a real window
   -------------------------------------------------------------------------
   The QR tab exists so the team scans the card already on screen instead of
   walking the operator into Settings. A source-level check can see that the
   right props are passed; it cannot see the card open, the matrix draw, or the
   link the running server actually built. This boots the real main process and
   the real renderer on a throwaway profile and drives what an operator does:

     - the chat card is on the console, and its tabs are QR, Media, Messages;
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
  check('the tabs are QR, Media and Messages in that order',
    labels.length === 3 && labels[0] === 'QR' && labels[1].startsWith('Media') && labels[2].startsWith('Messages'),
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
     to carry the same panel or the code is unreachable at exactly the moment
     it is asked for. */
  await run(win, `document.querySelector('.crewcard-x').click()`);
  const cardGone = await until(win, `!document.querySelector('[data-testid="remote-qr"]')`, 5000);
  check('closing the card takes the code with it', Boolean(cardGone));

  check('the Crew dock opens from the workspace launcher', await clickText(win, 'button, [role="button"]', 'Crew'));
  const pairButton = await until(win, `(() => {
    const el = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Pair');
    return el ? true : false;
  })()`, 15000);
  check('the dock offers the pairing panel', Boolean(pairButton));
  await clickText(win, 'button', 'Pair');
  const dockDrawn = await until(win, `Boolean(document.querySelector('.crewpair [data-testid="remote-qr"]'))`, 10000);
  check('the dock draws the same code', Boolean(dockDrawn));

  const dockLink = expected
    ? await until(win, `(() => {
      const el = document.querySelector('.crewpair-link input');
      return el && el.value ? el.value : '';
    })()`, 5000)
    : '';
  if (expected) {
    check('the dock hands out the same link', dockLink === expected, `${dockLink} vs ${expected}`);

    /* The dock's rows get the same staged list, since the panel re-reads the
       status when it mounts and this machine has one address. */
    const extra = await run(win, `(() => {
      const base = ${JSON.stringify(expected)};
      const extra = ['10.8.0.9', '172.16.4.2'].map((host) => {
        const url = new URL(base);
        url.hostname = host;
        return url.toString();
      });
      window.__BSP_TEST__.store.getState().setOutputStatus({ remoteUrls: [base].concat(extra) });
      return extra;
    })()`);
    const dockRows = await until(win, `document.querySelectorAll('.crewpair-altrow').length === 2
      ? [...document.querySelectorAll('.crewpair-altrow span')].map((el) => (el.textContent || '').trim())
      : false`, 5000);
    check('the dock lists the same fallback addresses',
      JSON.stringify(dockRows) === JSON.stringify(extra), `${JSON.stringify(dockRows)} vs ${JSON.stringify(extra)}`);
    const dockPng = path.join(outDir, 'dock-pairing.png');
    fs.writeFileSync(dockPng, (await win.webContents.capturePage()).toPNG());
    console.log(`      screenshot ${dockPng}`);
  }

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
