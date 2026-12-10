#!/usr/bin/env node
/* =========================================================================
   asr-real-bench — the evaluation on recordings of a real service
   -------------------------------------------------------------------------
   scripts/asr-bench.cjs measures synthesised speech. This measures the other
   thing: an unedited recording of a person reading the fixed script, with the
   room noise left in. It runs the same code paths the app runs live —

     whisper-onnx-service / parakeet-service   the recogniser
     verse-detection-service                  direct, contextual, verbatim, semantic
     verse-hybrid-service                     the embedding rerank, as main.cjs
                                              wires it on verse:detect

   — and it replays each take the way the Live panel hears it: 2.0 s passes
   through the pump, an 18-word rolling window, one detection per changed
   window, run one at a time. Nothing is stubbed and no clock is simulated;
   the chunk is the unit the app actually sends.

   The audio is not in this repo. Point --audio-dir at the folder; the manifest
   in tests/fixtures/asr-real/manifest.json names the files, their SHA-256, the
   expected verses in read order, and the one short clip that is checked in so
   a real-speech check can run without the takes.

   Per take, per engine it reports:

     WER pass         one pass over each verse's own audio slice, cut at a
                      silence boundary — the shape the synthetic bench scores
     WER live         the concatenated 2 s passes over the verse's chunks: what
                      the app's running transcript actually holds
     verse top-1/5    is the true verse the first answer, or in the first five,
                      at least once while that verse was being read
     first verse      wall time from the first chunk of audio to the first
                      chunk whose top answer is the verse being read
     per chunk        mean and worst pass, and real-time factor

   It also records what only real speech shows: every detection outside a verse
   (a spoken lead-in firing), every verse with no correct top-1 (a miss), and
   every verse whose top answer moved to another verse while it was read.

   Run: node scripts/asr-real-bench.cjs
        node scripts/asr-real-bench.cjs --engines=parakeet --takes=1
        node scripts/asr-real-bench.cjs --denoise --save=real-denoised
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const MANIFEST = path.join(ROOT, 'tests', 'fixtures', 'asr-real', 'manifest.json');
const ARTIFACTS = path.join(ROOT, 'artifacts', 'asr-real');
const USER_CACHE = path.join(os.homedir(), 'Library/Application Support/bible-song-pro-studio');
const TARGET_RATE = 16000;
const CHUNK_SECONDS = 2.0;
const WINDOW_WORDS = 18;
/* The panel's final-detection floor; interim uses 0.45 and the local path only
   ever sends finals (the pass returns the whole chunk). */
const MIN_CONFIDENCE = 0.35;

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const has = (name) => argv.includes(`--${name}`);

const ENGINES = (flag('engines', 'moonshine-base,parakeet') || '').split(',').filter(Boolean);
const TAKE_FILTER = (flag('takes', '') || '').split(',').filter(Boolean);
const ALIGN_ENGINE = flag('align', 'parakeet');
const DENOISE = has('denoise');
const SAVE = flag('save', '') || (DENOISE ? 'real-denoised' : 'real');
const AUDIO_DIR = flag('audio-dir', process.env.BSP_REAL_AUDIO || '/Users/explorer02/Music/Audio Hijack/Test Recordings BSP');

/* ------------------------------------------------------------------ audio */

/** Decodes a compressed recording to mono float samples at 16 kHz. */
function decode(file) {
  const args = ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(TARGET_RATE)];
  /* Only ever on an explicit second pass: the main measurement is the audio as
     recorded. afftdn is ffmpeg's FFT denoiser, one conventional setting. */
  if (DENOISE) args.push('-af', 'afftdn=nf=-30');
  args.push('-f', 'f32le', '-');
  /* 3 to 4 minutes at 16 kHz mono float is about 15 MB; 512 MB is headroom for
     a longer take without ever being the limit that bites. */
  const run = spawnSync('ffmpeg', args, { maxBuffer: 512 * 1024 * 1024 });
  if (run.status !== 0) {
    throw new Error(`ffmpeg could not decode ${path.basename(file)}: ${String(run.stderr || '').trim().split('\n').pop()}`);
  }
  const copy = Buffer.from(run.stdout);
  return new Float32Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 4));
}

/** Frame energies in 20 ms frames, for finding the quiet edge of a slice. */
function frameEnergies(samples, frameSeconds = 0.02) {
  const size = Math.round(frameSeconds * TARGET_RATE);
  const out = [];
  for (let start = 0; start + size <= samples.length; start += size) {
    let sum = 0;
    for (let i = 0; i < size; i += 1) sum += samples[start + i] * samples[start + i];
    out.push(Math.sqrt(sum / size));
  }
  return { energies: out, frameSeconds };
}

