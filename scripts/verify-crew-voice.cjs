#!/usr/bin/env electron
/* ── Crew voice notes: scrubbing where it is pressed, on both surfaces ─────
 *
 * The scrub bar exists twice — the desk card's `.crewcard-voice-track` and the
 * phone's `.voice__track` — and both were debugged by hand, against a real app
 * and a real thumb. Everything that went wrong there was invisible to a static
 * check: a press that seeked to zero because the length was read too early, a
 * drag that re-measured the bar it had repainted and carried the playhead away
 * with it, a bubble gesture that moved the bar (and answered the message) while
 * the finger was only rewinding.
 *
 * So this drives the shipped code twice, in real windows:
 *
 *   desk   the built renderer with its real preload, given a seeded voice note
 *          and the one thing a desk without a cue output cannot have — an
 *          output to route the note to. The note is started by its own button.
 *   phone  the app's own server, the page it serves, a note posted through its
 *          own API, and a finger that presses, drags and lets go.
 *
 * Each surface is asked the same four things:
 *
 *   press        the playhead lands where the bar was pressed
 *   drag         it follows the finger, sample by sample
 *   geometry     the bar does not move under the pointer, and the clock
 *                growing from "0:30" to "0:01 / 0:30" does not resize it
 *   playback     the note is still playing after the finger lifts
 *
 * And the phone is then narrowed to 320px, where the widened voice row was
 * never looked at: the thread must not scroll sideways and the row must stay
 * inside its bubble with a bar still worth scrubbing.
 *
 * Run: npm run verify:crew-voice   (needs a build in dist/, which the server
 * serves and the desk renderer is loaded from)
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const Module = require('node:module');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
/* Not argv: Electron's own command line is not this script's to read. */
const MODE = String(process.env.BSP_CREW_VOICE_PHASE || '').toLowerCase();

/* A note long enough that the clock changes shape and the samples never run
   into the end: eighteen seconds of it are spent before playback is sampled
   for the last time. */
const NOTE_SECONDS = 30;
/* One pixel of a ~105px bar is a third of a second, the press is rounded to a
   whole pixel, and the clock runs on between a seek and its reading. */
const TOLERANCE = 0.9;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const failures = [];
const check = (name, ok, detail) => {
  if (ok) {
    console.log(`  ok   ${name}`);
  } else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
  return ok;
};

/* ── the fixture: one note, served the way the app serves a voice note ────── */

function writeWav(filePath, seconds, rate = 8000) {
  const samples = Math.round(seconds * rate);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 6000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(filePath, Buffer.concat([header, data]));
  return filePath;
}

/* Range requests matter: a note is scrubbed by seeking, and an element that
   cannot ask for a byte range cannot seek in a file it has not finished. */
function serveWav(filePath) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let stat;
      try { stat = fs.statSync(filePath); } catch { res.writeHead(404); res.end(); return; }
      const headers = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' };
      const range = req.headers.range;
      if (range) {
        const match = /bytes=(\d*)-(\d*)/.exec(range);
        const start = match && match[1] ? parseInt(match[1], 10) : 0;
        const end = match && match[2] ? parseInt(match[2], 10) : stat.size - 1;
        if (start > end || start >= stat.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, { ...headers, 'Content-Length': stat.size });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() }));
  });
}

/* ── driving a window ────────────────────────────────────────────────────── */

/* A window that stops answering must fail the check, not hang the run. */
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => setTimeout(() => reject(new Error(`the page did not answer within ${ms}ms`)), ms)),
  ]);
}

const pageEval = (win, expression) => withTimeout(win.webContents.executeJavaScript(expression).catch(() => null), 15000);

async function waitFor(win, expression, what, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await pageEval(win, expression);
    if (last) return last;
    await wait(150);
  }
  throw new Error(`timed out waiting for ${what} (last saw ${JSON.stringify(last)})`);
}

/** One pointer event, as a real one arrives. Moves carry no button: the press
    is what makes this a drag, exactly as a finger works. */
async function pointer(win, type, x, y, settle = 70) {
  const event = { type, x: Math.round(x), y: Math.round(y) };
  if (type === 'mouseDown' || type === 'mouseUp') {
    event.button = 'left';
    event.clickCount = 1;
  }
  win.webContents.sendInputEvent(event);
  await wait(settle);
}

