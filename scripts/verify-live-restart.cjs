#!/usr/bin/env electron
/* =========================================================================
   verify-live-restart — Stop, then Play, has to come back in seconds
   -------------------------------------------------------------------------
   The bug this guards (issue #39): "when I manually stop the live AI to then
   manually restart it again it takes minutes, approx. 3-4 minutes, to properly
   restart". A restart is the same work as the first start — the model is
   already in memory, the microphone is opened again — so it must speak again
   in seconds. A restart that waits for minutes is a restart waiting on
   something that will not arrive.

   What it does, in the real app, with the real model on disk:

     Play, wait for a verse, Stop, wait, Play, wait for a verse — twice.

   The microphone is the checked-in speech fixture, played into the panel at
   navigator.mediaDevices.getUserMedia as a fresh MediaStream on every ask, so
   the audio travels the real capture worklet, the real pump, the real IPC and
   the real model. No person, no microphone, no network, no simulated clock.

   Fails on the slow path: a first transcript more than five seconds after
   Play, or no verse within twenty seconds, after a Stop. A pass length of two
   seconds is fixed (it is the app's own choice), so the first transcript is
   never instant; five seconds leaves room for it and fails on minutes.

   Run: npm run verify:live-restart     (needs a build in dist/ and the model
        on disk; it says which is missing and exits non-zero when either is)
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'live-verse.wav');
const MODEL_CACHE = path.join(os.homedir(), 'Library/Application Support/bible-song-pro-studio/huggingface-cache');
const MODEL_FILES = [
  'onnx-community/moonshine-base-ONNX/onnx/encoder_model_quantized.onnx',
  'onnx-community/moonshine-base-ONNX/onnx/decoder_model_merged_quantized.onnx',
];
/* The bar the bug fails: a restart that reaches a transcript in seconds. */
const TRANSCRIPT_LIMIT_MS = 5000;
const VERSE_LIMIT_MS = 20000;
const STOP_PAUSE_MS = 1500;

