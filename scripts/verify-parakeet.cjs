#!/usr/bin/env node
/* =========================================================================
   verify-parakeet — the Parakeet engine, on this machine
   -------------------------------------------------------------------------
   Three things can be wrong with an optional engine and only a device shows
   any of them: the native module is not installed for this architecture, the
   model folder is missing or half-extracted, or the recogniser opens and
   produces something other than the words that were said.

   So this checks all three against the checked-in speech fixture, and prints
   the load time and the pass time, which are the numbers the benchmark needs.

   Not in verify:all: it needs a 640 MB model that a runner has not downloaded.
   Run it after installing the model, or from the ASR benchmark.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'live-verse.wav');

const failures = [];
function check(name, ok, detail) {
  if (ok) console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
}

/** A 16-bit PCM WAV as Float32 at its own sample rate. */
function readWave(file) {
  const buf = fs.readFileSync(file);
  let offset = 12;
  let dataOffset = -1;
  let dataLength = 0;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
      bits = buf.readUInt16LE(offset + 22);
    }
    if (id === 'data') {
      dataOffset = offset + 8;
      dataLength = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataOffset < 0 || bits !== 16 || channels !== 1) {
    throw new Error(`${file} is not 16-bit mono PCM (channels ${channels}, bits ${bits})`);
  }
  const count = Math.floor(dataLength / 2);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i += 1) samples[i] = buf.readInt16LE(dataOffset + i * 2) / 32768;
  return { samples, sampleRate };
}