async function clickAt(win, x, y) {
  await pointer(win, 'mouseMove', x, y);
  await pointer(win, 'mouseDown', x, y);
  await pointer(win, 'mouseUp', x, y, 140);
}

/* Two readings a quarter-second apart that agree: the row is done moving for
   reasons of its own (a repaint, a scroll pin) before the finger arrives. */
async function settled(win, probe) {
  let previous = await probe(win);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await wait(250);
    const current = await probe(win);
    if (current && previous
      && Math.abs(current.x - previous.x) < 0.5
      && Math.abs(current.y - previous.y) < 0.5
      && Math.abs(current.w - previous.w) < 0.5) return current;
    previous = current;
  }
  return previous;
}

const secondsOf = (clock) => {
  const match = /(\d+):(\d+)/.exec(String(clock || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
};

/** The four questions both surfaces answer, asked identically. */
/** One pointer event, on the bar's own element, with the coordinates the bar
    has right now. */
async function firePointer(win, selector, type, ratio) {
  return pageEval(win, `(() => {
    const track = document.querySelector(${JSON.stringify(selector)});
    if (!track) return false;
    const rect = track.getBoundingClientRect();
    track.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {
      bubbles: true, cancelable: true, composed: true,
      clientX: rect.left + rect.width * ${ratio},
      clientY: rect.top + rect.height / 2,
      pointerId: 1, pointerType: 'mouse', isPrimary: true,
      buttons: ${type === 'pointerup' ? 0 : 1}, button: 0,
    }));
    return true;
  })()`);
}

async function scrubSession({ win, probe, label }) {
  const selector = label === 'desk' ? '.crewcard-voice-track' : '#crewThread .voice__track';
  const atRest = await settled(win, probe);
  if (!atRest) throw new Error(`${label}: the voice bar never appeared`);

  const centreY = atRest.y + atRest.h / 2;
  const at = (ratio) => atRest.x + atRest.w * ratio;

  /* Started by the surface's own control, not by a hidden play(): a note that
     will not play must fail here rather than make the scrub look healthy. */
  const started = await pageEval(win, `(async () => {
    const btn = ${label === 'desk' ? "document.querySelector('.crewcard-voice-btn')" : "document.querySelector('#crewThread .voice__btn')"};
    if (!btn) return null;
    const rect = btn.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  })()`);
  if (!started) throw new Error(`${label}: the play button is missing`);
  await clickAt(win, started.x, started.y);
  /* Started means playing *and* loaded. A media element reports paused ===
     false the moment play() is called, with nothing of the note yet, so a
     read taken on that alone can see a duration of 0 — a note that has not
     loaded looks exactly like one that cannot. Wait for the length too; a
     note that never loads leaves it at 0 and fails the check below. */
  const playing = await (async () => {
    const deadline = Date.now() + 15000;
    let state = null;
    while (Date.now() < deadline) {
      state = await probe(win);
      if (state && state.paused === false && state.duration > 0) return state;
      await wait(150);
    }
    return state;
  })();
  check(`${label}: the note is started by its own play button`,
    Boolean(playing) && playing.paused === false && playing.duration > 0,
    JSON.stringify(playing));

  /* The clock goes from "0:30" to "0:01 / 0:30" the moment it starts: if the
     reserved column were not wide enough, this is where the bar would jump. */
  const whilePlaying = await sensible(win, probe);
  check(`${label}: the clock filling out does not move or resize the bar`,
    Math.abs(whilePlaying.x - atRest.x) < 0.5
      && Math.abs(whilePlaying.w - atRest.w) < 0.5
      && Math.abs(whilePlaying.y - atRest.y) < 0.5,
    `rest ${JSON.stringify({ x: atRest.x, y: atRest.y, w: atRest.w })}, playing ${JSON.stringify({ x: whilePlaying.x, y: whilePlaying.y, w: whilePlaying.w })}`);

  const bar = whilePlaying;
  const total = bar.duration || NOTE_SECONDS;

  /* 1. A press lands where it is pressed. Dispatched on the bar for the same
        reason the drag is: a native click on this element stalls the hidden
        window's IPC, and the handlers under test are the bar's own. */
  await firePointer(win, selector, 'pointerdown', 0.75);
  await firePointer(win, selector, 'pointerup', 0.75);
  /* The bar answers the press at once, and the element lands on the press as
     soon as it has the note's length — at once when it does, and the moment
     its first samples arrive when it was still buffering. Read the landing
     rather than a fixed 200ms after the press: what is asked here is where
     the playhead ends up, not how many milliseconds the media took to get
     there. */
  const landing = await landed(win, probe, total * 0.75, bar.fill);
  const pressed = landing.state;
  check(`${label}: a press on the bar seeks to where it is pressed`,
    Boolean(landing.painted)
      && Math.abs(pressed.time - total * 0.75) <= TOLERANCE
      && Math.abs(pressed.fill - 75) <= 3
      && Math.abs(secondsOf(pressed.clock) - Math.round(total * 0.75)) <= 1,
    `waited ${landing.waitedMs} ms (limit 2000) for the fill to repaint from `
    + `${bar.fill.toFixed(1)}%; wanted ${(total * 0.75).toFixed(2)}s / 75%, got `
    + JSON.stringify(pressed && { time: pressed.time, fill: pressed.fill, clock: pressed.clock }));

  /* 2. The drag follows the finger, one sample at a time. The press, the moves
        and the release are dispatched on the bar rather than held as native
        input: Chromium keeps a held hidden-window button in a capture loop
        that stalls the renderer's IPC between samples, and the handlers this
        is about are the bar's own either way. */
  const path = [0.2, 0.5, 0.85];
  const samples = [];
  for (const [index, ratio] of path.entries()) {
    const type = index === 0 ? 'pointerdown' : 'pointermove';
    const fired = await firePointer(win, selector, type, ratio);
    if (!fired) throw new Error(`${label}: the bar disappeared mid-drag`);
    const sample = await painted(win, probe, ratio, total * ratio);
    samples.push({ ratio, state: sample.state, painted: sample.painted, waitedMs: sample.waitedMs });
  }

  /* The wait above is for the width to repaint; these are the assertions, and
     they are as strict as they were. */
  const followed = samples.every(({ ratio, state, painted: didPaint }) => didPaint && state
    && Math.abs(state.time - total * ratio) <= TOLERANCE
    && Math.abs(state.fill - ratio * 100) <= 3
    && Math.abs(secondsOf(state.clock) - Math.round(total * ratio)) <= 1);
  check(`${label}: the playhead follows the finger along the bar`, followed,
    JSON.stringify(samples.map(({ ratio, state, painted: didPaint, waitedMs }) => ({
      wanted: Number((total * ratio).toFixed(2)),
      time: state && Number(state.time.toFixed(2)),
      fill: state && Number(state.fill.toFixed(1)),
      clock: state && state.clock,
      repainted: didPaint,
      waited: waitedMs,
    }))));

  const grew = samples.every(({ state }, index) => index === 0
    || state.time > samples[index - 1].state.time - 0.2);
  check(`${label}: the playhead moves the way the finger moved`, grew,
    JSON.stringify(samples.map(({ state }) => state && Number(state.time.toFixed(2)))));

  /* 3. The bar is the one that was grabbed: it keeps its place and its width
        through every sample, so the fill cannot be mapped against a newer bar. */
  const still = samples.every(({ state }) => state
    && Math.abs(state.x - bar.x) < 0.5
    && Math.abs(state.y - bar.y) < 0.5
    && Math.abs(state.w - bar.w) < 0.5);
  check(`${label}: the bar does not move or resize under the pointer`,
    still,
    JSON.stringify(samples.map(({ state }) => state && { x: state.x, y: state.y, w: state.w })) + ` vs ${JSON.stringify({ x: bar.x, y: bar.y, w: bar.w })}`);

  await firePointer(win, selector, 'pointerup', 0.85);
  await wait(140);

  /* 4. Let go: the note carries on from where it was dropped. */
  const first = await probe(win);
  await wait(600);
  const second = await probe(win);
  const ranOn = second && first
    && second.paused === false
    && second.time > first.time + 0.25
    && second.time - first.time < 1.5;
  check(`${label}: playback keeps going after the finger lifts`, ranOn,
    JSON.stringify({ from: first && first.time, to: second && second.time, paused: second && second.paused }));

  return { atRest, pressed, samples };
}

/* The playhead and the bar it fills, once the new width has been drawn, or the
   last reading when the limit passes: the position is the assertion, the wait
   is not.

   A press moves the note's time at once, and the filled width on the next
   render. Waiting on the time alone therefore returned a reading that held the
   width from before the press — 0 on a loaded machine — and a correct seek was
   reported as a bar that never filled. The read now waits for the width to
   change as well, and says how long it waited and what it last saw. */
/* The reading once the bar has repainted at a width other than `fromFill`, or
   the last reading when the limit passes. A move sets the note's time at once
   and the width on the next render, so a fixed 200 ms after each move is a
   guess at the paint, and on a loaded machine it reads the width before it. */
async function painted(win, probe, ratio, target, timeoutMs = 2000) {
  const startedAt = Date.now();
  let state = await probe(win);
  while (Date.now() - startedAt < timeoutMs) {
    /* The width and the note's time together: a seek to a new position lands on
       the audio element a moment after the finger, so the width alone can be
       right while the time still reads the previous sample. */
    const moved = state
      && Math.abs(state.fill - ratio * 100) <= 3
      && Math.abs(state.time - target) <= TOLERANCE;
    if (moved) {
      /* Confirmed by a second reading a moment later: the first match can land
         while the seek is still being applied, and a move sent on top of a
         seek that has not finished is dropped by the surface. */
      await wait(100);
      const confirmed = await probe(win);
      const held = confirmed
        && Math.abs(confirmed.fill - ratio * 100) <= 3
        && Math.abs(confirmed.time - target) <= TOLERANCE;
      if (held) return { state: confirmed, waitedMs: Date.now() - startedAt, painted: true };
      state = confirmed;
      continue;
    }
    await wait(50);
    state = await probe(win);
  }
  return { state, waitedMs: Date.now() - startedAt, painted: false };
}

async function landed(win, probe, target, fromFill, timeoutMs = 2000) {
  const startedAt = Date.now();
  let state = await probe(win);
  while (Date.now() - startedAt < timeoutMs) {
    const arrived = state
      && Math.abs(state.time - target) <= TOLERANCE
      && Math.abs(state.fill - fromFill) > 0.5;
    if (arrived) return { state, waitedMs: Date.now() - startedAt, painted: true };
    await wait(50);
    state = await probe(win);
  }
  return { state, waitedMs: Date.now() - startedAt, painted: false };
}

/* A reading once the row has stopped rearranging itself; used for the width
   comparison after playback starts. */
async function sensible(win, probe) {
  let state = await probe(win);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await wait(150);
    const next = await probe(win);
    if (next && state && Math.abs(next.x - state.x) < 0.5 && Math.abs(next.w - state.w) < 0.5) return next;
    state = next;
  }
  return state;
}

/* ── the desk card ───────────────────────────────────────────────────────── */

const DESK_PROBE = `(() => {
  const track = document.querySelector('.crewcard-voice-track');
  if (!track) return null;
  const rect = track.getBoundingClientRect();
  const fill = track.querySelector('.crewcard-voice-fill');
  const clock = document.querySelector('.crewcard-voice-time');
  const btn = document.querySelector('.crewcard-voice-btn');
  const audios = (window.__audios || []).filter((el) => el.currentSrc);
  const el = audios[audios.length - 1] || null;
  return {
    x: rect.x, y: rect.y, w: rect.width, h: rect.height,
    fill: fill ? parseFloat(fill.style.width) || 0 : 0,
    clock: clock ? clock.textContent : '',
    btn: btn ? btn.getAttribute('aria-label') : '',
    time: el ? el.currentTime : null,
    paused: el ? el.paused : null,
    duration: el ? el.duration : 0,
    body: document.body.innerText.slice(0, 400),
  };
})()`;

async function deskPhase() {
  const { app, BrowserWindow, ipcMain } = require('electron');

  /* The operator's real profile is not this check's to touch: its own layout,
     its own settings, its own localStorage. */
  const scratch = process.env.BSP_CREW_VOICE_TMP || os.tmpdir();
  const appDir = fs.mkdtempSync(path.join(scratch, 'desk-'));
  const noteDir = fs.mkdtempSync(path.join(scratch, 'note-'));
  app.setPath('userData', appDir);
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  await app.whenReady();

  const notePath = writeWav(path.join(noteDir, 'note.wav'), NOTE_SECONDS);
  const fixture = await serveWav(notePath);

  const message = {
    id: 'crew-voice-desk',
    at: Date.now(),
    direction: 'in',
    fromKey: 'phone-a',
    fromName: 'Phone A',
    to: 'desk',
    toKey: '',
    toKeys: [],
    toName: '',
    text: '',
    attachment: { name: 'note', type: 'audio', url: '/note.wav', size: fs.statSync(notePath).size, duration: NOTE_SECONDS },
    attachmentError: '',
    replyTo: null,
    read: false,
    editedAt: 0,
  };

  ipcMain.handle('crew:list', () => ({ ok: true, messages: [message], devices: [] }));
  ipcMain.handle('crew:send', () => ({ ok: false, error: 'not in this check' }));
  ipcMain.handle('crew:saveAttachment', () => ({ ok: false, canceled: true }));
  ipcMain.handle('media:baseUrl', () => `http://127.0.0.1:${fixture.port}`);
  ipcMain.handle('store:load', () => ({ ok: true, state: JSON.stringify({ state: {}, version: 1 }) }));
  ipcMain.handle('store:save', () => ({ ok: true }));
  ipcMain.handle('store:clear', () => ({ ok: true }));
  ipcMain.handle('display:getState', () => ({}));
  ipcMain.handle('display:update', () => ({ ok: true }));
  ipcMain.handle('media:list', () => ({ ok: true, items: [] }));
  ipcMain.handle('get:platform', () => process.platform);
  ipcMain.handle('get:version', () => '0.0.0-test');
  ipcMain.handle('window:isFullScreen', () => false);

  /* The patch states the desk is asked to play *to*. It is the one thing a
     headless check cannot bring: hardware. `default` as the program output and
     a cue device that is somewhere else is the arrangement the card requires
     before it will make a sound, so the note can be played out loud (so to
     speak) instead of the check stubbing the play button. */
  ipcMain.handle('settings:get', () => ({
    ok: true,
    settings: { audioOutputDeviceId: 'program-out', audioCueDeviceId: 'cue-out' },
  }));

  const QUIET = {
    'ai:status': { ok: true, enabled: false },
    'bible:getBooks': { ok: true, books: [] },
    'bible:getChapter': { ok: true, verses: [] },
    'bible:getVersions': { ok: true, versions: [] },
    'display:getDisplays': { ok: true, displays: [] },
    'display:getStatus': { ok: true },
    'display:sendState': { ok: true },
    'ndi:status': { ok: true, running: false },
    'ndi:getFeeds': { ok: true, feeds: [] },
    'dock:listPopouts': { ok: true, popouts: [] },
    'app:checkForUpdates': { ok: true, updateAvailable: false },
    'session:list': { ok: true, sessions: [] },
    'session:status': { ok: true },
    'stage:getState': {},
    'stage:sendState': { ok: true },
    'stage-layouts:list': { ok: true, layouts: [], activeId: null },
    'stage-display:isOpen': { ok: false, open: false },
    'fonts:getSystemFonts': { ok: true, fonts: [] },
  };
  Object.entries(QUIET).forEach(([channel, reply]) => ipcMain.handle(channel, () => reply));

  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'src/electron/preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });

  const probe = () => pageEval(win, DESK_PROBE);
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`  note  the desk renderer went away: ${details && details.reason}`);
  });
  win.webContents.on('unresponsive', () => console.error('  note  the desk renderer stopped answering'));

  try {
    await win.loadURL(`file://${path.join(ROOT, 'dist/index.html')}`);
    /* index.html paints an opaque #splash-screen over the whole window and only
       the app's hand-over, or its ceiling, takes it away. Nothing here sends
       that hand-over — this window is hidden and the harness stands in for the
       main process — so the veil leaves on the ceiling, seven seconds in. A
       press before then is a real press through the same hit test as an
       operator's, and lands on the veil instead of the card: the drag checks
       still passed because they dispatch on the bar itself, while the play
       button was never reached. Wait the veil out, as the operator does. */
    await waitFor(win, `!document.getElementById('splash-screen')`, 'the boot veil to leave', 20000);
    await waitFor(win, `Boolean(document.querySelector('.crewcard-fab'))`, 'the crew button');
    await pageEval(win, `document.querySelector('.crewcard-fab').click(); true`);
    await waitFor(win, `Boolean(document.querySelector('.crewcard-voice-track'))`, 'the seeded voice note');

    /* Hold the media elements the card makes, and give it hardware to route
       them to: the card asks for an output before it will play at all. */
    await pageEval(win, `(() => {
      window.__audios = [];
      const RealAudio = window.Audio;
      window.Audio = class extends RealAudio {
        constructor(...args) { super(...args); window.__audios.push(this); }
      };
      if (navigator.mediaDevices) {
        navigator.mediaDevices.enumerateDevices = async () => ([
          { kind: 'audiooutput', deviceId: 'program-out', label: 'Program', groupId: 'hall' },
          { kind: 'audiooutput', deviceId: 'cue-out', label: 'Cue', groupId: 'headphones' },
        ]);
      }
      HTMLMediaElement.prototype.setSinkId = async function setSinkId() {};
      return true;
    })()`);

    await scrubSession({ win, probe, label: 'desk' });
  } finally {
    try { win.destroy(); } catch { /* already gone */ }
    fixture.close();
    fs.rmSync(appDir, { recursive: true, force: true });
    fs.rmSync(noteDir, { recursive: true, force: true });
  }
}

