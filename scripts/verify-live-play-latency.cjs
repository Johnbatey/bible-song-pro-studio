#!/usr/bin/env electron
/* =========================================================================
   verify-live-play-latency — Play to first result, on this machine
   -------------------------------------------------------------------------
   verify:live-scripture-latency proves the scheduling with a simulated clock.
   This one refuses to simulate: it boots the real app, with a real model on
   disk, opens the real Live Scripture dock, presses the real Play button, and
   times the first transcript and the first detected verse against the click.

   It also checks the half that only a device can show: that opening the panel
   loads the recogniser before Play is pressed. The probe reads
   `ai.status().engines.onnx.ready` at the moment of the click, so a Play that
   starts warm says so, and the model's boot-to-ready time is printed.

   Two ways to speak to it:

     (default)     a checked-in speech fixture. tests/fixtures/live-verse.wav
                   is played into the panel at the exact point a microphone
                   arrives — navigator.mediaDevices.getUserMedia — as a looping
                   MediaStream, so the audio travels the real capture worklet,
                   the real IPC and the real model with no person, no
                   microphone and no network. No clock is simulated.
     --microphone  the real microphone. The verse is spoken aloud with `say`
                   (macOS) and played through the speakers, so the microphone
                   has to hear it. Turn the volume up; echo cancellation and
                   noise suppression are off by default in this app.

   The profile is a temporary one, and the model cache is a symlink to the
   operator's own so nothing is downloaded and nothing of theirs is touched.

   Run: npm run verify:live-play-latency     (needs a build in dist/, and the
                  on-device model on disk; it says so and exits when either is
                  missing)
        npm run verify:live-play-latency -- --microphone
        BSP_PLAY_COLD=1 npm run verify:live-play-latency   (also time a Play
                  that has to load the model, after disposing it)

   Not part of verify:all: it needs a real model file on disk (about 300 MB),
   which a runner that never ran the app does not have.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { app, BrowserWindow, systemPreferences, ipcMain } = require('electron');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'artifacts', 'live-play-latency');
/* The fixture is the default, so this check runs unattended and gives the same
   answer every time. `--microphone` is for a person proving the device path. */
const FAKE = !process.argv.includes('--microphone');
const COLD = process.env.BSP_PLAY_COLD === '1';
const SPOKEN = 'Turn with me to John chapter three verse sixteen';
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'live-verse.wav');

if (FAKE && !fs.existsSync(FIXTURE)) {
  console.error(`live-play-latency: the speech fixture is missing — ${path.relative(ROOT, FIXTURE)}`);
  console.error('  (it is checked in; restore it, or run with --microphone to use a real device)');
  process.exit(1);
}

if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) {
  console.error('live-play-latency: dist/index.html is missing — run npm run build:renderer first');
  process.exit(1);
}

/* The operator's own model cache, so this measures loading rather than
   downloading. app.getPath('userData') is decided by the package name, which
   the installed app and this build share. */
const MODEL_CACHE = path.join(os.homedir(), 'Library/Application Support/bible-song-pro-studio/huggingface-cache');
const MODEL_FILES = [
  'onnx-community/moonshine-base-ONNX/onnx/encoder_model_quantized.onnx',
  'onnx-community/moonshine-base-ONNX/onnx/decoder_model_merged_quantized.onnx',
];
const missing = MODEL_FILES.filter((file) => {
  const full = path.join(MODEL_CACHE, file);
  return !fs.existsSync(full) || fs.statSync(full).size === 0;
});
if (missing.length > 0) {
  console.error(`live-play-latency: the on-device model is not on disk — missing ${missing.join(', ')}`);
  console.error('  (open the app once and download Moonshine Base in Settings → Transcription)');
  process.exit(1);
}

