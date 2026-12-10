#!/usr/bin/env electron
/* ── The logo hold, end to end ──────────────────────────────────────────────
 *
 * LOGO is a hold, not a one-shot clear: the room's screens show the standby
 * logo, and whatever is sent while it is up waits behind it — on the audience
 * output, on the stage's program pane, and off the NDI feed — until LOGO is
 * pressed again. CLEAR then removes the hold along with the scene, the alert
 * and blackout.
 *
 * That claim spans three processes and three pages, so this boots the real app
 * in a throwaway profile, sets a real standby logo and a theme motion clip in
 * its media library, and drives the operator's own buttons. A mocked surface
 * could agree with the rule in advance; only the running app shows that the
 * rule is what reaches the screens.
 *
 * The browser output is checked too: /display.html is what an OBS Browser
 * Source or a second machine loads, and it gets the same state over WebSocket
 * and poll rather than over IPC. It is opened during the hold, like a browser
 * source added mid-service.
 *
 * Three holds that are not the same shape as the first are covered at the end:
 * no standby logo configured (the theme ground is the hold), a video standby
 * logo (the logo is a clip that must play above the theme's), and blackout
 * raised over a hold (blackout wins on the display and on the branded feed).
 *
 * It also pins the feed edge cases found the first time this was run by hand:
 *   - a feed opened *during* a hold starts empty (or logo-only with branding
 *     allowed), not with the hidden verse it would otherwise inherit;
 *   - a theme motion clip keeps playing behind the logo instead of freezing;
 *   - an alert raised under blackout stays off the feed, while an alert with
 *     nothing else live still goes out.
 *
 * Run: npm run verify:logo-hold   (builds dist/, then opens the outputs briefly)
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { headlessReason, reportHeadless } = require('./headless-desktop.cjs');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'artifacts', 'logo-hold');

for (const page of ['index.html', 'audience-display.html', 'stage-display.html']) {
  if (!fs.existsSync(path.join(DIST, page))) {
    console.error(`logo-hold: dist/${page} is missing — run npm run build:renderer first`);
    process.exit(1);
  }
}

/* A profile of this check's own: the operator's saved standby logo and theme
   must not decide the result. Old runs are removed now; this one goes on the
   next run, because the app is still writing it as it quits. */
for (const entry of fs.readdirSync(os.tmpdir())) {
  if (!entry.startsWith('bsp-logo-hold-')) continue;
  try { fs.rmSync(path.join(os.tmpdir(), entry), { recursive: true, force: true }); } catch { /* best effort */ }
}
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-logo-hold-'));
app.setPath('userData', profile);

const LOGO_ID = 'logo-hold-logo';
const VIDEO_ID = 'logo-hold-theme-video';
const STANDBY_VIDEO_ID = 'logo-hold-standby-video';
/* The only fixture in this run with a soundtrack: the claim at the end is
   about the room hearing the scene, which needs sound to lose. */
const AUDIO_VIDEO_ID = 'logo-hold-audio-video';
/* A YouTube scene has no media element to keep: its sound is inside the embed,
   so the hold mounts the embed again. This is the URL it is given. */
const YOUTUBE_ID = 'aqz-KE-bpKQ';
const YOUTUBE_URL = `https://www.youtube.com/watch?v=${YOUTUBE_ID}`;
const FEED_ID = 'logo-hold-feed';
const VERSE = {
  id: 'logo-hold-verse',
  name: 'Psalm 23:1',
  type: 'bible',
  content: { text: 'The LORD is my shepherd; I shall not want.', reference: 'Psalm 23:1', version: 'KJV' },
};
const VERSE_TEXT = VERSE.content.text;
const ALERT_TEXT = 'Nursery Call #402';
const ALERT = { id: 'logo-hold-alert', text: ALERT_TEXT, type: 'announcement', position: 'top', duration: 0 };

/* The library entries are seeded before main starts, so the media service reads
   a complete index. A solid magenta logo makes "is the logo covering the
   verse?" a pixel count rather than a guess. */
const mediaDir = path.join(profile, 'media');
fs.mkdirSync(mediaDir, { recursive: true });
const logoPath = path.join(mediaDir, 'church-logo.svg');
fs.writeFileSync(
  logoPath,
  '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">'
  + '<rect width="1920" height="1080" fill="#ff00ff"/>'
  + '<text x="960" y="530" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" '
  + 'font-size="150" font-weight="700" fill="#ffffff">CHURCH LOGO</text>'
  + '<text x="960" y="670" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" '
  + 'font-size="60" letter-spacing="14" fill="#ffffff">STANDBY</text>'
  + '</svg>',
);
const videoPath = path.join(ROOT, 'public/fixtures/display-video-fixture.mp4');
const audioVideoPath = path.join(ROOT, 'public/fixtures/display-audio-fixture.mp4');
fs.writeFileSync(
  path.join(mediaDir, 'index.json'),
  JSON.stringify([
    {
      id: VIDEO_ID,
      sourcePath: videoPath,
      name: 'Logo Hold Theme Video',
      type: 'video',
      size: fs.statSync(videoPath).size,
      addedAt: Date.now(),
      url: `/media/${VIDEO_ID}`,
    },
    {
      id: LOGO_ID,
      sourcePath: logoPath,
      name: 'Church Logo',
      type: 'image',
      size: fs.statSync(logoPath).size,
      addedAt: Date.now(),
      url: `/media/${LOGO_ID}`,
    },
    {
      id: STANDBY_VIDEO_ID,
      sourcePath: videoPath,
      name: 'Standby Motion Logo',
      type: 'video',
      size: fs.statSync(videoPath).size,
      addedAt: Date.now(),
      url: `/media/${STANDBY_VIDEO_ID}`,
    },
    {
      id: AUDIO_VIDEO_ID,
      sourcePath: audioVideoPath,
      name: 'Logo Hold Audio',
      type: 'video',
      size: fs.statSync(audioVideoPath).size,
      addedAt: Date.now(),
      url: `/media/${AUDIO_VIDEO_ID}`,
    },
  ], null, 2),
);