/* ── the phone page ──────────────────────────────────────────────────────── */

const PHONE_KEY = 'phone-crew-voice-check';

const PHONE_PROBE = `(() => {
  const track = document.querySelector('#crewThread .voice__track');
  if (!track) return null;
  const rect = track.getBoundingClientRect();
  const box = track.closest('.voice');
  const note = track.closest('.note');
  const thread = document.getElementById('crewThread');
  const fill = track.querySelector('.voice__fill');
  const time = (box || document).querySelector('.voice__time');
  const audios = (window.__audios || []).filter((el) => el.currentSrc);
  const el = audios[audios.length - 1] || null;
  const b = box ? box.getBoundingClientRect() : null;
  const n = note ? note.getBoundingClientRect() : null;
  const t = thread.getBoundingClientRect();
  const replyChip = document.getElementById('crewReplyChip');
  return {
    x: rect.x, y: rect.y, w: rect.width, h: rect.height,
    fill: fill ? parseFloat(fill.style.width) || 0 : 0,
    clock: time ? time.textContent : '',
    reply: replyChip ? !replyChip.hidden : true,
    time: el ? el.currentTime : null,
    paused: el ? el.paused : null,
    duration: el ? el.duration : 0,
    viewport: window.innerWidth,
    voiceLeft: b ? b.left : 0, voiceRight: b ? b.right : 0,
    noteLeft: n ? n.left : 0, noteRight: n ? n.right : 0,
    notePadding: note ? parseFloat(getComputedStyle(note).paddingRight) : 0,
    threadLeft: t.left, threadRight: t.right,
    scrollWidth: thread.scrollWidth, clientWidth: thread.clientWidth,
  };
})()`;