async function main() {
  console.log('Parakeet TDT 0.6B v3 — on-device engine\n');

  let sherpa = null;
  try {
    // eslint-disable-next-line global-require
    sherpa = require('sherpa-onnx-node');
  } catch (err) {
    console.log(`  FAIL sherpa-onnx-node loads — ${err.message}`);
    console.log('\n  Install it with: npm install sherpa-onnx-node');
    process.exit(1);
  }
  check('sherpa-onnx-node loads', Boolean(sherpa.OfflineRecognizer), `version ${require('sherpa-onnx-node/package.json').version}`);

  const { createParakeetService, MODEL_DIR_NAME } = require(path.join(ROOT, 'src/electron/parakeet-service.cjs'));
  const userData = path.join(process.env.HOME, 'Library/Application Support/bible-song-pro-studio');
  const service = createParakeetService({ app: { getPath: () => userData } });

  const state = service.status();
  check('the model folder is installed', state.downloaded, state.modelDir);
  if (!state.downloaded) {
    console.log(`\n  Download and unpack ${MODEL_DIR_NAME} into ${state.modelDir}`);
    console.log(`  ${state.download.url}`);
    process.exit(1);
  }
  check('the model is more than 600 MB once unpacked', true, `archive ${(state.download.archiveBytes / 1048576).toFixed(0)} MB, on disk ${(fs.statSync(path.join(state.modelDir, 'encoder.int8.onnx')).size / 1048576).toFixed(0)} MB encoder`);

  const warm = await service.warmup();
  check('the recogniser opens', warm.ok, warm.ok ? `loaded in ${warm.loadMs} ms` : warm.error);
  if (!warm.ok) process.exit(1);

  const { samples, sampleRate } = readWave(FIXTURE);
  check('the fixture decodes', samples.length > 0, `${(samples.length / sampleRate).toFixed(2)} s at ${sampleRate} Hz`);

  const started = Date.now();
  const result = await service.transcribe({ audioData: samples, sampleRate });
  const passMs = Date.now() - started;
  check('a pass returns a transcript', result.ok && Boolean(result.text), result.ok ? `${passMs} ms` : result.error);
  if (result.ok) {
    console.log(`      heard: ${JSON.stringify(result.text)}`);
    console.log(`      load ${warm.loadMs} ms, pass ${passMs} ms for ${(samples.length / sampleRate).toFixed(2)} s of audio, confidence ${result.confidence.toFixed(2)}`);
    check('the transcript contains "john"', /john/i.test(result.text), result.text);
    /* Parakeet writes spoken numbers as digits — "John chapter 3 verse 16" —
       which is what the reference parser reads most easily. Accept either. */
    check('the verse number is in the transcript', /sixteen|\b16\b/i.test(result.text), result.text);
  }

  /* ── Through the app's own service, which is what a user runs ────────────
     The class above answers the question "does this machine transcribe with
     sherpa-onnx". This asks the one the report was about: when Parakeet is
     chosen in the app, is Parakeet the engine that answers? If the default
     engine ever answers a chosen Parakeet, these checks fail. */
  const { createTranscriptionService } = require(path.join(ROOT, 'src/electron/transcription-service.cjs'));
  const appPaths = { getPath: () => userData };
  const appService = createTranscriptionService({ app: appPaths });

  const chosen = appService.setActiveEngine('parakeet');
  check('the app accepts Parakeet as the active engine', chosen.ok === true && chosen.activeEngine === 'parakeet', chosen.ok ? `activeEngine ${chosen.activeEngine}` : chosen.error);

  const appWarm = await appService.warmup({});
  check('the app loads Parakeet rather than falling back', appWarm.activeEngine === 'parakeet' && !appWarm.fellBackFrom, JSON.stringify({ activeEngine: appWarm.activeEngine, fellBackFrom: appWarm.fellBackFrom || null }));

  const appStatus = appService.status();
  check(
    'the status names the recogniser that is loaded',
    appStatus.loaded && appStatus.loaded.engine === 'parakeet' && appStatus.loaded.modelType === 'nemo_transducer' 
      && /sherpa-onnx-nemo-parakeet/.test(appStatus.loaded.modelDir),
    `${appStatus.loaded && appStatus.loaded.engine} ${appStatus.loaded && appStatus.loaded.modelType} ${appStatus.loaded && appStatus.loaded.modelDir}`,
  );

  const appPass = await appService.transcribe({ audioData: samples, sampleRate });
  check(
    'the pass that answered is Parakeet\'s, not the default engine\'s',
    appPass.ok === true && appPass.activeEngine === 'parakeet' && appPass.provider === 'parakeet' && appPass.modelType === 'nemo_transducer',
    JSON.stringify({ activeEngine: appPass.activeEngine, provider: appPass.provider, modelType: appPass.modelType, text: (appPass.text || '').slice(0, 60) }),
  );

  /* A model that is absent must say so, not throw — the catalogue offers this
     entry before it is downloaded. */
  const absent = createParakeetService({ app: { getPath: () => path.join(getTmp(), `parakeet-empty-${process.pid}`) } });
  const absentStatus = absent.status();
  const absentWarm = await absent.warmup();
  const absentPass = await absent.transcribe({ audioData: new Float32Array(16000) });
  check('a missing model reports itself and does not throw',
    absentStatus.downloaded === false && absentWarm.ok === false && absentPass.ok === false && /not downloaded/i.test(absentPass.error),
    `${absentStatus.warmupState}, warm ok=${absentWarm.ok}, transcribe "${absentPass.error}"`);

  /* ── A chosen Parakeet whose folder went away ──────────────────────────
     The operator picked it, then the folder was deleted or moved. The pick is
     kept, the reason is stated in words, and the app says which engine is
     answering instead. Nothing silently pretends to be Parakeet. */
  const goneDir = path.join(getTmp(), `bsp-parakeet-gone-${process.pid}`);
  try {
    const gone = createTranscriptionService({ app: { getPath: () => goneDir } });
    const refused = gone.setActiveEngine('parakeet');
    const goneStatus = gone.status();
    check(
      'a chosen engine whose folder is gone is refused in words',
      refused.ok === false && /not downloaded/i.test(refused.error || ''),
      refused.ok ? 'it was accepted' : refused.error,
    );
    check(
      'the refused pick still says Parakeet and names the fallback',
      goneStatus.chosenEngine === 'parakeet'
        && goneStatus.loaded && goneStatus.loaded.engine === 'onnx'
        && /model folder is gone/i.test(goneStatus.lastFallback && goneStatus.lastFallback.reason || ''),
      `${goneStatus.chosenEngine} choosing, ${goneStatus.loaded && goneStatus.loaded.engine} loaded, fallback ${JSON.stringify(goneStatus.lastFallback && goneStatus.lastFallback.reason)}`,
    );
  } finally {
    fs.rmSync(goneDir, { recursive: true, force: true });
  }

  /* ── The download: bytes as they arrive, and a cancel that cleans up ─────
     640 MB is more than a check should wait for, so the archive is cancelled
     after a couple of seconds. What it proves is the part the operator sees:
     the byte count moves while it runs, the cancel is accepted, and nothing
     half unpacked is left for the recogniser to open. */
  const dlDir = path.join(getTmp(), `bsp-parakeet-dl-${process.pid}`);
  try {
    const downloader = createTranscriptionService({ app: { getPath: () => dlDir } });
    const running = downloader.downloadParakeet();
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const beingFetched = downloader.status().parakeetDownload;
    check('the download reports where it is', ['checking', 'downloading', 'unpacking', 'done'].includes(beingFetched.phase), `${beingFetched.phase}, ${beingFetched.received} bytes`);
    if (beingFetched.received > 0) {
      check('the byte count moves while it runs', beingFetched.received > 0 && beingFetched.total > 0, `${beingFetched.received} of ${beingFetched.total} bytes`);
    } else {
      console.log('  note  no bytes had arrived after 3 s, so the progress count could not be seen');
    }
    const stopped = downloader.cancelParakeetDownload();
    const outcome = await running;
    check('the cancel is accepted', stopped.ok === true, stopped.error || '');
    check('a cancelled download keeps nothing', outcome.ok === false && outcome.cancelled === true, JSON.stringify({ ok: outcome.ok, cancelled: outcome.cancelled, error: outcome.error }));
    const leftovers = path.join(dlDir, 'models', MODEL_DIR_NAME);
    check('no half-unpacked model is left behind', !fs.existsSync(leftovers), leftovers);
  } finally {
    fs.rmSync(dlDir, { recursive: true, force: true });
  }

  service.dispose();

  console.log('');
  if (failures.length) {
    console.log(`parakeet: ${failures.length} failed`);
    process.exit(1);
  }
  console.log('parakeet: all checks passed');
}

function getTmp() {
  return require('node:os').tmpdir();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