/**
 * Moves an edge of a slice to the quietest 20 ms frame near it. A chunk
 * boundary falls mid-word as often as not, and cutting a verse there would
 * score the cut, not the recogniser.
 */
function snapToSilence(samples, time, frames) {
  const { energies, frameSeconds } = frames;
  const centre = Math.round(time / frameSeconds);
  const span = Math.round(1.2 / frameSeconds);
  let bestIndex = centre;
  let best = Infinity;
  for (let i = Math.max(0, centre - span); i <= Math.min(energies.length - 1, centre + span); i += 1) {
    if (energies[i] < best) { best = energies[i]; bestIndex = i; }
  }
  return bestIndex * frameSeconds;
}

/* --------------------------------------------------------------- scoring */

function normaliseWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u2018\u2019']/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function editDistance(a, b) {
  const row = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) row[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const saved = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = saved;
    }
  }
  return row[b.length];
}

function wer(referenceWords, hypothesisWords) {
  if (!referenceWords.length) return hypothesisWords.length ? 1 : 0;
  return editDistance(referenceWords, hypothesisWords) / referenceWords.length;
}

/** Every verse a read covers: "6-7" is two answers the matcher may give. */
function truthKeysOf(verse) {
  const bounds = String(verse.verse).split('-').map((part) => Number(part));
  const from = bounds[0];
  const to = bounds.length > 1 ? bounds[1] : bounds[0];
  const keys = [];
  for (let number = from; number <= to; number += 1) keys.push(`${verse.book}|${verse.chapter}|${number}`);
  return keys;
}

/**
 * Fits one verse into the transcript, searching only from `searchStart` on.
 *
 * Semi-global: gaps before the verse's first word and after its last cost
 * nothing, so the fit finds the best place for the verse in the audio rather
 * than forcing it to explain the whole transcript. That matters here because
 * the transcript carries the spoken lead-ins, which have no written reference,
 * and because a recogniser on real speech drops words inside the verse too.
 *
 * Returns where it fit: the first and last transcript word it matched, or null
 * when nothing in the verse could be heard at all.
 */
function fitVerse(referenceWords, hypWords, searchStart) {
  const n = referenceWords.length;
  const m = hypWords.length - searchStart;
  if (m <= 0 || n === 0) return null;
  const width = m + 1;
  const score = new Int16Array((n + 1) * width);
  const from = new Uint8Array((n + 1) * width); /* 0 diagonal, 1 up (ref gap), 2 left (hyp gap) */
  const match = (a, b) => {
    if (a === b) return 2;
    if (a.length >= 4 && b.length >= 4 && (a.startsWith(b.slice(0, 4)) || b.startsWith(a.slice(0, 4)))) return 1;
    return -1;
  };
  /* Row 0 is free: the verse may start anywhere in the search range. */
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const diagonal = score[(i - 1) * width + (j - 1)] + match(referenceWords[i - 1], hypWords[searchStart + j - 1]);
      const up = score[(i - 1) * width + j] - 1;
      const left = score[i * width + (j - 1)] - 1;
      let best = diagonal;
      let direction = 0;
      if (up > best) { best = up; direction = 1; }
      if (left > best) { best = left; direction = 2; }
      score[i * width + j] = best;
      from[i * width + j] = direction;
    }
  }
  /* The other end is free too: start from the best cell of the last row. */
  let bestJ = 0;
  for (let j = 1; j <= m; j += 1) if (score[n * width + j] > score[n * width + bestJ]) bestJ = j;
  if (bestJ === 0) return null;
  const matched = [];
  let i = n;
  let j = bestJ;
  while (i > 0 && j > 0) {
    const direction = from[i * width + j];
    if (direction === 0) {
      matched.push(searchStart + j - 1);
      i -= 1; j -= 1;
    } else if (direction === 1) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  if (!matched.length) return null;
  matched.reverse();
  return { from: matched[0], to: matched[matched.length - 1], count: matched.length };
}

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
const pct = (value) => `${(value * 100).toFixed(1)}%`;
const ms = (value) => Math.round(value);

/* --------------------------------------------------------------- engines */

function makeProfile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-real-bench-'));
  for (const name of ['huggingface-cache', 'models', 'verse-embeddings']) {
    const real = path.join(USER_CACHE, name);
    const link = path.join(dir, name);
    if (fs.existsSync(real)) fs.symlinkSync(real, link);
    else fs.mkdirSync(link);
  }
  return dir;
}

const profile = makeProfile();
const profileApp = { getPath: () => profile };