function request(port, pathname, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method, headers },
      (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: text }));
      },
    );
    req.on('error', () => resolve({ status: 0, body: '' }));
    if (body) req.write(body);
    req.end();
  });
}

async function phonePhase() {
  const electron = require('electron');
  const { app, BrowserWindow } = electron;

  const scratch = process.env.BSP_CREW_VOICE_TMP || os.tmpdir();
  const appDir = fs.mkdtempSync(path.join(scratch, 'phone-'));
  const noteDir = fs.mkdtempSync(path.join(scratch, 'note-'));
  app.setPath('userData', appDir);
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

  const TOKEN = '62'.repeat(18);
  const realRandomBytes = crypto.randomBytes;
  crypto.randomBytes = (size, cb) => {
    if (size === 18) {
      const buf = Buffer.from('b'.repeat(18), 'utf8');
      return cb ? cb(null, buf) : buf;
    }
    return realRandomBytes(size, cb);
  };

  /* The desk's half of main is stood in for, so this run opens no operator
     window and touches no profile — but the server, its token gate and its
     crew handlers are the app's own. */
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
      getVersion: () => '0.0.0-test',
      getPath: () => appDir,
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

  let port = null;
  let win = null;
  try {
    const originalLoad = Module._load;
    Module._load = function (request) {
      if (request === 'electron') return electronStub;
      return originalLoad.apply(this, arguments);
    };
    require('../src/electron/main.cjs');
    Module._load = originalLoad;
    crypto.randomBytes = realRandomBytes;

    for (let attempt = 0; attempt < 80 && !port; attempt += 1) {
      for (let candidate = 8942; candidate < 8950 && !port; candidate += 1) {
        if ((await request(candidate, `/api/status?token=${TOKEN}`)).status === 200) port = candidate;
      }
      if (!port) await wait(250);
    }
    if (!port) throw new Error("no server on 8942-8949 accepted this process's token");

    /* A note from the crew's phone, through the API the phone itself posts to:
       the message, the stored clip and its url are the app's, not a fixture's. */
    const notePath = writeWav(path.join(noteDir, 'note.wav'), NOTE_SECONDS);
    /* The shape the phone's own recorder sends: a name, a MIME type and the
       clip as a data URL. */
    const postedBody = JSON.stringify({
      key: PHONE_KEY,
      name: 'Phone check',
      text: '',
      attachment: {
        name: 'note.wav',
        mime: 'audio/wav',
        data: 'data:audio/wav;base64,' + fs.readFileSync(notePath).toString('base64'),
        duration: NOTE_SECONDS,
      },
    });
    const posted = await request(port, '/api/crew/messages', {
      method: 'POST',
      headers: { 'x-bsp-token': TOKEN, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(postedBody) },
      body: postedBody,
    });
    let postedMessage = null;
    try { postedMessage = JSON.parse(posted.body).message; } catch { /* reported below */ }
    if (!check('the note is accepted by the app as a voice message',
      posted.status === 200 && postedMessage && postedMessage.attachment
        && postedMessage.attachment.type === 'audio' && Boolean(postedMessage.attachment.url),
      `${posted.status} ${posted.body.slice(0, 200)}`)) {
      throw new Error('the voice note never reached the inbox');
    }

    await app.whenReady();
    win = new BrowserWindow({
      width: 390,
      height: 844,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    const probe = () => pageEval(win, PHONE_PROBE);
    win.webContents.on('render-process-gone', (_event, details) => {
      console.error(`  note  the phone renderer went away: ${details && details.reason}`);
    });
    win.webContents.on('unresponsive', () => console.error('  note  the phone renderer stopped answering'));

    await win.loadURL(`http://127.0.0.1:${port}/remote.html?token=${TOKEN}`);
    await waitFor(win, `Boolean(document.getElementById('q'))`, 'the phone page', 25000);

    /* This phone's own key, the way a real one keeps it: the thread it is shown
       is the one addressed to it. */
    await pageEval(win, `localStorage.setItem('bsp.remote.crew.key', ${JSON.stringify(PHONE_KEY)}); location.reload(); true`);
    await waitFor(win, `Boolean(document.getElementById('q'))`, 'the phone page after its key is kept', 25000);

    await pageEval(win, `document.getElementById('crewFab').click(); true`);
    await waitFor(win, `Boolean(document.querySelector('#crewThread .voice__track'))`, 'the voice note in the thread');

    await pageEval(win, `(() => {
      window.__audios = [];
      const RealAudio = window.Audio;
      window.Audio = class extends RealAudio {
        constructor(...args) { super(...args); window.__audios.push(this); }
      };
      return true;
    })()`);

    await scrubSession({ win, probe, label: 'phone' });

    const afterDrag = await probe(win);
    check('phone: scrubbing a note does not answer the message it sits in',
      afterDrag && afterDrag.reply === false,
      JSON.stringify({ reply: afterDrag && afterDrag.reply }));

    /* The widened voice row at the narrowest phone that still matters: the
       bubble was built for 390 and the row is 226px wide before anything else. */
    win.setContentSize(320, 700);
    await wait(700);
    const narrow = await settled(win, probe);
    check('phone: the narrow page really is 320px wide', Boolean(narrow) && Math.abs(narrow.viewport - 320) <= 1,
      JSON.stringify({ viewport: narrow && narrow.viewport }));
    check('phone: at 320px the thread does not scroll sideways',
      narrow && narrow.scrollWidth <= narrow.clientWidth + 1,
      JSON.stringify({ scrollWidth: narrow && narrow.scrollWidth, clientWidth: narrow && narrow.clientWidth }));
    check('phone: at 320px the voice row stays inside its bubble',
      narrow
        && narrow.voiceLeft >= narrow.noteLeft + narrow.notePadding - 1
        && narrow.voiceRight <= narrow.noteRight - narrow.notePadding + 1,
      JSON.stringify({
        voice: [narrow && narrow.voiceLeft, narrow && narrow.voiceRight],
        note: [narrow && narrow.noteLeft, narrow && narrow.noteRight],
        padding: narrow && narrow.notePadding,
      }));
    check('phone: at 320px the bubble stays inside the thread',
      narrow && narrow.noteRight <= narrow.threadRight + 0.5 && narrow.noteLeft >= narrow.threadLeft - 0.5,
      JSON.stringify({ note: [narrow && narrow.noteLeft, narrow && narrow.noteRight], thread: [narrow && narrow.threadLeft, narrow && narrow.threadRight] }));
    check('phone: at 320px the bar is still wide enough to scrub',
      narrow && narrow.w >= 64 && narrow.fill >= 0,
      JSON.stringify({ width: narrow && narrow.w }));
    if (narrow) {
      console.log(`  note  at 320px: bubble ${Math.round(narrow.noteRight - narrow.noteLeft)}px, voice row ${Math.round(narrow.voiceRight - narrow.voiceLeft)}px, bar ${Math.round(narrow.w)}px, thread ${narrow.clientWidth}px`);
    }
  } finally {
    try { if (win) win.destroy(); } catch { /* already gone */ }
    fs.rmSync(appDir, { recursive: true, force: true });
    fs.rmSync(noteDir, { recursive: true, force: true });
  }
}

/* ── two processes, one answer ───────────────────────────────────────────── */

function runPhase(mode) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    /* Each phase needs Electron itself, not the Node binary wearing its path. */
    delete env.ELECTRON_RUN_AS_NODE;
    env.BSP_CREW_VOICE_PHASE = mode;
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-crew-voice-'));
    env.BSP_CREW_VOICE_TMP = scratch;
    const child = spawn(process.execPath, [__filename], { stdio: 'inherit', env });
    /* Chromium writes its profile again on the way out, so the scratch is
       removed here, once the process that owned it is gone. */
    const clean = () => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    child.on('exit', (code) => { clean(); resolve(code === 0 ? 0 : 1); });
    child.on('error', () => { clean(); resolve(1); });
  });
}