/* The audio the capture device plays. The fixture on the default run; a verse
   said aloud with `say` on the microphone run, where a person is listening.
   Both are plain 16-bit PCM, which is what Chromium's capture device reads. */
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-play-latency-'));
let playableWav = FIXTURE;
if (!FAKE) {
  const spokenAiff = path.join(workDir, 'verse.aiff');
  const spokenWav = path.join(workDir, 'verse.wav');
  execFileSync('say', ['-v', 'Samantha', '-o', spokenAiff, SPOKEN]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', spokenAiff, spokenWav]);
  /* A plain canonical WAV beside it: afconvert writes extra chunks that another
     reader may not skip. */
  try {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', spokenAiff, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', spokenWav + '.plain.wav']);
  } catch (_) { /* afconvert's file stands */ }
  playableWav = fs.existsSync(spokenWav + '.plain.wav') ? spokenWav + '.plain.wav' : spokenWav;
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-play-profile-'));
app.setPath('userData', profile);
/* The model is there from the first frame, without copying 300 MB. */
fs.symlinkSync(MODEL_CACHE, path.join(profile, 'huggingface-cache'));
/* An operator who runs the recogniser on this computer. The shipped default is
   the cloud engine, and without a key its Play button is disabled — so this is
   the setting the local path lives under, and it is the one being measured. */
fs.writeFileSync(
  path.join(profile, 'settings.json'),
  JSON.stringify({ sttEngine: 'local', sttLocalModel: 'moonshine-base' }, null, 2),
  'utf8',
);

/* What the panel's microphone becomes on a fixture run: the WAV decoded once,
   looped, and handed out as a MediaStream from getUserMedia. The app's own
   startAudioCapture then treats it as a microphone, which is the point — the
   capture worklet, the pump, the IPC and the model are all the real ones. */
const installFixtureMic = (base64) => `(async () => {
  if (window.__bspFixtureMic) return 'already installed';
  const binary = atob(${JSON.stringify(base64)});
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const context = new AudioContext();
  await context.resume().catch(() => {});
  const buffer = await context.decodeAudioData(bytes.buffer.slice(0));
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  const destination = context.createMediaStreamDestination();
  source.connect(destination);
  source.start();
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (constraints) =>
    constraints && constraints.audio ? destination.stream : original(constraints);
  window.__bspFixtureMic = { context, source, stream: destination.stream };
  return 'installed, ' + buffer.duration.toFixed(2) + ' s, context ' + context.state;
})()`;

/* Every transcription pass the panel asks for, with the audio it carried and
   how long the real model took. This is the device-side number the simulated
   harness models, so it is measured here rather than assumed. */
const passes = [];
const control = [];
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => {
  if (channel === 'ai:warmup' || channel === 'ai:dispose' || channel === 'ai:setLocalModel' || channel === 'ai:setEngine') {
    return handle(channel, async (event, payload) => {
      const entry = { channel, at: Date.now(), payload: payload || null };
      const result = await fn(event, payload);
      const status = result && result.status ? result.status : null;
      entry.ok = Boolean(result && result.ok);
      entry.ready = status ? Boolean(status.ready) : null;
      entry.state = status ? status.warmupState : null;
      entry.error = (result && result.error) || '';
      entry.readyAfter = await Promise.resolve(null);
      control.push(entry);
      return result;
    });
  }
  if (channel !== 'ai:transcribe') return handle(channel, fn);
  return handle(channel, async (event, payload) => {
    const samples = payload && payload.audioData ? payload.audioData.length : 0;
    const startedAt = Date.now();
    const result = await fn(event, payload);
    passes.push({
      audioSeconds: Number((samples / 16000).toFixed(2)),
      ms: Date.now() - startedAt,
      text: String((result && result.text) || '').slice(0, 80),
      ok: Boolean(result && result.ok),
      error: (result && result.error) || '',
    });
    return result;
  });
};

require(path.join(ROOT, 'src/electron/main.cjs'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = [];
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

const operatorReady = () => until(async () => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isLoading()) continue;
    if (!/index\.html/.test(win.webContents.getURL())) continue;
    if (await read(win, '!!(window.BSP && window.BSP.ai)').catch(() => false)) return win;
  }
  return null;
}, 90000, 300);

/* Watches the Live panel's own state, in the panel's own clock. The click time
   and the first transcript come from the same `performance.now()`, so nothing
   here is a stopwatch run between two processes. */