function buildEngine(key) {
  if (key === 'parakeet') {
    const { createParakeetService } = require(path.join(ROOT, 'src/electron/parakeet-service.cjs'));
    return {
      name: 'parakeet',
      note: 'sherpa-onnx nemo_transducer int8',
      async load() {
        const service = createParakeetService({ app: profileApp });
        const started = Date.now();
        const result = await service.warmup();
        if (!result.ok) throw new Error(`parakeet: ${result.error}`);
        return { ms: Date.now() - started, transcribe: (audio) => service.transcribe({ audioData: audio }) };
      },
    };
  }
  const { createOnnxWhisperService } = require(path.join(ROOT, 'src/electron/whisper-onnx-service.cjs'));
  return {
    name: key,
    note: `transformers.js ${key}`,
    async load() {
      const service = createOnnxWhisperService({ app: profileApp });
      const started = Date.now();
      const result = await service.warmup({ modelKey: key });
      if (!result.ok) throw new Error(`${key}: ${result.error}`);
      return { ms: Date.now() - started, transcribe: (audio) => service.transcribe({ audioData: audio }) };
    },
  };
}

/* ---------------------------------------------------------------- match */

function makeMatcher() {
  const { createVerseDetectionService } = require(path.join(ROOT, 'src/electron/verse-detection-service.cjs'));
  const service = createVerseDetectionService();
  service.warmIndex('KJV');
  return service;
}

async function makeHybrid() {
  try {
    const { createHybridMatcher } = require(path.join(ROOT, 'src/electron/verse-hybrid-service.cjs'));
    const matcher = await createHybridMatcher({ app: profileApp, versionId: 'KJV' });
    return matcher.ready ? matcher : null;
  } catch (_) {
    return null;
  }
}

/** The same call main.cjs makes on verse:detect, including the 150 ms cap. */
async function detect(matcher, hybrid, text) {
  let queryVector = null;
  if (hybrid) {
    try {
      queryVector = await Promise.race([
        hybrid.embed(text),
        new Promise((resolve) => setTimeout(() => resolve(null), 150)),
      ]);
    } catch (_) { /* BM25 only for this call */ }
  }
  const options = {
    versionId: 'KJV',
    modes: ['direct', 'contextual', 'verbatim', 'semantic'],
    limit: 6,
    minConfidence: MIN_CONFIDENCE,
    isFinal: true,
  };
  if (queryVector) {
    options.queryVector = queryVector;
    options.rerank = hybrid.rerank;
  }
  const started = process.hrtime.bigint();
  const result = matcher.detect(text, options);
  const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
  return { result, ms: elapsed };
}

/* ------------------------------------------------------------------ takes */

function loadManifest() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  return manifest;
}

function takeLabel(index) {
  return `Take ${String.fromCharCode(65 + index)}`;
}

/** One take through the live path: 2 s passes, rolling window, one detection. */
async function runTake(engineLoaded, matcher, hybrid, take, samples) {
  const frames = frameEnergies(samples);
  const chunkSize = Math.round(CHUNK_SECONDS * TARGET_RATE);
  const rows = [];
  let transcript = '';
  let lastWindow = '';
  let firstVerseMs = null;
  let firstVerseAt = null;
  const events = [];
  const chunkCount = Math.ceil(samples.length / chunkSize);

  for (let index = 0; index < chunkCount; index += 1) {
    const start = index * chunkSize;
    const audio = samples.subarray(start, Math.min(samples.length, start + chunkSize));
    const passStart = process.hrtime.bigint();
    const result = await engineLoaded.transcribe(audio);
    const passMs = Number(process.hrtime.bigint() - passStart) / 1e6;
    const text = String((result && result.text) || '').trim();
    transcript = `${transcript} ${text}`.trim();
    const words = transcript.split(/\s+/).filter(Boolean);
    const window = words.slice(-WINDOW_WORDS).join(' ');
    const event = {
      chunk: index,
      startSeconds: Number(((start) / TARGET_RATE).toFixed(2)),
      endSeconds: Number((Math.min(samples.length, start + chunkSize) / TARGET_RATE).toFixed(2)),
      passMs,
      text,
      detectionMs: 0,
      top1: null,
      top5: [],
      mode: null,
      confidence: null,
      window,
    };
    if (window && window !== lastWindow && window.split(/\s+/).length >= 4) {
      lastWindow = window;
      const { result: detection, ms: detectionMs } = await detect(matcher, hybrid, window);
      const list = (detection && detection.detections) || [];
      /* The app's own label: a chapter-level reference is "Isaiah 41", not
         "Isaiah 41:1", and the report has to say what the app says. */
      const ref = (hit) => hit.displayRef || `${hit.book} ${hit.chapter}:${hit.verseStart}`;
      const keyOf = (hit) => `${hit.book}|${hit.chapter}|${hit.verseStart}`;
      event.detectionMs = detectionMs;
      event.top1 = list.length ? ref(list[0]) : null;
      event.top5 = list.slice(0, 5).map(ref);
      event.top1Key = list.length ? keyOf(list[0]) : null;
      event.top5Keys = list.slice(0, 5).map(keyOf);
      event.mode = list.length ? list[0].mode : null;
      event.confidence = list.length ? Number(list[0].confidence.toFixed(2)) : null;
      events.push({ ...event });
    }
    rows.push(event);
  }
  /* Time to the first verse result is scored after the fact, against the verse
     that was being read at that chunk, so it is filled in by the caller. */
  return { rows, events, transcript, frames, firstVerseMs, firstVerseAt };
}