/* An Electron main process does not leave on process.exit() alone — the app
   it keeps alive outlives the call and the file would carry on into the
   orchestrator below, spawning itself again. app.exit() is the way out. */
function finish(code) {
  try { require('electron').app.exit(code); } catch { /* not running under Electron */ }
  process.exit(code);
}

if (MODE === 'desk' || MODE === 'phone') {
  (async () => {
    try {
      if (MODE === 'desk') await deskPhase();
      else await phonePhase();
    } catch (err) {
      console.error(`  FAIL ${MODE}: ${err?.message || err}`);
      failures.push(`${MODE}: ${err?.message || err}`);
    }
    if (failures.length) {
      console.error(`crew-voice ${MODE}: ${failures.length} check(s) failed`);
      finish(1);
      return;
    }
    console.log(`crew-voice ${MODE}: all checks passed`);
    finish(0);
  })().catch((err) => {
    console.error(`crew-voice ${MODE} FAILED:`, err?.message || err);
    finish(1);
  });
} else {
  /* Both phases want the real app and its own single-window main process, and
     neither can share ipcMain with the other: one process each, one verdict. */
  (async () => {
    console.log('crew voice notes — desk card, then the phone page');
    let failed = 0;
    for (const mode of ['desk', 'phone']) {
      failed += await runPhase(mode);
    }
    if (failed) {
      console.error(`crew-voice: ${failed} surface(s) failed`);
      finish(1);
      return;
    }
    console.log('crew-voice: all checks passed');
    finish(0);
  })().catch((err) => {
    console.error('crew-voice FAILED:', err?.message || err);
    finish(1);
  });
}