// The real main process, its handlers and its windows.
require(path.join(ROOT, 'src/electron/main.cjs'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const liveWindows = () => BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
const urlOf = (win) => { try { return win.webContents.getURL(); } catch { return ''; } };
const run = (win, code) => win.webContents.executeJavaScript(code);

async function until(fn, ms, label) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < ms) {
    try { last = await fn(); } catch { last = null; }
    if (last) return last;
    await wait(100);
  }
  throw new Error(`timed out after ${ms}ms waiting for ${label}`);
}

async function did(fn, ms) {
  try { await until(fn, ms); return true; } catch { return false; }
}

/* Magenta share of a capture. The logo is the only magenta in the run, so a
   frame that is mostly magenta is the logo covering the surface — which no
   amount of "the image element is present" would prove. */
function magentaShare(buffer) {
  let hit = 0;
  for (let i = 0; i < buffer.length; i += 4) {
    const b = buffer[i];
    const g = buffer[i + 1];
    const r = buffer[i + 2];
    if (r > 170 && b > 170 && g < 90) hit += 1;
  }
  return hit / Math.max(1, buffer.length / 4);
}

/* Bright pixels, for the blackout frame: an alert painted over the overlay
   would leave its white text and orange border in the capture. */
function brightShare(buffer) {
  let hit = 0;
  for (let i = 0; i < buffer.length; i += 4) {
    if (buffer[i] + buffer[i + 1] + buffer[i + 2] > 72) hit += 1;
  }
  return hit / Math.max(1, buffer.length / 4);
}

const results = [];
let failures = 0;
function check(label, ok, detail) {
  if (ok) {
    console.log(`  ok   ${label}`);
    results.push(label);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
}

async function capture(win, name) {
  const shot = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, name), shot.toPNG());
  return shot;
}

/* What a surface is painting, read from the page rather than the store: the
   claim is about the screen, so the screen is what is asked. */
function surfaceReading(win, selector) {
  return run(win, `(() => {
    const surface = document.querySelector(${JSON.stringify(selector)});
    if (!surface) return null;
    const box = surface.getBoundingClientRect();
    const readVideo = (video) => ({
      src: video.currentSrc || video.src || '',
      paused: video.paused,
      loop: video.loop,
      time: video.currentTime,
      ready: video.readyState,
      z: Number(getComputedStyle(video).zIndex) || 0,
    });
    const images = Array.from(surface.querySelectorAll('img'))
      .map((image) => image.getAttribute('src') || '');
    const videos = Array.from(surface.querySelectorAll('video')).map(readVideo);
    /* The first element at the centre of the surface. capturePage omits video
       layers, so this is how a video logo is shown to actually be on screen. */
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return {
      text: (surface.innerText || '').replace(/\\s+/g, ' ').trim(),
      logo: images[0] || '',
      images,
      video: videos[0] || null,
      videos,
      top: top
        ? (top.tagName === 'VIDEO'
          ? 'video:' + (top.currentSrc || top.src || '').split('/').pop()
          : top.tagName)
        : '',
      blackout: Boolean(surface.querySelector('.program-blackout')),
    };
  })()`);
}

/* The feed window's own retained state, fetched from inside the feed — this is
   the request that used to answer with the raw display state. */
function readFeed(feed) {
  return run(feed, `(async () => {
    let state = null;
    try { state = await window.BSP.display.getState(); } catch (error) { state = { error: String(error) }; }
    const surface = document.querySelector('.program-surface');
    const images = surface
      ? Array.from(surface.querySelectorAll('img')).map((image) => image.getAttribute('src') || '')
      : [];
    const videos = surface
      ? Array.from(surface.querySelectorAll('video')).map((video) => ({
        src: video.currentSrc || video.src || '',
        paused: video.paused,
        ready: video.readyState,
      }))
      : [];
    return {
      text: (document.body.innerText || '').replace(/\\s+/g, ' ').trim(),
      logo: images[0] || '',
      images,
      videos,
      blackout: Boolean(surface && surface.querySelector('.program-blackout')),
      state: state ? {
        scene: state.scene || null,
        alert: state.activeAlert || null,
        theme: state.theme || null,
        logoActive: Boolean(state.logoActive),
        blackout: Boolean(state.blackout),
      } : null,
    };
  })()`);
}

/* What each video element on a surface is doing with sound. `decoded` is the
   only field that proves a soundtrack is being decoded rather than a <video>
   sitting on the page silent; `paints` says whether it is part of the picture,
   and `time` is the clip's own playhead, so a clip that carried on can be told
   from one that started over. */