/* ------------------------------------------------------------- per-take */
/* Ground-truth spans come from one engine's transcript, aligned to the written
   verses, then cut at a silence boundary. Both engines are scored on the same
   spans, so neither gets an easier boundary than the other. */

function verseSpans(take, loaded, samples, frames) {
  const hypChunkOf = [];
  const hypWords = [];
  for (const row of take.rows) {
    for (const word of normaliseWords(row.text)) {
      hypWords.push(word);
      hypChunkOf.push(row.chunk);
    }
  }
  const spans = loaded.verses.map((verse) => ({
    index: verse.index,
    reference: `${verse.book} ${verse.chapter}:${verse.verse}`,
    /* A verse read as a range — Philippians 4:6-7 — is answered one verse at a
       time as the reader goes. Either one is the right answer while it is
       being read, so both are the truth for this span. */
    truthKeys: truthKeysOf(verse),
    referenceWords: normaliseWords(verse.text),
    matches: 0,
    chunkFrom: null,
    chunkTo: null,
    start: null,
    end: null,
    sliceFrom: null,
    sliceTo: null,
  }));
  /* One verse at a time, each searching only forwards from where the last one
     fitted, so a verse cannot claim audio another verse already owns. */
  let searchStart = 0;
  let totalMatched = 0;
  for (const span of spans) {
    const fit = fitVerse(span.referenceWords, hypWords, searchStart);
    if (!fit) continue;
    span.matches = fit.count;
    span.chunkFrom = hypChunkOf[fit.from];
    span.chunkTo = hypChunkOf[fit.to];
    totalMatched += fit.count;
    searchStart = fit.from + 1;
  }
  /* A verse the transcript mangled gets one more try inside the gap its
     neighbours left, so a badly heard opening line does not take a good span
     with it. */
  const firstWordAtOrAfter = (chunk) => {
    const found = hypChunkOf.findIndex((value) => value >= chunk);
    return found < 0 ? hypWords.length : found;
  };
  spans.forEach((span, i) => {
    if (span.matches >= 3) return;
    const gapStart = i > 0 ? spans[i - 1].chunkTo : 0;
    const gapEnd = i < spans.length - 1 ? spans[i + 1].chunkFrom : Math.ceil(samples.length / TARGET_RATE / CHUNK_SECONDS);
    if (gapStart === null || gapEnd === null || gapEnd <= gapStart) return;
    const from = firstWordAtOrAfter(gapStart);
    const to = firstWordAtOrAfter(gapEnd);
    const fit = fitVerse(span.referenceWords, hypWords.slice(from, to), 0);
    if (!fit || fit.count < 3) return;
    span.matches = fit.count;
    span.chunkFrom = hypChunkOf[from + fit.from];
    span.chunkTo = hypChunkOf[from + fit.to];
    span.refitted = true;
  });
  spans.totalMatched = totalMatched;
  const chunkSize = CHUNK_SECONDS;
  spans.forEach((span, i) => {
    if (span.chunkFrom === null) {
      /* Nothing aligned: give it the audio between its neighbours so it is
         still scored as a miss rather than vanishing. */
      const previous = spans[i - 1];
      const next = spans[i + 1];
      span.chunkFrom = previous && previous.chunkTo !== null ? previous.chunkTo + 1
        : (next && next.chunkFrom !== null ? Math.max(0, next.chunkFrom - 3) : 0);
      span.chunkTo = span.chunkFrom + 2;
      span.aligned = false;
    } else {
      span.aligned = true;
    }
    span.weak = !span.aligned || span.matches / span.referenceWords.length < 0.5;
    span.start = span.chunkFrom * chunkSize;
    span.end = Math.min(samples.length / TARGET_RATE, (span.chunkTo + 1) * chunkSize);
    /* The single-pass slice: the verse's own audio, widened to the quiet frame
       at each edge so the cut does not eat a word. */
    span.sliceFrom = Math.max(0, snapToSilence(samples, span.start, frames));
    span.sliceTo = Math.min(samples.length / TARGET_RATE, snapToSilence(samples, span.end, frames));
    if (span.sliceTo - span.sliceFrom > 3) {
      /* A little slack past the last aligned word: a phrase that ends on a
         stressed syllable has no silence right where the chunk ends. */
      span.sliceTo = Math.min(samples.length / TARGET_RATE, snapToSilence(samples, span.chunkTo * chunkSize + 2.0, frames));
    }
  });
  return spans;
}