const PROBE = `(() => {
  const store = window.__BSP_TEST__ && window.__BSP_TEST__.store;
  if (!store) return 'no store';
  const probe = {
    clickedAt: null,
    firstTranscriptAt: null,
    firstRelevantAt: null,
    firstHitAt: null,
    hit: '',
    transcripts: [],
    maxLevel: 0,
    readyAtClick: null,
    modelKeyAtClick: '',
  };
  window.__playProbe = probe;
  window.BSP.ai.status().then((status) => {
    probe.readyAtClick = Boolean(status && status.engines && status.engines.onnx && status.engines.onnx.ready);
    probe.modelKeyAtClick = (status && status.engines && status.engines.onnx && status.engines.onnx.modelKey) || '';
  }).catch(() => {});
  const wanted = /john|chapter|verse|sixteen|3:16/i;
  const watch = window.setInterval(() => {
    const state = store.getState().liveScripture;
    if (state.meter) probe.maxLevel = Math.max(probe.maxLevel, state.meter.level || 0);
    const text = (state.transcript || '').trim();
    if (text) {
      if (probe.firstTranscriptAt === null) probe.firstTranscriptAt = performance.now();
      if (probe.firstRelevantAt === null && wanted.test(text)) probe.firstRelevantAt = performance.now();
      if (probe.transcripts[probe.transcripts.length - 1] !== text) probe.transcripts.push(text.slice(-160));
    }
    if (probe.firstHitAt === null && state.bestHit) {
      probe.firstHitAt = performance.now();
      probe.hit = state.bestHit.reference;
    }
    if (probe.firstHitAt !== null) window.clearInterval(watch);
  }, 20);
  return 'watching';
})()`;

/* The panel keeps its last verse on screen after Stop, so a second measurement
   would read the first one's result at once. The slots are emptied first. */
const CLEAR_PANEL = `(() => {
  window.__BSP_TEST__.store.getState().setLiveScripture({ transcript: '', bestHit: null, suggestions: [], detections: [], detectionsAreFinal: false });
  return true;
})()`;

const CLICK_PLAY = `(() => {
  const button = Array.from(document.querySelectorAll('button'))
    .find((el) => (el.textContent || '').trim() === 'Play');
  if (!button) return false;
  if (window.__playProbe) window.__playProbe.clickedAt = performance.now();
  button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  return true;
})()`;

const CLICK_STOP = `(() => {
  const button = Array.from(document.querySelectorAll('button'))
    .find((el) => (el.textContent || '').trim() === 'Stop');
  if (!button) return false;
  button.click();
  return true;
})()`;

/* The panel sets isActive once startAudioCapture has resolved, so this is the
   moment the microphone is really open. On a cold Play the model load happens
   before it, and the verse must not be spoken into a closed microphone. */
const MIC_LIVE = `(() => {
  const s = window.__BSP_TEST__.store.getState().liveScripture;
  return Boolean(s.isActive) && Boolean(s.meter && s.meter.isMonitoring);
})()`;

/** Waits for the probe to record a first detected verse, and returns the probe. */
async function waitForResult(op, timeoutMs) {
  const reading = await until(async () => {
    const probe = await read(op, 'JSON.stringify(window.__playProbe || null)').catch(() => null);
    if (!probe) return null;
    const parsed = JSON.parse(probe);
    return parsed && parsed.firstHitAt !== null ? parsed : null;
  }, timeoutMs, 100);
  if (reading) return reading;
  const probe = await read(op, 'JSON.stringify(window.__playProbe || null)').catch(() => null);
  return probe ? JSON.parse(probe) : null;
}