function audioReading(win) {
  return run(win, `(() => {
    const surface = document.querySelector('.program-surface');
    if (!surface) return [];
    return Array.from(surface.querySelectorAll('video')).map((video) => ({
      src: (video.currentSrc || video.src || '').split('/').pop(),
      paused: video.paused,
      time: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      muted: video.muted,
      decoded: video.webkitAudioDecodedByteCount || 0,
      paints: getComputedStyle(video).opacity !== '0'
        && video.getBoundingClientRect().width > 2,
    }));
  })()`);
}

/* What each iframe on a surface is showing and how much of the picture it
   takes. YouTube's sound cannot be read from here — the player is cross-origin
   — so a held embed is proven by being mounted, unmuted and out of the frame;
   that is also what tells a hold that kept it from one that dropped it. */
function iframeReading(win) {
  return run(win, `(() => {
    const surface = document.querySelector('.program-surface');
    if (!surface) return [];
    return Array.from(surface.querySelectorAll('iframe')).map((frame) => {
      const src = frame.getAttribute('src') || '';
      const box = frame.getBoundingClientRect();
      const style = getComputedStyle(frame);
      return {
        src,
        probe: frame.dataset.holdProbe || '',
        muted: /[?&]mute=1(?:&|$)/.test(src),
        width: Math.round(box.width),
        height: Math.round(box.height),
        paints: style.opacity !== '0' && box.width > 2,
      };
    });
  })()`);
}

async function setContent(operator, { verse = true, alert = true, blackout = false } = {}) {
  await run(operator, `(() => {
    const store = window.__BSP_TEST__.store;
    const state = store.getState();
    if (${verse}) state.setCurrentScene(${JSON.stringify(VERSE)});
    if (${alert}) state.triggerAlert(${JSON.stringify(ALERT)});
    state.setBlackout(${blackout});
    return true;
  })()`);
}

async function clearEverything(operator) {
  await run(operator, `document.querySelector('.titlebar-clear-btn').click()`);
  return until(
    () => run(operator, `(() => {
      const s = window.__BSP_TEST__.store.getState();
      return s.logoActive === false
        && s.display.currentScene === null
        && s.activeAlert === null
        && s.display.blackout === false
        && document.querySelector('.titlebar-live-btn').innerText.trim() === 'STANDBY';
    })()`),
    6000,
    'CLEAR to empty the program, alert, blackout and hold',
  );
}

let sawOperatorWindow = false;