function scoreDetections(rows, spans) {
  const chunkToVerse = new Map();
  spans.forEach((span) => {
    for (let chunk = span.chunkFrom; chunk <= span.chunkTo; chunk += 1) chunkToVerse.set(chunk, span);
  });
  const falseDetections = [];
  const jumps = [];
  const perVerse = spans.map((span) => ({ span, top1: null, top5: false, answers: [], firstHit: null }));
  /* A verse's last words land in the chunk after its last aligned word, and the
     speaker often adds a word of his own ("Amen", "thanks"): a detection there
     is the verse just read, arriving late, not a lead-in firing. */
  const TAIL_GRACE_SECONDS = 8;

  for (const row of rows) {
    if (!row.top1) continue;
    const verse = chunkToVerse.get(row.chunk) || null;
    if (!verse) {
      const justRead = spans
        .filter((span) => span.end <= row.startSeconds + 0.01 && row.startSeconds - span.end <= TAIL_GRACE_SECONDS)
        .sort((a, b) => b.end - a.end)[0];
      if (justRead && row.top1Key && justRead.truthKeys.includes(row.top1Key)) {
        const record = perVerse[spanIndex(spans, justRead)];
        record.answers.push({ at: row.startSeconds, top1: row.top1, late: true });
        if (!record.top1) record.top1 = row.startSeconds;
        record.top5 = true;
        continue;
      }
      /* A lead-in that names the verse about to be read is the app's spoken
         reference working, not a false detection. One that names anything
         else is a fault: the operator gets a verse nobody read. */
      const upcoming = spans
        .filter((span) => span.start >= row.startSeconds - 0.01 && span.start - row.startSeconds <= 12)
        .sort((a, b) => a.start - b.start)[0];
      const byDesign = Boolean(upcoming && row.top1Key && upcoming.truthKeys.includes(row.top1Key));
      falseDetections.push({
        at: row.startSeconds,
        fired: row.top1,
        confidence: row.confidence,
        mode: row.mode,
        heard: row.window,
        kind: byDesign ? 'lead-in-reference' : 'lead-in-wrong',
        nextVerse: upcoming ? upcoming.reference : null,
      });
      continue;
    }
    const record = perVerse[spanIndex(spans, verse)];
    record.answers.push({ at: row.startSeconds, top1: row.top1 });
    if (row.top1Key && verse.truthKeys.includes(row.top1Key)) {
      if (!record.top1) record.top1 = row.startSeconds;
      record.top5 = true;
    } else if ((row.top5Keys || []).some((key) => verse.truthKeys.includes(key))) {
      record.top5 = true;
    }
  }
  perVerse.forEach((record) => {
    const seen = [];
    for (const answer of record.answers) {
      if (seen.length && seen[seen.length - 1].top1 !== answer.top1) seen.push(answer);
      else if (!seen.length) seen.push(answer);
    }
    if (seen.length > 1) {
      jumps.push({
        verse: record.span.reference,
        at: seen.map((entry) => entry.at),
        top1: seen.map((entry) => entry.top1),
      });
    }
  });
  return { falseDetections, jumps, perVerse };
}

function spanIndex(spans, span) {
  return spans.findIndex((candidate) => candidate === span);
}

/* ------------------------------------------------------------------ main */

function printTable(rows) {
  const head = ['take', 'engine', 'WER pass', 'WER live', 'pass t1', 'pass t5', 'live t1', 'live t5', 'first verse', 'chunk ms', 'worst ms', 'RTF'];
  const lines = rows.map((r) => [
    r.take,
    r.engine,
    pct(r.werPass),
    pct(r.werLive),
    pct(r.passTop1),
    pct(r.passTop5),
    pct(r.top1),
    pct(r.top5),
    r.firstVerseMs === null ? '(none)' : `${(r.firstVerseMs / 1000).toFixed(1)} s`,
    String(ms(r.chunkMeanMs)),
    String(ms(r.chunkWorstMs)),
    r.rtf.toFixed(2),
  ]);
  const widths = head.map((cell, i) => Math.max(cell.length, ...lines.map((line) => line[i].length)));
  const pad = (cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]));
  console.log(`\n${head.map(pad).join('  ')}`);
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  lines.forEach((line) => console.log(line.map(pad).join('  ')));
}

