#!/usr/bin/env electron
/* =========================================================================
   verify-settings-renew — the code in Settings pairs when it is looked at
   -------------------------------------------------------------------------
   A countdown is only half the promise. The other half is that the code under
   it is still one a phone can use when its window ends: left on a projector
   overnight, the panel has to have replaced it rather than sit there refusing
   every phone that scans it.

   That cannot be checked by reading the component. It depends on the invite's
   real window, the timer armed for it, the main process minting a new one, and
   the drawn link being the new one — so this boots the real main process and
   renderer on a throwaway profile with a window short enough to wait out, opens
   Settings → Output, and watches what the panel does without being touched:

     - the link on screen changes on its own when its window ends;
     - the new link pairs a phone;
     - the lapsed one does not;
     - the countdown still shows time left afterwards.

   Run: npm run verify:settings-renew   (needs a build in dist/)

   No headless fallback: a runner without a display has not seen the panel.
   ========================================================================= */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

/* Before main.cjs is required, because that is when it reads the window. Only
   shortening is possible, which is what makes waiting an expiry out honest. */
const INVITE_MS = 2500;
process.env.BSP_CREW_INVITE_MS = String(INVITE_MS);

/* A throwaway profile, so the operator's own dock layout and session do not
   decide whether Settings opens on Output. */
const profile = path.join(os.tmpdir(), 'bsp-settings-renew-profile');
fs.rmSync(profile, { recursive: true, force: true });
app.setPath('userData', profile);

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
    await wait(200);
  }
  return false;
}

/* Settings draws the link in its own read-only field, so the field is found by
   what it holds rather than by a label only the card's copy carries. */
const LINK_FIELD = `[...document.querySelectorAll('input[readonly]')]
    .find((el) => (el.value || '').includes('/remote.html'))`;

/* The token the drawn link carries — the credential a phone would send. */
const linkToken = (win) => run(win, `(() => {
  const el = ${LINK_FIELD};
  if (!el || !el.value) return '';
  try { return new URL(el.value).searchParams.get('token') || ''; } catch { return ''; }
})()`);

/* Plain-http origins of the same server, asked of the app rather than taken from
   the link: the link is the secure twin a phone needs for its microphone, and
   its certificate is self-signed, which node's fetch refuses. More than one is
   offered because a machine on several networks ranks them differently. */
const httpOrigins = async (win) => {
  const origins = await run(win, `(async () => {
    const status = await window.BSP.display.getStatus();
    const out = [];
    for (const url of [status && status.remoteUrl, status && status.url]) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'http:' && !out.includes(parsed.origin)) out.push(parsed.origin);
      } catch { /* not an absolute address */ }
    }
    return out;
  })()`).catch(() => null);
  return Array.isArray(origins) ? origins : [];
};

async function pair(origins, token) {
  for (const origin of origins) {
    try {
      const res = await fetch(`${origin}/api/crew/pair?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Settings renew check' }),
      });
      return await res.json();
    } catch { /* try the next address this machine is on */ }
  }
  return { ok: false, error: 'no reachable address for the output server' };
}

async function main() {
  const win = await windowReady();

  /* The bridge answers before the console has drawn its toolbar, so ask for
     the button until it is there rather than once: a busy machine draws it
     after the window is already answering. */
  const opened = await until(win, `(() => {
    const el = [...document.querySelectorAll('button')]
      .find((b) => /settings/i.test(b.getAttribute('aria-label') || b.title || ''));
    if (!el) return false;
    el.click();
    return true;
  })()`, 20000);
  check('Settings opens', Boolean(opened));

  const firstLink = await until(win, `(() => {
    const el = ${LINK_FIELD};
    return el && el.value ? el.value : false;
  })()`, 20000);
  check('Settings draws the code', Boolean(firstLink), String(firstLink));

  const firstToken = await linkToken(win);
  const origins = await httpOrigins(win);
  check('the link carries an invite', Boolean(firstToken), firstToken);
  check('the output server has a plain-http address to pair against', origins.length > 0, origins.join(', '));

  const countdown = await until(win, `(() => {
    const el = document.querySelector('.crewpair-expiry');
    const text = el ? el.innerText : '';
    return /this code (stops pairing in|pairs for)/i.test(text) ? text.trim() : false;
  })()`, 10000);
  check('Settings counts the code down', Boolean(countdown), String(countdown));

  /* Read the code and pair it in one go. This run shortens the invite's window
     to a couple of seconds, so a token read before the countdown was watched
     is often one that has already rotated by the time it is sent — the panel
     rotating on schedule is what the rest of this check proves, not a panel
     that refuses a phone. A 401 here is the rotation landing between the read
     and the send, so read the code on screen again and send that. */
  let firstPairs = await pair(origins, await linkToken(win));
  if (!firstPairs || firstPairs.ok !== true) {
    const retried = await pair(origins, await linkToken(win));
    if (retried && retried.ok === true) console.log('  note  the first code rotated between the read and the send');
    firstPairs = retried;
  }
  check('the code on screen pairs a phone', firstPairs && firstPairs.ok === true, JSON.stringify(firstPairs));

  /* Nothing is clicked from here on: the panel has to renew by itself, once its
     window is over. */
  const renewed = await until(win, `(() => {
    const el = ${LINK_FIELD};
    if (!el || !el.value) return false;
    let token = '';
    try { token = new URL(el.value).searchParams.get('token') || ''; } catch { return false; }
    return token && token !== ${JSON.stringify(firstToken)} ? token : false;
  })()`, INVITE_MS + 20000);
  check('the code renews itself when its window ends', Boolean(renewed), String(renewed || 'unchanged'));

  /* The renewed code, read and sent the same way: what is on screen now. */
  let secondPairs = await pair(origins, await linkToken(win));
  if (!secondPairs || secondPairs.ok !== true) secondPairs = await pair(origins, await linkToken(win));
  check('the renewed code pairs a phone', secondPairs && secondPairs.ok === true, JSON.stringify(secondPairs));

  const lapsedPairs = await pair(origins, firstToken);
  check('the lapsed code no longer pairs', lapsedPairs && lapsedPairs.ok === false, JSON.stringify(lapsedPairs));

  const afterCountdown = await until(win, `(() => {
    const el = document.querySelector('.crewpair-expiry');
    const text = el ? el.innerText : '';
    return /this code (stops pairing in|pairs for)/i.test(text) ? text.trim() : false;
  })()`, 10000);
  check('the countdown reads from the new code', Boolean(afterCountdown), String(afterCountdown));

  if (failures.length > 0) {
    console.log(`settings-renew: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('settings-renew: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