function report(label, probe) {
  if (!probe || probe.clickedAt === null) {
    console.log(`  ${label}: the Play button was never clicked`);
    return null;
  }
  const transcript = probe.firstTranscriptAt === null ? null : Math.round(probe.firstTranscriptAt - probe.clickedAt);
  const relevant = probe.firstRelevantAt === null ? null : Math.round(probe.firstRelevantAt - probe.clickedAt);
  const hit = probe.firstHitAt === null ? null : Math.round(probe.firstHitAt - probe.clickedAt);
  console.log(
    `  ${label}: first transcript ${transcript === null ? 'never' : `${transcript} ms`}, `
    + `first verse heard ${relevant === null ? 'never' : `${relevant} ms`}, `
    + `first detected verse ${hit === null ? 'never' : `${hit} ms`}${probe.hit ? ` (${probe.hit})` : ''}`,
  );
  console.log(
    `           model ${probe.modelKeyAtClick || 'unknown'} ${probe.readyAtClick ? 'already loaded' : 'not loaded'} at the click, `
    + `peak mic level ${(probe.maxLevel * 100).toFixed(0)}%`,
  );
  if (probe.transcripts && probe.transcripts.length) {
    console.log(`           heard: ${JSON.stringify(probe.transcripts.slice(-3))}`);
  }
  return { transcript, relevant, hit };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });

  const micStatus = FAKE
    ? 'not used'
    : (systemPreferences.getMediaAccessStatus ? systemPreferences.getMediaAccessStatus('microphone') : 'unknown');
  console.log(
    `live-play-latency: capture device ${
      FAKE ? `Chromium fake device, playing ${path.relative(ROOT, FIXTURE)} (looped)` : 'real microphone (MacBook Pro Microphone if default)'
    }, mic permission ${micStatus}`,
  );

  const op = await operatorReady();
  if (!op) throw new Error('the operator window never exposed the bridge');

  /* The shipped arrangement, then the Live dock's tab, as an operator opens it. */
  await read(op, `(() => {
    const restore = document.querySelector('[data-testid="dock-empty"] .dock-empty__chip--primary');
    if (restore) restore.click();
    return true;
  })()`);
  const tabs = await until(() => read(op, `(() => {
    const found = Array.from(document.querySelectorAll('.dv-tab')).map((el) => (el.textContent || '').trim());
    return found.length > 1 ? found : null;
  })()`), 20000);
  check('the default layout draws its docks', Boolean(tabs), tabs ? tabs.join(' | ') : 'none');

  /* "Live" exactly: "Live transcript" is a different dock with a Play button of
     its own, and it does not mount the Live Scripture panel that warms the
     model. The Config button is the Live Scripture toolbar's own, so it is what
     says the right panel is the one that drew. */
  const liveTab = await until(() => read(op, `(() => {
    const label = (el) => ((el.querySelector('.dock-tab__title') || el).textContent || '').trim();
    const tab = Array.from(document.querySelectorAll('.dock-tab')).find((el) => label(el) === 'Live');
    if (!tab) return false;
    tab.click();
    return true;
  })()`), 20000);
  check('the Live Scripture dock can be brought to the front', Boolean(liveTab));

  const playThere = await until(() => read(op, `(() => {
    const buttons = Array.from(document.querySelectorAll('button'));
    const texts = buttons.map((el) => (el.textContent || '').trim());
    if (!texts.includes('Play') || !texts.includes('Config')) return null;
    const play = buttons.find((el) => (el.textContent || '').trim() === 'Play');
    return { disabled: Boolean(play.disabled), engine: window.BSP && true };
  })()`), 20000);
  check('the Live Scripture panel is drawn with its Play button', Boolean(playThere));
  check(
    'Play is enabled, so the panel is on the on-device engine',
    Boolean(playThere && !playThere.disabled),
    playThere ? (playThere.disabled ? 'Play is disabled — the panel is on the cloud engine without a key' : 'Play is enabled') : 'no Play button',
  );

  /* What the main process thinks of the recogniser, so a load that never
     finishes says why instead of timing out silently. */
  const ONNX_STATE = `window.BSP.ai.status().then((s) => JSON.stringify({
    ready: s.engines.onnx.ready,
    state: s.engines.onnx.warmupState,
    lastError: s.engines.onnx.lastError,
    cacheDir: s.engines.onnx.cacheDir,
    key: s.engines.onnx.modelKey,
    models: (s.engines.onnx.models || []).map((m) => m.key + ':' + (m.downloaded ? 'on disk' : 'absent')),
  })).catch((e) => 'status failed: ' + e.message)`;
  console.log(`      onnx at panel draw: ${await read(op, ONNX_STATE)}`);

  /* The warm-up path, on the device: opening the panel loads the model, and it
     is loaded before anyone presses Play. */
  const bootAt = Date.now();
  const ready = await until(async () => {
    const status = await read(op, `window.BSP.ai.status().then((s) => (s && s.engines && s.engines.onnx && s.engines.onnx.ready ? s.engines.onnx.modelKey : false)).catch(() => false)`);
    return status || null;
  }, 120000, 250);
  check('the panel loads the recogniser before Play is pressed', Boolean(ready), ready ? `${ready}, ready ${((Date.now() - bootAt) / 1000).toFixed(1)} s after the panel drew` : 'never became ready');
  if (!ready) console.log(`      onnx after the wait: ${await read(op, ONNX_STATE)}`);

  /* Which input the panel will open. A machine with an NDI or a virtual camera
     driver can list one of those first, and a silent device is not a microphone
     — so the built-in one is chosen through the panel's own setting, which is
     what an operator does in Config. */
  const input = await read(op, `(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const inputs = devices.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label }));
    const want = inputs.find((d) => /MacBook Pro Microphone|Built-in/i.test(d.label))
      || inputs.find((d) => !/NDI|Camo|Virtual/i.test(d.label))
      || inputs[0] || null;
    if (want) window.__BSP_TEST__.store.getState().setLiveScripture({ selectedInputId: want.id });
    return { chosen: want ? want.label : null, inputs: inputs.map((d) => d.label) };
  })()`);
  console.log(`      input device: ${input && input.chosen} (available: ${input ? input.inputs.join(' | ') : 'none'})`);

  /* The fixture becomes the microphone here, before Play is pressed. */
  if (FAKE) {
    const installed = await read(op, installFixtureMic(fs.readFileSync(playableWav).toString('base64'))).catch((err) => `failed: ${err.message}`);
    check('the speech fixture is feeding the panel as its microphone', /installed/.test(String(installed)), String(installed));
    if (!/installed/.test(String(installed))) throw new Error(`the fixture microphone was not installed: ${installed}`);
  }

  /* ------------------------------------------------------------- warm Play */
  await read(op, CLEAR_PANEL);
  await read(op, PROBE);
  const warmClickedAt = Date.now();
  const clicked = await read(op, CLICK_PLAY);
  check('Play is clicked', Boolean(clicked));
  if (!clicked) throw new Error('no Play button');

  /* The verse starts when the microphone is open, so the first pass hears
     speech rather than the silence between the click and the capture. */
  const micOpenWarm = await until(() => read(op, MIC_LIVE), 45000);
  console.log(`      microphone opened ${micOpenWarm ? `${Date.now() - warmClickedAt} ms after the click` : 'never'}`);
  /* Only a person's run needs the file played out loud; the fake device is
     already streaming it. */
  if (!FAKE) spawn('afplay', [playableWav], { stdio: 'ignore' });

  console.log(`      panel settings: ${await read(op, `window.BSP.settings.get().then((r) => JSON.stringify({ engine: r && r.settings && r.settings.sttEngine, model: r && r.settings && r.settings.sttLocalModel })).catch(() => 'unreadable')`)}`);

  const warmProbe = await waitForResult(op, 45000);
  const warm = report('warm Play', warmProbe);
  const liveAfterPlay = await read(op, `(() => {
    const s = window.__BSP_TEST__.store.getState().liveScripture;
    return JSON.stringify({
      isActive: s.isActive,
      provider: s.provider,
      level: Number((s.meter && s.meter.level || 0).toFixed(4)),
      monitoring: Boolean(s.meter && s.meter.isMonitoring),
      gateGain: s.meter ? s.meter.gateGain : null,
      transcriptLength: (s.transcript || '').length,
    });
  })()`).catch(() => 'unreadable');
  console.log(`      panel after Play: ${liveAfterPlay}`);

  if (!warmProbe || warmProbe.firstTranscriptAt === null) {
    console.log(`      onnx after Play: ${await read(op, ONNX_STATE)}`);
    console.log(`      panel notice: ${await read(op, `(() => { const el = Array.from(document.querySelectorAll('div')).find((d) => /microphone|recogniser|model|denied|failed/i.test(d.textContent || '') && (d.className || '').toString().includes('blk')); return el ? (el.textContent || '').slice(0, 200) : 'none'; })()`)}`);
  }

  check(
    'a verse is heard after Play',
    Boolean(warm && warm.relevant !== null),
    warm ? `first words with the verse in them at ${warm.relevant} ms` : 'no probe',
  );
  check(
    'the recogniser was loaded before Play was pressed',
    Boolean(warmProbe && warmProbe.readyAtClick),
    warmProbe ? (warmProbe.readyAtClick ? 'ready at the click' : 'not ready at the click') : 'no probe',
  );
  check(
    'Play to first result is inside four seconds on this machine',
    Boolean(warm && warm.hit !== null && warm.hit <= 4000),
    warm ? `${warm.hit} ms` : 'no result',
  );

  /* -------------------------------------------------------------- cold Play
     Only when asked: the model is disposed first, so Play has to load it. This
     is the case the warm-up path exists to avoid, and the number is what the
     operator used to see. */
  let cold = null;
  let coldProbe = null;
  if (COLD) {
    await read(op, CLICK_STOP);
    await wait(900);
    await read(op, `window.BSP.ai.dispose({ engine: 'onnx' }).catch(() => null)`);
    const unloaded = await until(async () => !(await read(op, `window.BSP.ai.status().then((s) => Boolean(s && s.engines && s.engines.onnx && s.engines.onnx.ready)).catch(() => true)`)), 15000);
    check('the model can be disposed, so the next Play has to load it', Boolean(unloaded));
    await read(op, `(() => {
      window.__aiTransitions = [];
      let last = '';
      window.__aiWatch = window.setInterval(() => {
        window.BSP.ai.status().then((s) => {
          const onnx = s && s.engines && s.engines.onnx;
          if (!onnx) return;
          const now = onnx.warmupState + '/ready=' + onnx.ready + '/' + onnx.modelKey;
          if (now !== last) {
            last = now;
            window.__aiTransitions.push({ at: Math.round(performance.now()), state: now });
          }
        }).catch(() => {});
      }, 100);
      return true;
    })()`);
    await read(op, CLEAR_PANEL);
    await wait(250);
    await read(op, PROBE);
    const coldClickedAt = Date.now();
    const clickedCold = await read(op, CLICK_PLAY);
    check('Play is clicked again', Boolean(clickedCold));
    /* Play has to load the model here, so the verse waits for the microphone. */
    const micOpenCold = await until(() => read(op, MIC_LIVE), 45000);
    const coldMicMs = Date.now() - coldClickedAt;
    console.log(`      microphone opened ${micOpenCold ? `${coldMicMs} ms after the cold click` : 'never'}`);
    if (!FAKE) spawn('afplay', [playableWav], { stdio: 'ignore' });
    coldProbe = await waitForResult(op, 60000);
    cold = report('cold Play', coldProbe);
    if (coldProbe) coldProbe.micOpenMs = micOpenCold ? coldMicMs : null;
    check(
      'the cold Play really had to load the model',
      Boolean(coldProbe && coldProbe.readyAtClick === false),
      coldProbe ? (coldProbe.readyAtClick ? 'it was already loaded, so this was not a cold Play' : 'not loaded at the click') : 'no probe',
    );
    /* The regression found on this machine: after a dispose the warm-up
       answered "already warm" over an empty pipeline, and every pass failed. */
    check(
      'a verse is heard after a cold Play',
      Boolean(cold && cold.hit !== null),
      cold ? `first detected verse at ${cold.hit} ms${coldProbe && coldProbe.micOpenMs ? `, microphone at ${coldProbe.micOpenMs} ms` : ''}` : 'no probe',
    );
    console.log(`      recogniser state changes: ${await read(op, `(() => { window.clearInterval(window.__aiWatch); return JSON.stringify(window.__aiTransitions || []); })()`)}`);
  }

  await read(op, CLICK_STOP).catch(() => {});

  console.log(`      model control calls: ${control.length ? JSON.stringify(control.map((c) => `${c.channel} ok=${c.ok} ready=${c.ready} state=${c.state}${c.error ? ` error=${c.error}` : ''}`)) : 'none'}`);
  console.log(`      transcription passes: ${passes.length ? JSON.stringify(passes.slice(0, 8)) : 'none'}`);

  const summary = {
    at: new Date().toISOString(),
    capture: FAKE ? 'fake-device' : 'microphone',
    passes,
    micStatus,
    model: warmProbe && warmProbe.modelKeyAtClick,
    warm,
    cold,
    warmProbe,
    coldProbe,
  };
  fs.writeFileSync(path.join(OUT, 'play-latency.json'), JSON.stringify(summary, null, 2));
  console.log(`\nlive-play-latency: ${path.join(OUT, 'play-latency.json')}`);

  if (failures.length > 0) {
    console.log(`live-play-latency: ${failures.length} failed`);
    app.exit(1);
    return;
  }
  console.log('live-play-latency: all checks passed');
  app.exit(0);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});