if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) {
  console.error('live-restart: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}
if (!fs.existsSync(FIXTURE)) {
  console.error(`live-restart: the speech fixture is missing — ${path.relative(ROOT, FIXTURE)}`);
  process.exit(1);
}
const missing = MODEL_FILES.filter((file) => {
  const full = path.join(MODEL_CACHE, file);
  return !fs.existsSync(full) || fs.statSync(full).size === 0;
});
if (missing.length > 0) {
  console.error(`live-restart: the on-device model is not on disk — missing ${missing.join(', ')}`);
  console.error('  (open the app once and download Moonshine Base in Settings → Transcription)');
  process.exit(1);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-restart-profile-'));
app.setPath('userData', profile);
fs.symlinkSync(MODEL_CACHE, path.join(profile, 'huggingface-cache'));
fs.writeFileSync(
  path.join(profile, 'settings.json'),
  JSON.stringify({ sttEngine: 'local', sttLocalModel: 'moonshine-base' }, null, 2),
  'utf8',
);

require(path.join(ROOT, 'src/electron/main.cjs'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
const results = [];
function check(name, ok, detail) {
  if (ok) console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
}

const read = (win, script) => win.webContents.executeJavaScript(script);
async function until(fn, timeoutMs, everyMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await wait(everyMs);
  }
  return null;
}

/* Every transcription pass the panel asks for, so a silent microphone is told
   apart from a slow model: a pass with no audio never reaches the recogniser. */
const { ipcMain } = require('electron');
const passes = [];
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => {
  if (channel !== 'ai:transcribe') return handle(channel, fn);
  return handle(channel, async (event, payload) => {
    const startedAt = Date.now();
    const result = await fn(event, payload);
    passes.push({
      at: Date.now(),
      audioSeconds: Number(((payload && payload.audioData ? payload.audioData.length : 0) / 16000).toFixed(2)),
      ms: Date.now() - startedAt,
      text: String((result && result.text) || '').slice(0, 60),
      ok: Boolean(result && result.ok),
    });
    return result;
  });
};

/* A fresh stream on every ask, as a device gives one: Stop ends the tracks of
   the stream it was handed, so one shared stream would be silent afterwards. */
const installFixtureMic = (base64) => `(async () => {
  if (window.__bspFixtureMic) return 'already installed';
  const binary = atob(${JSON.stringify(base64)});
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const context = new AudioContext();
  await context.resume().catch(() => {});
  const buffer = await context.decodeAudioData(bytes.buffer.slice(0));
  const make = () => {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const destination = context.createMediaStreamDestination();
    source.connect(destination);
    source.start();
    return destination.stream;
  };
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (constraints) =>
    constraints && constraints.audio ? make() : original(constraints);
  window.__bspFixtureMic = { context, make };
  return 'installed, ' + buffer.duration.toFixed(2) + ' s';
})()`;

const STATE = `(() => {
  const s = window.__BSP_TEST__.store.getState().liveScripture;
  return JSON.stringify({
    active: Boolean(s.isActive),
    monitoring: Boolean(s.meter && s.meter.isMonitoring),
    transcript: (s.transcript || '').slice(-60),
    hit: s.bestHit ? s.bestHit.reference : null,
    level: Number(((s.meter && s.meter.level) || 0).toFixed(3)),
  });
})()`;

const CLEAR_PANEL = `(() => {
  window.__BSP_TEST__.store.getState().setLiveScripture({ transcript: '', interimText: '', bestHit: null, suggestions: [], detections: [], detectionsAreFinal: false });
  return true;
})()`;

const CLICK_PLAY = `(() => {
  const button = Array.from(document.querySelectorAll('button')).find((el) => (el.textContent || '').trim() === 'Play');
  if (!button) return false;
  button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  return true;
})()`;

const CLICK_STOP = `(() => {
  const button = Array.from(document.querySelectorAll('button')).find((el) => (el.textContent || '').trim() === 'Stop');
  if (!button) return false;
  button.click();
  return true;
})()`;

/**
 * Play, then read the panel's own store until a verse appears. Everything is
 * timed from the click, in this process, against one clock.
 */
async function playUntilVerse(op, label) {
  await read(op, CLEAR_PANEL);
  await wait(250);
  const before = passes.length;
  const clickedAt = Date.now();
  const clicked = await read(op, CLICK_PLAY);
  if (!clicked) return { label, error: 'no Play button' };
  let micAt = null;
  let transcriptAt = null;
  let hitAt = null;
  let hit = null;
  let state = null;
  while (Date.now() - clickedAt < VERSE_LIMIT_MS + 10000) {
    const raw = await read(op, STATE).catch(() => null);
    state = raw ? JSON.parse(raw) : null;
    const now = Date.now() - clickedAt;
    if (state && micAt === null && state.active && state.monitoring) micAt = now;
    if (state && transcriptAt === null && state.transcript) transcriptAt = now;
    /* A verse counts only after this session has heard words: a detection left
       over from before the Stop can land in the slot, and reading that as the
       restart's first verse would hide the wait being measured. */
    if (state && state.hit && transcriptAt !== null) {
      hitAt = now;
      hit = state.hit;
      break;
    }
    await wait(100);
  }
  const during = passes.slice(before);
  const result = {
    label,
    micAt,
    transcriptAt,
    verseAt: hitAt,
    hit,
    passes: during.length,
    audiblePasses: during.filter((pass) => pass.audioSeconds > 0).length,
    passesWithText: during.filter((pass) => pass.text).length,
    lastState: state,
  };
  results.push(result);
  console.log(
    `  ${label}: microphone ${micAt === null ? 'never' : `${micAt} ms`}, `
    + `first transcript ${transcriptAt === null ? 'never' : `${transcriptAt} ms`}, `
    + `first verse ${hitAt === null ? 'never' : `${hitAt} ms`}${hit ? ` (${hit})` : ''}`,
  );
  return result;
}

async function main() {
  const op = await until(async () => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isLoading()) continue;
      if (!/index\.html/.test(win.webContents.getURL())) continue;
      if (await read(win, '!!(window.BSP && window.BSP.ai)').catch(() => false)) return win;
    }
    return null;
  }, 90000, 300);
  if (!op) throw new Error('the operator window never exposed the bridge');

  await read(op, `(() => {
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (restore) restore.click();
    return true;
  })()`);
  const liveTab = await until(() => read(op, `(() => {
    const label = (el) => ((el.querySelector('.dock-tab__title') || el).textContent || '').trim();
    const tab = Array.from(document.querySelectorAll('.dock-tab')).find((el) => label(el) === 'Live');
    if (!tab) return false;
    tab.click();
    return true;
  })()`), 30000);
  check('the Live Scripture dock can be brought to the front', Boolean(liveTab));
  const panel = await until(() => read(op, `(() => {
    const texts = Array.from(document.querySelectorAll('button')).map((el) => (el.textContent || '').trim());
    return texts.includes('Play') && texts.includes('Config');
  })()`), 20000);
  check('the Live Scripture panel is drawn with its Play button', Boolean(panel));

  /* The panel warms the model when it draws, so the restart measured below is a
     restart of the microphone and not a cold model load. */
  const ready = await until(async () => {
    const engine = await read(op, `window.BSP.ai.status().then((s) => (s.engines.onnx.ready ? s.activeEngine : false)).catch(() => false)`);
    return engine || null;
  }, 180000, 250);
  check('the recogniser is in memory before the first Play', Boolean(ready), String(ready));
  if (!ready) throw new Error('the recogniser never became ready');

  const installed = await read(op, installFixtureMic(fs.readFileSync(FIXTURE).toString('base64'))).catch((err) => `failed: ${err.message}`);
  check('the speech fixture is feeding the panel as its microphone', /installed/.test(String(installed)), String(installed));
  if (!/installed/.test(String(installed))) throw new Error(`the fixture microphone was not installed: ${installed}`);

  const first = await playUntilVerse(op, 'first Play');
  check('a verse is heard on the first Play', first.verseAt !== null, first.hit || 'no verse');

  for (const round of [1, 2]) {
    const stopped = await read(op, CLICK_STOP);
    check(`Stop is pressed (${round})`, Boolean(stopped));
    await wait(STOP_PAUSE_MS);
    const closed = await read(op, STATE).catch(() => null);
    const closedState = closed ? JSON.parse(closed) : null;
    check(`the panel reports it is not listening after Stop (${round})`, Boolean(closedState && !closedState.active && !closedState.monitoring));

    const restart = await playUntilVerse(op, `Play ${round} after Stop`);
    check(
      `Play after Stop opens the microphone (${round})`,
      restart.micAt !== null && restart.micAt <= 2000,
      restart.micAt === null ? 'never' : `${restart.micAt} ms`,
    );
    check(
      `Play after Stop transcribes within ${TRANSCRIPT_LIMIT_MS / 1000} s (${round})`,
      restart.transcriptAt !== null && restart.transcriptAt <= TRANSCRIPT_LIMIT_MS,
      restart.transcriptAt === null ? 'no transcript at all' : `${restart.transcriptAt} ms`,
    );
    check(
      `Play after Stop hears a verse within ${VERSE_LIMIT_MS / 1000} s (${round})`,
      restart.verseAt !== null && restart.verseAt <= VERSE_LIMIT_MS,
      restart.verseAt === null ? 'no verse' : `${restart.verseAt} ms (${restart.hit})`,
    );
    check(
      `the audio really reached the model after the restart (${round})`,
      restart.audiblePasses > 0 && restart.passesWithText > 0,
      `${restart.passes} passes, ${restart.audiblePasses} with audio, ${restart.passesWithText} with words`,
    );
  }

  await read(op, CLICK_STOP).catch(() => {});
  console.log(`  passes over the whole run: ${passes.length}`);
  console.log(
    `  restart timings: ${JSON.stringify(results.map((entry) => ({ label: entry.label, mic: entry.micAt, transcript: entry.transcriptAt, verse: entry.verseAt })))}`,
  );
}

app.whenReady().then(async () => {
  try {
    await main();
  } catch (err) {
    console.error(`live-restart: ${err && err.message ? err.message : err}`);
    failures.push('the check could not finish');
  }
  if (failures.length > 0) {
    console.log(`\nlive-restart: ${failures.length} failed — ${failures.join(', ')}`);
    app.exit(1);
  } else {
    console.log('\nlive-restart: a Stop then Play comes back in seconds');
    app.exit(0);
  }
});

setTimeout(() => {
  console.error('live-restart: timed out');
  app.exit(1);
}, 420000).unref();