(async () => {
  try {
    await app.whenReady();
    fs.mkdirSync(OUT, { recursive: true });

    const operator = await until(
      () => liveWindows().find((win) => urlOf(win).includes('index.html') && !win.webContents.isLoading()),
      90000,
      'the operator window',
    );
    sawOperatorWindow = true;
    await until(
      () => run(operator, 'Boolean(window.__BSP_TEST__ && window.BSP)').catch(() => false),
      60000,
      'the operator bridge',
    );

    /* Standby logo + theme motion clip, the state an operator would have saved. */
    await run(operator, `(() => {
      window.__BSP_TEST__.store.setState({
        showStandbyBrand: true,
        standbyMedia: { url: '/media/${LOGO_ID}', type: 'image', name: 'Church Logo' },
        activeTheme: {
          id: 'logo-hold-theme',
          name: 'Logo Hold Verify',
          fullScreen: {
            backgroundColor: '#0c0e14',
            backgroundMediaType: 'video',
            backgroundMediaUrl: '/media/${VIDEO_ID}',
            backgroundLoop: true,
          },
        },
      });
      return true;
    })()`);

    /* The outputs are opened from the top bar, the way an operator opens them. */
    await run(operator, `document.querySelector('button[aria-label="Audience Display"]').click()`);
    const display = await until(
      () => liveWindows().find((win) => urlOf(win).includes('audience-display.html') && !win.webContents.isLoading()),
      45000,
      'the audience window',
    );
    await until(
      () => run(display, `Boolean(document.querySelector('.program-surface'))`).catch(() => false),
      30000,
      'the audience surface',
    );
    check('the top bar opens the audience output', display.isVisible(), 'the audience window stayed hidden');

    await run(operator, `document.querySelector('button[aria-label="Stage Display"]').click()`);
    const stage = await until(
      () => liveWindows().find((win) => urlOf(win).includes('stage-display.html') && !win.webContents.isLoading()),
      45000,
      'the stage window',
    );
    await until(
      () => run(stage, `Boolean(document.querySelector('.stage-display'))`).catch(() => false),
      30000,
      'the stage page',
    );
    await run(operator, `window.BSP.stage.sendState({ mode: 'program' })`);
    await until(
      () => run(stage, `document.querySelector('.stage-display').classList.contains('mode-program')`).catch(() => false),
      15000,
      'the stage program pane',
    );

    /* 1. LOGO becomes a hold. */
    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    const held = await did(
      () => run(operator, `document.querySelector('.titlebar-logo-btn').getAttribute('aria-pressed') === 'true'
        && document.querySelector('.titlebar-live-btn').innerText.trim() === 'LOGO'`),
      6000,
    );
    check('the LOGO button turns the hold on', held, 'the button and the status pill did not switch to LOGO');

    /* 2. The verse and alert arrive while it is up — they are live state, held
          behind the logo rather than dropped. */
    await setContent(operator);
    const storeHeld = await run(operator, `(() => {
      const s = window.__BSP_TEST__.store.getState();
      return {
        scene: s.display.currentScene && s.display.currentScene.content.text,
        alert: s.activeAlert && s.activeAlert.text,
        logo: s.logoActive,
      };
    })()`);
    check(
      'the verse and alert are live in the store while LOGO holds',
      storeHeld.scene === VERSE_TEXT && storeHeld.alert === ALERT_TEXT && storeHeld.logo === true,
      JSON.stringify(storeHeld),
    );

    /* 3. The audience output paints the logo and the theme's motion, not them. */
    const displayHold = await until(
      () => surfaceReading(display, '.program-surface').then((reading) => (
        reading && reading.logo && reading.video && reading.video.ready >= 2 ? reading : null
      )),
      15000,
      'the logo and theme clip on the audience output',
    );
    await wait(300);
    const displayHoldShot = await capture(display, 'display-logo-hold.png');
    const displayHoldShare = magentaShare(displayHoldShot.toBitmap());
    const videoBefore = await surfaceReading(display, '.program-surface');
    await wait(350);
    const videoAfter = await surfaceReading(display, '.program-surface');
    const motion = videoBefore.video && videoAfter.video
      && !videoAfter.video.paused
      && Math.abs(videoAfter.video.time - videoBefore.video.time) > 0.02;
    check(
      'the audience output is the logo, not the verse or alert sent behind it',
      !displayHold.text.includes('shepherd') && !displayHold.text.includes(ALERT_TEXT)
        && displayHoldShare > 0.3,
      `text "${displayHold.text.slice(0, 80)}", magenta ${(displayHoldShare * 100).toFixed(1)}%`,
    );
    check(
      "the theme's motion clip keeps playing behind the logo",
      Boolean(motion && videoAfter.video.loop && videoAfter.video.src.includes(VIDEO_ID)),
      JSON.stringify(videoAfter.video),
    );

    /* 4. The stage's program pane makes the same claim. */
    const stageHold = await surfaceReading(stage, '.stage-display .stage-program .program-surface');
    await capture(stage, 'stage-logo-hold.png');
    check(
      'the stage program pane holds the logo over the verse and alert',
      Boolean(stageHold && stageHold.logo && !stageHold.text.includes('shepherd') && !stageHold.text.includes(ALERT_TEXT)),
      JSON.stringify(stageHold && { logo: stageHold.logo, text: stageHold.text.slice(0, 80) }),
    );

    /* 5. The served browser output, opened during the hold. It shares the
          rule through ProgramSurface but not the transport, so it has to
          prove the hold on its own. */
    const browserUrl = await run(operator, `window.BSP.display.getStatus().then((status) => status.browserUrl)`);
    const browserWin = new BrowserWindow({
      width: 960,
      height: 540,
      show: false,
      backgroundColor: '#000000',
      webPreferences: { backgroundThrottling: false },
    });
    await browserWin.loadURL(browserUrl);
    await until(
      () => run(browserWin, `Boolean(document.querySelector('.program-surface'))`).catch(() => false),
      30000,
      'the served browser display page',
    );
    const browserHold = await until(
      () => surfaceReading(browserWin, '.program-surface').then((reading) => (
        reading && reading.logo && reading.video && reading.video.ready >= 2 ? reading : null
      )),
      15000,
      'the logo and theme clip on the browser output',
    );
    await wait(300);
    const browserShot = await capture(browserWin, 'browser-display-hold.png');
    const browserShare = magentaShare(browserShot.toBitmap());
    const browserBefore = await surfaceReading(browserWin, '.program-surface');
    await wait(350);
    const browserAfter = await surfaceReading(browserWin, '.program-surface');
    const browserMotion = browserBefore.video && browserAfter.video
      && !browserAfter.video.paused
      && Math.abs(browserAfter.video.time - browserBefore.video.time) > 0.02;
    check(
      'the browser output is the served /display.html page',
      /\/display\.html/.test(urlOf(browserWin)) && urlOf(browserWin).startsWith('http://127.0.0.1'),
      urlOf(browserWin),
    );
    check(
      'the browser output holds the logo over the verse and alert',
      !browserHold.text.includes('shepherd') && !browserHold.text.includes(ALERT_TEXT)
        && browserShare > 0.3,
      `text "${browserHold.text.slice(0, 80)}", magenta ${(browserShare * 100).toFixed(1)}%`,
    );
    check(
      "the theme's motion clip plays behind the logo in the browser output",
      Boolean(browserMotion && browserAfter.video.loop && browserAfter.video.src.includes(VIDEO_ID)),
      JSON.stringify(browserAfter.video),
    );

    /* 6. A feed opened now — mid-hold — must start from the transformed state,
          and with the clean-feed switch on (its default) carry nothing. */
    const beforeFeed = new Set(liveWindows().map((win) => win.id));
    const feedResult = await run(operator, `window.BSP.ndi.startFeed({
      id: '${FEED_ID}', name: 'BSP Logo Hold Verify', width: 1280, height: 720,
      fps: 10, contentFilter: 'all', renderMode: 'follow_program',
    })`);
    check('the NDI sender starts the feed', Boolean(feedResult && feedResult.ok), JSON.stringify(feedResult));
    const feed = await until(
      () => liveWindows().find((win) => !beforeFeed.has(win.id) && urlOf(win).includes('audience-display.html')),
      20000,
      'the NDI feed window',
    );
    await until(
      () => run(feed, `Boolean(document.querySelector('.program-surface'))`).catch(() => false),
      20000,
      'the feed surface',
    );
    await wait(700);
    const suppressed = await readFeed(feed);
    check(
      'the NDI feed is empty while LOGO holds (branding suppression on)',
      !suppressed.text.includes('shepherd') && !suppressed.text.includes(ALERT_TEXT)
        && !suppressed.logo
        && Boolean(suppressed.state && suppressed.state.scene === null
          && suppressed.state.alert === null && suppressed.state.theme === null),
      JSON.stringify(suppressed),
    );

    /* 7. With branding allowed the logo may go out, but never what it hides. */
    await run(operator, `window.BSP.ndi.setSuppressBranding(false)`);
    const branded = await until(
      () => readFeed(feed).then((reading) => (reading.logo ? reading : null)),
      8000,
      'the logo on the feed with branding allowed',
    );
    await wait(300);
    check(
      'the NDI feed carries the logo but not the hidden verse or alert',
      branded.logo.includes(LOGO_ID)
        && !branded.text.includes('shepherd') && !branded.text.includes(ALERT_TEXT)
        && Boolean(branded.state && branded.state.scene === null && branded.state.alert === null)
        && Boolean(branded.state && branded.state.theme),
      JSON.stringify(branded),
    );

    /* 8. LOGO off reveals the waiting verse and alert everywhere. */
    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    const lifted = await did(
      () => run(display, `document.querySelector('.program-surface').innerText.includes(${JSON.stringify(VERSE_TEXT)})`),
      10000,
    );
    const displayLive = await surfaceReading(display, '.program-surface');
    await capture(display, 'display-logo-off.png');
    check(
      'lifting LOGO reveals the waiting verse and alert on the audience output',
      lifted && displayLive.text.includes(VERSE_TEXT) && displayLive.text.includes(ALERT_TEXT),
      displayLive.text.slice(0, 120),
    );
    const stageLive = await surfaceReading(stage, '.stage-display .stage-program .program-surface');
    check(
      'the stage program pane reveals them too',
      Boolean(stageLive && stageLive.text.includes(VERSE_TEXT) && stageLive.text.includes(ALERT_TEXT)),
      JSON.stringify(stageLive && stageLive.text.slice(0, 120)),
    );
    const feedLive = await readFeed(feed);
    check(
      'the NDI feed reveals them too',
      feedLive.text.includes(VERSE_TEXT) && feedLive.text.includes(ALERT_TEXT),
      feedLive.text.slice(0, 120),
    );
    const browserLive = await until(
      () => surfaceReading(browserWin, '.program-surface').then((reading) => (
        reading && reading.text.includes(VERSE_TEXT) ? reading : null
      )),
      10000,
      'the verse on the browser output',
    );
    check(
      'the browser output reveals them too',
      browserLive.text.includes(ALERT_TEXT),
      browserLive.text.slice(0, 120),
    );

    /* 9. Blackout covers an alert from the room, so it must not hand one to the
          feed. The alert still reaches an idle feed, where it is on air. */
    await run(operator, `window.BSP.ndi.setSuppressBranding(true)`);
    await setContent(operator, { verse: true, alert: true, blackout: true });
    await until(
      () => run(display, `Boolean(document.querySelector('.program-surface .program-alert, .program-surface .program-alert-badge'))`),
      6000,
      'the alert on the audience output',
    );
    await wait(300);
    const blackoutView = await run(display, `(() => {
      const surface = document.querySelector('.program-surface');
      const overlay = surface ? surface.querySelector('.program-blackout') : null;
      if (!overlay) return { present: false };
      const style = getComputedStyle(overlay);
      const alertNode = surface.querySelector('.program-alert, .program-alert-badge');
      const box = surface.getBoundingClientRect();
      const cover = overlay.getBoundingClientRect();
      return {
        present: true,
        z: Number(style.zIndex) || 0,
        background: style.backgroundColor,
        alertZ: alertNode ? Number(getComputedStyle(alertNode).zIndex) || 0 : null,
        covers: Math.abs(cover.width - box.width) < 2 && Math.abs(cover.height - box.height) < 2,
      };
    })()`);
    const blackoutShot = await capture(display, 'display-blackout-alert.png');
    const blackoutBright = brightShare(blackoutShot.toBitmap());
    check(
      'the blackout overlay covers the alert on the audience output',
      Boolean(blackoutView.present && blackoutView.covers && blackoutView.alertZ !== null
        && blackoutView.z > blackoutView.alertZ) && blackoutBright < 0.002,
      JSON.stringify({ ...blackoutView, brightShare: blackoutBright }),
    );

    const blackoutFeed = await readFeed(feed);
    check(
      'an alert under blackout stays off the NDI feed',
      Boolean(blackoutFeed.state && blackoutFeed.state.alert === null && blackoutFeed.state.scene === null)
        && !blackoutFeed.text.includes(ALERT_TEXT),
      JSON.stringify(blackoutFeed.state),
    );

    await clearEverything(operator);
    await setContent(operator, { verse: false, alert: true, blackout: false });
    await wait(500);
    const idleAlert = await readFeed(feed);
    check(
      'a live alert with nothing else on air still reaches the feed',
      Boolean(idleAlert.state && idleAlert.state.alert && idleAlert.state.alert.text === ALERT_TEXT),
      JSON.stringify(idleAlert.state && idleAlert.state.alert),
    );

    /* 10. CLEAR removes the hold with everything else and returns to standby. */
    const cleared = await clearEverything(operator);
    const displayCleared = await until(
      () => surfaceReading(display, '.program-surface').then((reading) => (
        reading && reading.logo && !reading.text.includes('shepherd') && !reading.text.includes(ALERT_TEXT)
          ? reading : null
      )),
      8000,
      'the standby screen after CLEAR',
    );
    await capture(display, 'display-cleared.png');
    const feedCleared = await readFeed(feed);
    check(
      'CLEAR returns the screens to standby and leaves the feed empty',
      cleared && Boolean(displayCleared) && !feedCleared.text.includes(ALERT_TEXT)
        && Boolean(feedCleared.state && feedCleared.state.scene === null && feedCleared.state.alert === null),
      JSON.stringify(feedCleared.state),
    );
    const browserCleared = await until(
      () => surfaceReading(browserWin, '.program-surface').then((reading) => (
        reading && reading.logo && !reading.text.includes('shepherd') ? reading : null
      )),
      8000,
      'the standby screen on the browser output',
    );
    check(
      'CLEAR clears the browser output too',
      Boolean(browserCleared) && !browserCleared.text.includes(ALERT_TEXT),
      browserCleared && browserCleared.text.slice(0, 120),
    );
    browserWin.destroy();

    /* 11. A hold with no standby logo configured: there is no logo to paint, so
           the theme ground is the hold. The verse and alert must still be
           waiting behind it rather than showing. */
    await run(operator, `window.__BSP_TEST__.store.setState({ standbyMedia: null })`);
    await setContent(operator);
    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    const bareHold = await until(
      () => surfaceReading(display, '.program-surface').then((reading) => (
        reading && reading.video && reading.video.ready >= 2
          && !reading.text.includes(VERSE_TEXT) && !reading.text.includes(ALERT_TEXT)
          ? reading : null
      )),
      12000,
      'the theme ground on a hold with no standby media',
    );
    check(
      'a hold with no standby logo shows the theme ground, not the verse',
      bareHold.images.length === 0 && bareHold.videos.length === 1
        && bareHold.video.src.includes(VIDEO_ID) && !bareHold.video.paused,
      JSON.stringify({ images: bareHold.images, videos: bareHold.videos }),
    );
    await run(operator, `window.BSP.ndi.setSuppressBranding(false)`);
    await wait(400);
    const bareFeed = await readFeed(feed);
    check(
      'the branded NDI feed carries the theme but no logo or hidden verse',
      bareFeed.images.length === 0 && bareFeed.videos.some((video) => video.src.includes(VIDEO_ID))
        && !bareFeed.text.includes(VERSE_TEXT) && !bareFeed.text.includes(ALERT_TEXT)
        && Boolean(bareFeed.state && bareFeed.state.scene === null),
      JSON.stringify({ images: bareFeed.images, videos: bareFeed.videos, state: bareFeed.state }),
    );
    await clearEverything(operator);

    /* 12. A video standby logo: the logo itself is a clip that has to play
           above the theme's clip, still without showing the verse. */
    await run(operator, `window.__BSP_TEST__.store.setState({
      standbyMedia: { url: '/media/${STANDBY_VIDEO_ID}', type: 'video', name: 'Standby Motion Logo' },
    })`);
    await setContent(operator);
    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    const videoHold = await until(
      () => surfaceReading(display, '.program-surface').then((reading) => {
        if (!reading) return null;
        const standby = reading.videos.find((video) => video.src.includes(STANDBY_VIDEO_ID));
        const theme = reading.videos.find((video) => video.src.includes(VIDEO_ID));
        return standby && standby.ready >= 2 && theme ? { ...reading, standby, theme } : null;
      }),
      15000,
      'the video standby logo over the theme',
    );
    /* capturePage on this transparent window omits video layers, so this case
       is proven from paint order instead: the logo clip is mounted, playing,
       sits above the theme clip and is the first element at the centre. The
       static logo and blackout cases carry the pixel claim. */
    check(
      'a video standby logo plays above the theme and hides the verse',
      !videoHold.text.includes(VERSE_TEXT) && !videoHold.text.includes(ALERT_TEXT)
        && !videoHold.standby.paused && videoHold.standby.z > videoHold.theme.z
        && videoHold.top === `video:${STANDBY_VIDEO_ID}`,
      JSON.stringify({ standby: videoHold.standby, theme: videoHold.theme, top: videoHold.top }),
    );
    const videoFeed = await readFeed(feed);
    check(
      'the branded NDI feed carries the video logo but not the hidden verse',
      videoFeed.videos.some((video) => video.src.includes(STANDBY_VIDEO_ID))
        && !videoFeed.text.includes(VERSE_TEXT) && !videoFeed.text.includes(ALERT_TEXT)
        && Boolean(videoFeed.state && videoFeed.state.scene === null),
      JSON.stringify({ videos: videoFeed.videos, state: videoFeed.state }),
    );
    await clearEverything(operator);

    /* 13. Blackout raised over the hold: the room is black, so blackout has to
           win on the display and on the branded feed, then stay up when the
           hold is lifted. */
    await setContent(operator);
    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    await run(operator, `window.__BSP_TEST__.store.getState().setBlackout(true)`);
    await until(
      () => run(display, `Boolean(document.querySelector('.program-surface .program-blackout'))`),
      6000,
      'the blackout overlay',
    );
    await wait(300);
    const blackoutHold = await surfaceReading(display, '.program-surface');
    const blackoutHoldShot = await capture(display, 'display-blackout-hold.png');
    const blackoutHoldBright = brightShare(blackoutHoldShot.toBitmap());
    const holdPill = await run(operator, `document.querySelector('.titlebar-live-btn').innerText.trim()`);
    check(
      'blackout wins over the hold on the audience output',
      blackoutHold.blackout && blackoutHoldBright < 0.002 && holdPill === 'BLACKOUT',
      JSON.stringify({ blackout: blackoutHold.blackout, brightShare: blackoutHoldBright, pill: holdPill }),
    );
    const holdBlackoutFeed = await readFeed(feed);
    check(
      'the branded NDI feed stays black under the hold and blackout',
      holdBlackoutFeed.blackout && !holdBlackoutFeed.text.includes(VERSE_TEXT)
        && Boolean(holdBlackoutFeed.state && holdBlackoutFeed.state.blackout === true
          && holdBlackoutFeed.state.scene === null),
      JSON.stringify({ blackout: holdBlackoutFeed.blackout, state: holdBlackoutFeed.state }),
    );
    await run(operator, `window.BSP.ndi.setSuppressBranding(true)`);
    await wait(400);
    const cleanBlackoutFeed = await readFeed(feed);
    check(
      'the clean NDI feed is empty under the hold and blackout',
      cleanBlackoutFeed.images.length === 0 && cleanBlackoutFeed.videos.length === 0
        && !cleanBlackoutFeed.text.includes(VERSE_TEXT) && !cleanBlackoutFeed.text.includes(ALERT_TEXT)
        && Boolean(cleanBlackoutFeed.state && cleanBlackoutFeed.state.blackout === false
          && cleanBlackoutFeed.state.scene === null && cleanBlackoutFeed.state.theme === null),
      JSON.stringify(cleanBlackoutFeed.state),
    );
    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    await wait(300);
    const stillBlack = await run(operator, `(() => {
      const s = window.__BSP_TEST__.store.getState();
      return { logo: s.logoActive, blackout: s.display.blackout };
    })()`);
    check(
      'lifting the hold under blackout leaves the room blacked out',
      stillBlack.logo === false && stillBlack.blackout === true,
      JSON.stringify(stillBlack),
    );
    await clearEverything(operator);

    /* 14. Program audio belongs to the playing scene, and LOGO drops the scene
           so its picture cannot show through the logo. On a media scene that
           element is also what the room hears, so the hold must keep the sound
           and drop only the picture. */
    await run(operator, `window.__BSP_TEST__.store.setState({
      standbyMedia: { url: '/media/${LOGO_ID}', type: 'image', name: 'Church Logo' },
    })`);
    await run(operator, `(() => {
      window.__BSP_TEST__.store.getState().setCurrentScene({
        id: 'logo-hold-audio-scene',
        name: 'Logo Hold Audio',
        type: 'media',
        background: { type: 'video', mediaUrl: '/media/${AUDIO_VIDEO_ID}', muted: false, loop: true },
      });
      return true;
    })()`);
    const audible = (videos) => videos.find((video) => video.src.includes(AUDIO_VIDEO_ID)
      && !video.paused && !video.muted && video.decoded > 0) || null;
    const soundBefore = await until(
      () => audioReading(display).then(audible),
      12000,
      "the scene's audio on the audience output",
    );
    check(
      'a media scene plays its audio on the audience output',
      Boolean(soundBefore),
      JSON.stringify(await audioReading(display)),
    );
    /* A short way into the clip, so that "resumed" and "started over" read
       differently: a clip that restarted is near the top when the hold begins,
       wherever in the clip the scene actually was. */
    const playedInto = await until(
      () => audioReading(display).then((videos) => (
        videos.find((video) => video.src.includes(AUDIO_VIDEO_ID) && !video.paused && video.time >= 1.2) || null
      )),
      12000,
      'the scene playing into its clip',
    );

    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    await until(
      () => surfaceReading(display, '.program-surface').then((reading) => reading && reading.logo.includes(LOGO_ID)),
      8000,
      'the logo on the audience output',
    );
    /* The logo's arrival is already the event; the 700 ms below is the window
       the audio must keep decoding in, and is kept as the measurement. */
    const soundHeldStart = await audioReading(display);
    await wait(700);
    const soundHeld = await audioReading(display);
    const heldPicture = await surfaceReading(display, '.program-surface');
    const soundElement = audible(soundHeld);
    const decodedAt = (videos) => videos
      .filter((video) => video.src.includes(AUDIO_VIDEO_ID))
      .reduce((sum, video) => sum + video.decoded, 0);
    check(
      'pressing LOGO keeps the playing scene audio alive behind the logo',
      Boolean(soundElement && decodedAt(soundHeld) > decodedAt(soundHeldStart)
        && heldPicture.logo.includes(LOGO_ID) && !heldPicture.text.includes(ALERT_TEXT)),
      JSON.stringify({ videos: soundHeld, decoded: [decodedAt(soundHeldStart), decodedAt(soundHeld)], logo: heldPicture.logo }),
    );
    check(
      'the element carrying the held audio stays out of the picture',
      Boolean(soundElement && soundElement.paints === false),
      JSON.stringify(soundHeld),
    );
    check(
      'the held audio picks up where the scene left off',
      Boolean(soundElement && soundElement.time > playedInto.time + 0.25),
      JSON.stringify({ before: playedInto.time, held: soundElement && soundElement.time }),
    );

    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    await until(
      () => surfaceReading(display, '.program-surface').then((reading) => (
        reading && reading.logo === '' && reading.videos.some((video) => video.src.includes(AUDIO_VIDEO_ID) && !video.paused)
          ? reading : null
      )),
      10000,
      'the scene back on the audience output',
    );
    await wait(400);
    const soundLifted = await audioReading(display);
    const carrying = soundLifted.filter((video) => video.src.includes(AUDIO_VIDEO_ID));
    check(
      'lifting LOGO hands the audio back without a second copy or a rewind',
      carrying.length === 1 && Boolean(audible(soundLifted)) && carrying[0].paints === true
        && Boolean(soundElement && carrying[0].time > soundElement.time),
      JSON.stringify({ lifted: soundLifted, heldTime: soundElement && soundElement.time }),
    );
    await clearEverything(operator);

    /* 15. A YouTube-backed scene keeps its sound inside its embed, and a player
           that is taken away can only be started again — its playhead is not
           something the parent page can read. So the hold does not take it
           away: the same element keeps running, one pixel and no picture. The
           player is cross-origin, so the proof is the node itself — an embed
           dropped and mounted again would be a new element without the mark
           put on it before the hold. A scene the operator muted keeps its
           player too, muted, so lifting the logo does not restart it either. */
    await run(operator, `window.__BSP_TEST__.store.setState({
      standbyMedia: { url: '/media/${LOGO_ID}', type: 'image', name: 'Church Logo' },
    })`);
    const onYouTube = (frames) => frames.filter((frame) => frame.src.includes(YOUTUBE_ID));
    const showYouTubeScene = (muted) => run(operator, `(() => {
      window.__BSP_TEST__.store.getState().setCurrentScene({
        id: 'logo-hold-youtube-scene',
        name: 'Logo Hold YouTube',
        type: 'media',
        background: { type: 'video', mediaUrl: '${YOUTUBE_URL}', muted: ${muted}, loop: true },
      });
      return true;
    })()`);

    await showYouTubeScene(false);
    await until(
      () => iframeReading(display).then((frames) => onYouTube(frames).find((frame) => frame.paints) || null),
      12000,
      'the YouTube embed on the audience output',
    );
    /* Mark the node the player is running in. Keeping the sound by mounting the
       embed again would replace it; never unmounting it cannot. */
    check(
      'the YouTube player is on the audience output before the hold',
      await run(display, `(() => {
        const frame = Array.from(document.querySelectorAll('.program-surface iframe'))
          .find((el) => (el.getAttribute('src') || '').includes('${YOUTUBE_ID}'));
        if (!frame) return false;
        frame.dataset.holdProbe = 'kept';
        return true;
      })()`),
    );

    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    await until(
      () => surfaceReading(display, '.program-surface').then((reading) => reading && reading.logo.includes(LOGO_ID)),
      8000,
      'the logo over the YouTube scene',
    );
    /* The logo is on screen already; the read is of the player behind it, so
       there is nothing left to wait for. */
    const youtubeHeld = onYouTube(await iframeReading(display));
    const youtubeHeldPicture = await surfaceReading(display, '.program-surface');
    const heldEmbed = youtubeHeld.length === 1 ? youtubeHeld[0] : null;
    check(
      'the hold keeps the YouTube player that was already playing',
      Boolean(heldEmbed && heldEmbed.probe === 'kept' && !heldEmbed.muted && !heldEmbed.paints
        && youtubeHeldPicture.logo.includes(LOGO_ID)),
      JSON.stringify({ held: youtubeHeld, logo: youtubeHeldPicture.logo }),
    );

    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    const youtubeLifted = await until(
      () => iframeReading(display).then((frames) => {
        const embeds = onYouTube(frames);
        return embeds.length === 1 && embeds[0].paints ? embeds : null;
      }),
      10000,
      'the embed back in the picture',
    );
    check(
      'lifting LOGO gives the same player its picture back',
      youtubeLifted.length === 1 && youtubeLifted[0].probe === 'kept' && !youtubeLifted[0].muted,
      JSON.stringify(youtubeLifted),
    );
    await clearEverything(operator);

    await showYouTubeScene(true);
    await until(
      () => iframeReading(display).then((frames) => onYouTube(frames).find((frame) => frame.paints) || null),
      12000,
      'the muted YouTube embed',
    );
    await run(operator, `document.querySelector('.titlebar-logo-btn').click()`);
    await until(
      () => surfaceReading(display, '.program-surface').then((reading) => reading && reading.logo.includes(LOGO_ID)),
      8000,
      'the logo over the muted YouTube scene',
    );
    const mutedHeld = onYouTube(await iframeReading(display));
    check(
      'a muted YouTube scene stays muted behind the logo',
      mutedHeld.length === 1 && mutedHeld[0].muted && !mutedHeld[0].paints,
      JSON.stringify(mutedHeld),
    );
    await clearEverything(operator);

    await capture(operator, 'operator-window.png');

    if (failures > 0) {
      console.error(`\nlogo-hold: ${failures} of ${results.length + failures} check(s) failed`);
      app.exit(1);
      return;
    }
    console.log(`\nlogo-hold verified (${results.length} checks):`);
    results.forEach((line) => console.log(`  · ${line}`));
    console.log(`screenshots: ${OUT}`);
    app.exit(0);
  } catch (error) {
    const reason = error && error.message ? error.message : String(error);
    const headless = headlessReason();
    if (headless && !sawOperatorWindow) {
      reportHeadless({
        title: 'Logo hold',
        reason: `${headless} (and the setup failed: ${reason})`,
        exit: (code) => app.exit(code),
      });
      return;
    }
    console.error(`logo-hold: setup failed — ${reason}`);
    app.exit(1);
  }
})();