function printFindings(label, scored, spans) {
  console.log(`\n${label}`);
  const wrongFires = scored.falseDetections.filter((hit) => hit.kind === 'lead-in-wrong');
  const referenceFires = scored.falseDetections.filter((hit) => hit.kind === 'lead-in-reference');
  console.log(`  lead-in naming the verse about to be read (working as designed): ${referenceFires.length}`);
  referenceFires.forEach((hit) => console.log(`    ${hit.at.toFixed(1)} s  → ${hit.fired}  [${hit.mode} ${hit.confidence}]`));
  if (wrongFires.length) {
    console.log('  fired on a lead-in as a different verse (fault):');
    wrongFires.forEach((hit) => console.log(
      `    ${hit.at.toFixed(1)} s  → ${hit.fired}  [${hit.mode} ${hit.confidence}]  next verse: ${hit.nextVerse}  heard: "${hit.heard}"`));
  } else {
    console.log('  fired on a lead-in as a different verse: none');
  }
  const misses = scored.perVerse.filter((record) => !record.top1);
  if (misses.length) {
    console.log('  missed verses:');
    misses.forEach((record) => console.log(
      `    ${record.span.start.toFixed(1)} s  ${record.span.reference}  top answer: ${record.answers.length ? record.answers.map((a) => a.top1).join(', ') : '(nothing)'}`));
  } else {
    console.log('  missed verses: none');
  }
  if (scored.jumps.length) {
    console.log('  top answer moved during a verse:');
    scored.jumps.forEach((jump) => console.log(
      `    ${jump.verse}: ${jump.top1.map((t, i) => `${t} at ${jump.at[i].toFixed(1)} s`).join(' → ')}`));
  } else {
    console.log('  top answer moved during a verse: no');
  }
}

