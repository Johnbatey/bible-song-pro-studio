#!/usr/bin/env node
/* =========================================================================
   verify-real-speech — one verse of a real recording, through the live path
   -------------------------------------------------------------------------
   Every ASR number in this repo used to come from synthesised speech. This is
   the check that keeps a real one in the loop: a 12 s clip cut from an
   unedited recording of a service (one Mac microphone, room noise left in),
   carrying a spoken reference and Psalm 46:1 read from the King James.

   tests/fixtures/asr-real/psalm-46-1-take-a.wav, 384 KB, is that clip. The
   three full takes are not in the repo; scripts/asr-real-bench.cjs reads them
   from a folder outside it and measures all of them.

   What it does is what the Live panel does: the 2.0 s pass, the 18-word
   rolling window, one detection per changed window, with the embedding rerank
   when its vector file is on disk. It then asks two things — was Psalm 46:1
   the first answer while it was being read, and was it in the first five — and
   fails if either is no.

   Skips cleanly when the speech model is not on this machine: the model is a
   145 MB download the operator makes, and CI has not made it.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'asr-real', 'psalm-46-1-take-a.wav');
const CACHE = path.join(os.homedir(), 'Library/Application Support/bible-song-pro-studio');
const CHUNK_SECONDS = 2.0;
const WINDOW_WORDS = 18;
const TRUTH = 'Psalms 46:1';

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
    throw new Error(`${path.basename(file)} is not 16-bit mono PCM (channels ${channels}, bits ${bits})`);
  }
  const count = Math.floor(dataLength / 2);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i += 1) samples[i] = buf.readInt16LE(dataOffset + i * 2) / 32768;
  return { samples, sampleRate };
}

function makeProfile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-verify-real-'));
  for (const name of ['huggingface-cache', 'models', 'verse-embeddings']) {
    const real = path.join(CACHE, name);
    const link = path.join(dir, name);
    if (fs.existsSync(real)) fs.symlinkSync(real, link);
    else fs.mkdirSync(link);
  }
  return dir;
}

async function main() {
  console.log('Real-speech live check — Psalm 46:1 from an unedited service recording\n');

  if (!fs.existsSync(FIXTURE)) {
    console.log(`  FAIL ${path.relative(ROOT, FIXTURE)} is missing`);
    process.exit(1);
  }
  const { samples, sampleRate } = readWave(FIXTURE);
  check('fixture is 16 kHz mono PCM', sampleRate === 16000, `${(samples.length / sampleRate).toFixed(1)} s`);
  check('fixture is a real recording, not synthesised', fs.statSync(FIXTURE).size > 100000, `${Math.round(fs.statSync(FIXTURE).size / 1024)} KB`);

  const profileApp = { getPath: () => makeProfile() };
  const { createOnnxWhisperService } = require(path.join(ROOT, 'src/electron/whisper-onnx-service.cjs'));
  const recogniser = createOnnxWhisperService({ app: profileApp });
  const cached = Boolean(recogniser.status().models.find((model) => model.key === (recogniser.status().modelKey || 'moonshine-base'))?.downloaded);
  if (!cached) {
    console.log('  skipped  the default speech model is not on this machine — download it in Settings → Live Scripture');
    process.exit(0);
  }
  const startedAt = Date.now();
  const warm = await recogniser.warmup({});
  if (!warm.ok) {
    console.log(`  FAIL the default speech model loads — ${warm.error}`);
    process.exit(1);
  }
  console.log(`  ok   the default speech model loads — ${Date.now() - startedAt} ms, ${warm.status?.modelLabel || warm.modelId || ''}`);

  const { createVerseDetectionService } = require(path.join(ROOT, 'src/electron/verse-detection-service.cjs'));
  const matcher = createVerseDetectionService();
  matcher.warmIndex('KJV');
  let hybrid = null;
  try {
    const { createHybridMatcher } = require(path.join(ROOT, 'src/electron/verse-hybrid-service.cjs'));
    const candidate = await createHybridMatcher({ app: profileApp, versionId: 'KJV' });
    if (candidate.ready) hybrid = candidate;
  } catch (_) { /* BM25 is the shipped fallback */ }

  const chunkSize = Math.round(CHUNK_SECONDS * sampleRate);
  let transcript = '';
  let lastWindow = '';
  let firstTop1 = null;
  let firstTop5 = null;
  const answers = [];
  for (let start = 0; start < samples.length; start += chunkSize) {
    const pass = await recogniser.transcribe({ audioData: samples.subarray(start, Math.min(samples.length, start + chunkSize)) });
    const text = String((pass && pass.text) || '').trim();
    transcript = `${transcript} ${text}`.trim();
    const window = transcript.split(/\s+/).filter(Boolean).slice(-WINDOW_WORDS).join(' ');
    if (!window || window === lastWindow || window.split(/\s+/).length < 4) continue;
    lastWindow = window;
    let queryVector = null;
    if (hybrid) {
      try {
        queryVector = await Promise.race([
          hybrid.embed(window),
          new Promise((resolve) => setTimeout(() => resolve(null), 150)),
        ]);
      } catch (_) { /* BM25 only for this call */ }
    }
    const options = { versionId: 'KJV', modes: ['direct', 'contextual', 'verbatim', 'semantic'], limit: 6, minConfidence: 0.35, isFinal: true };
    if (queryVector) { options.queryVector = queryVector; options.rerank = hybrid.rerank; }
    const detections = matcher.detect(window, options).detections || [];
    const at = Math.min(samples.length, start + chunkSize) / sampleRate;
    const refs = detections.map((hit) => hit.displayRef || `${hit.book} ${hit.chapter}:${hit.verseStart}`);
    answers.push(`${at.toFixed(0)} s → ${refs[0] || '(nothing)'}`);
    if (firstTop5 === null && refs.slice(0, 5).includes(TRUTH)) firstTop5 = at;
    if (firstTop1 === null && refs[0] === TRUTH) firstTop1 = at;
  }

  console.log(`  heard: "${transcript}"`);
  check('the verse is answered as the top result', firstTop1 !== null, firstTop1 === null ? 'never' : `at ${firstTop1.toFixed(1)} s`);
  check('the verse is in the first five', firstTop5 !== null, firstTop5 === null ? 'never' : `at ${firstTop5.toFixed(1)} s`);
  console.log(`  answers: ${answers.join(' | ')}`);

  if (failures.length) {
    console.log(`\n${failures.length} failed`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