async function main() {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  /* Re-writing the committed summary from a saved run, without the audio. */
  const from = flag('from', '');
  if (from) {
    const payload = JSON.parse(fs.readFileSync(path.resolve(ROOT, from), 'utf8'));
    const summary = path.join(ROOT, 'tests', 'fixtures', 'asr-real', 'results.json');
    fs.writeFileSync(summary, JSON.stringify(summarise(payload), null, 2));
    console.log(`written: ${path.relative(ROOT, summary)}`);
    return;
  }

  const manifest = loadManifest();
  const takes = manifest.takes
    .map((take, index) => ({ ...take, label: takeLabel(index), number: index + 1 }))
    .filter((take) => !TAKE_FILTER.length || TAKE_FILTER.includes(String(take.number)) || TAKE_FILTER.includes(take.label.slice(-1)));

  if (!fs.existsSync(AUDIO_DIR)) {
    throw new Error(`No audio folder at ${AUDIO_DIR}. Pass --audio-dir, or put the takes there.`);
  }

  console.log(`asr-real-bench: ${takes.length} take(s) from ${AUDIO_DIR}${DENOISE ? ' (DENOISED — separate pass)' : ''}`);
  const matcher = makeMatcher();
  const hybrid = await makeHybrid();
  console.log(`matcher: ${hybrid ? 'BM25 + embeddings' : 'BM25 only'}`);

  const results = [];
  const manifestTracking = [];

  for (const take of takes) {
    const file = path.join(AUDIO_DIR, take.file);
    if (!fs.existsSync(file)) {
      console.log(`  ${take.label}: missing ${take.file}`);
      continue;
    }
    const samples = decode(file);
    const seconds = samples.length / TARGET_RATE;
    const sha = require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    console.log(`\n${take.label} (${take.file}) — ${seconds.toFixed(1)} s, mic: ${take.microphone}${take.microphoneGuess ? ' (guess)' : ''}`);
    console.log(`  sha256 ${sha}`);
    manifestTracking.push({ label: take.label, file: take.file, seconds: Number(seconds.toFixed(2)), sha256: sha });

    const takesByEngine = {};
    for (const engineKey of ENGINES) {
      let engineLoaded;
      try {
        engineLoaded = await buildEngine(engineKey).load();
      } catch (err) {
        console.log(`  ${engineKey}: not available — ${err.message}`);
        continue;
      }
      process.stdout.write(`  ${engineKey}: replaying ${Math.round(seconds / CHUNK_SECONDS)} chunks…`);
      const run = await runTake(engineLoaded, matcher, hybrid, take, samples);
      process.stdout.write(' done\n');
      takesByEngine[engineKey] = { run, loadMs: engineLoaded.ms, transcribe: engineLoaded.transcribe };
    }
    if (!takesByEngine[ALIGN_ENGINE] && !Object.keys(takesByEngine).length) continue;
    /* Whichever transcript holds the most of the script puts the verses on the
       clock; both engines are then scored against those same spans. */
    const bySpan = Object.entries(takesByEngine).map(([key, { run }]) => ({
      key,
      spans: verseSpans(run, manifest, samples, run.frames),
    }));
    bySpan.sort((a, b) => (b.spans.totalMatched || 0) - (a.spans.totalMatched || 0));
    const { key: alignKey, spans } = bySpan[0];
    console.log(`  verses placed on the clock by ${alignKey} (${spans.totalMatched} of ${spans.reduce((sum, s) => sum + s.referenceWords.length, 0)} words heard)`);
    spans.forEach((span) => {
      const heard = takesByEngine[alignKey].run.rows
        .filter((row) => row.chunk >= span.chunkFrom && row.chunk <= span.chunkTo)
        .map((row) => row.text).join(' ').split(/\s+/).filter(Boolean);
      console.log(`    ${String(span.index + 1).padStart(2)}. ${span.reference.padEnd(14)} ${span.start.toFixed(1).padStart(6)}–${span.end.toFixed(1).padStart(6)} s  (${span.matches}/${span.referenceWords.length})  "${heard.slice(0, 5).join(' ')} … ${heard.slice(-3).join(' ')}"`);
    });

    for (const [engineKey, { run, loadMs }] of Object.entries(takesByEngine)) {
      const scored = scoreDetections(run.events, spans);
      const sliceWers = [];
      const liveWers = [];
      scored.perVerse.forEach((record) => {
        const span = record.span;
        const chunkText = run.rows
          .filter((row) => row.chunk >= span.chunkFrom && row.chunk <= span.chunkTo)
          .map((row) => row.text).join(' ');
        liveWers.push(wer(span.referenceWords, normaliseWords(chunkText)));
        record.liveText = chunkText;
      });
      /* The single-pass slice is awaited after the live replay so the replay's
         timing stays what the app would have seen. */
      const sliceCuts = [];
      for (const span of spans) {
        const audio = samples.subarray(Math.round(span.sliceFrom * TARGET_RATE), Math.round(span.sliceTo * TARGET_RATE));
        const pass = await takesByEngine[engineKey].transcribe(audio);
        const result = String((pass && pass.text) || '').trim();
        sliceCuts.push(result);
        sliceWers.push(wer(span.referenceWords, normaliseWords(result)));
      }
      /* One detection per verse's whole transcript: this is the shape the
         synthetic bench scores (one clip in, one answer out), so it is the
         number that can be put beside 81.1 % / 94.6 % without a caveat. */
      const sliceHits = [];
      for (let index = 0; index < spans.length; index += 1) {
        const text = sliceCuts[index];
        if (!text) { sliceHits.push({ top1: false, top5: false, answer: '(nothing)' }); continue; }
        /* The detection service lets a guessed verse through only on the
           second look, because that is what the wall needs to stop showing a
           quote match one verse off. A single call here would score a state
           the app is never in, so this check asks twice: the first call arms
           the guess the way the first live window does, and the second is the
           one the wall would see. Only the second call is scored. */
        await detect(matcher, hybrid, text);
        const { result } = await detect(matcher, hybrid, text);
        const list = (result && result.detections) || [];
        const keys = list.map((hit) => `${hit.book}|${hit.chapter}|${hit.verseStart}`);
        sliceHits.push({
          top1: Boolean(keys[0] && spans[index].truthKeys.includes(keys[0])),
          top5: keys.slice(0, 5).some((key) => spans[index].truthKeys.includes(key)),
          answer: list.length ? (list[0].displayRef || `${list[0].book} ${list[0].chapter}:${list[0].verseStart}`) : '(nothing)',
        });
      }

      const passes = run.rows.map((row) => row.passMs);
      const rtf = mean(run.rows.map((row) => row.passMs / ((row.endSeconds - row.startSeconds) * 1000)));
      const firstHit = scored.perVerse
        .map((record) => record.top1)
        .filter((value) => value !== null)
        .sort((a, b) => a - b)[0];
      const result = {
        take: take.label,
        file: take.file,
        microphone: take.microphone,
        engine: engineKey,
        seconds: Number(seconds.toFixed(1)),
        loadMs,
        werPass: mean(sliceWers),
        werLive: mean(liveWers),
        firstVerseMs: firstHit === undefined ? null : Math.round(firstHit * 1000),
        chunkMeanMs: mean(passes),
        chunkWorstMs: Math.max(...passes),
        rtf,
        top1: scored.perVerse.filter((record) => record.top1 !== null).length / scored.perVerse.length,
        top5: scored.perVerse.filter((record) => record.top5).length / scored.perVerse.length,
        passTop1: sliceHits.filter((hit) => hit.top1).length / sliceHits.length,
        passTop5: sliceHits.filter((hit) => hit.top5).length / sliceHits.length,
        detectionMs: mean(run.events.map((event) => event.detectionMs)),
        spans: spans.map((span, i) => ({
          reference: span.reference,
          start: Number(span.start.toFixed(2)),
          end: Number(span.end.toFixed(2)),
          matches: span.matches,
          werPass: Number(sliceWers[i].toFixed(4)),
          werLive: Number(liveWers[i].toFixed(4)),
          top1: scored.perVerse[i].top1,
          top5: scored.perVerse[i].top5,
          passAnswer: sliceHits[i].answer,
          passTop1: sliceHits[i].top1,
          passTop5: sliceHits[i].top5,
          heard: sliceCuts[i],
          liveHeard: scored.perVerse[i].liveText,
        })),
        falseDetections: scored.falseDetections,
        misses: scored.perVerse.filter((record) => !record.top1).map((record) => ({
          reference: record.span.reference,
          at: Number(record.span.start.toFixed(1)),
          answers: record.answers.map((answer) => `${answer.top1} at ${answer.at.toFixed(1)} s`),
        })),
        jumps: scored.jumps,
        rows: run.rows.map((row) => ({
          chunk: row.chunk,
          startSeconds: row.startSeconds,
          passMs: Number(row.passMs.toFixed(1)),
          text: row.text,
          top1: row.top1,
          top5: row.top5,
          mode: row.mode,
          confidence: row.confidence,
          detectionMs: Number(row.detectionMs.toFixed(1)),
        })),
      };
      results.push(result);
      printFindings(`  ${engineKey} — findings`, scored, spans);
    }
  }

  printTable(results);

  /* Combined: the mean over every verse of every take, which is what a single
     figure across "a service" means here. */
  const combined = ENGINES.filter((engine) => results.some((r) => r.engine === engine)).map((engine) => {
    const rows = results.filter((r) => r.engine === engine);
    const verses = rows.flatMap((r) => r.spans);
    return {
      engine,
      takes: rows.length,
      werPass: mean(verses.map((v) => v.werPass)),
      werLive: mean(verses.map((v) => v.werLive)),
      top1: verses.filter((v) => v.top1 !== null).length / verses.length,
      top5: verses.filter((v) => v.top5).length / verses.length,
      passTop1: verses.filter((v) => v.passTop1).length / verses.length,
      passTop5: verses.filter((v) => v.passTop5).length / verses.length,
      chunkMeanMs: mean(rows.map((r) => r.chunkMeanMs)),
      chunkWorstMs: Math.max(...rows.map((r) => r.chunkWorstMs)),
      rtf: mean(rows.map((r) => r.rtf)),
      firstVerseMs: mean(rows.map((r) => r.firstVerseMs).filter((v) => v !== null)),
      loadMs: mean(rows.map((r) => r.loadMs)),
      detectionMs: mean(rows.map((r) => r.detectionMs)),
      falseDetections: rows.flatMap((r) => r.falseDetections.filter((f) => f.kind === 'lead-in-wrong').map((f) => ({ take: r.take, ...f }))),
      leadInReferences: rows.flatMap((r) => r.falseDetections.filter((f) => f.kind === 'lead-in-reference').map((f) => ({ take: r.take, ...f }))),
      misses: rows.flatMap((r) => r.misses.map((m) => ({ take: r.take, ...m }))),
      jumps: rows.flatMap((r) => r.jumps.map((j) => ({ take: r.take, ...j }))),
      verses: verses.length,
    };
  });

  const payload = {
    at: new Date().toISOString(),
    denoised: DENOISE,
    audioDir: AUDIO_DIR,
    matcher: hybrid ? 'bm25+embeddings' : 'bm25',
    chunkSeconds: CHUNK_SECONDS,
    windowWords: WINDOW_WORDS,
    manifest: manifest.note,
    tracking: manifestTracking,
    results,
    combined,
  };
  const out = path.join(ARTIFACTS, `${SAVE}.json`);
  fs.writeFileSync(out, JSON.stringify(payload, null, 2));
  console.log(`\nwritten: ${path.relative(ROOT, out)}`);
  /* The audio is 12 MB and its per-chunk rows are megabytes more; the numbers
     and the words are what belong in history. */
  const summary = path.join(ROOT, 'tests', 'fixtures', 'asr-real', 'results.json');
  fs.writeFileSync(summary, JSON.stringify(summarise(payload), null, 2));
  console.log(`written: ${path.relative(ROOT, summary)}`);
}

/** The measurement without the per-chunk rows. */
function summarise(payload) {
  return {
    ...payload,
    results: payload.results.map((result) => {
      const trimmed = { ...result };
      delete trimmed.rows;
      return trimmed;
    }),
  };
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
