#!/usr/bin/env node
/* =========================================================================
   asr-bench — the fixed evaluation the ASR and matcher changes are judged on
   -------------------------------------------------------------------------
   Every number in docs/asr-engines.md comes from here, and it runs against the
   real code paths: whisper-onnx-service for the on-device models the app ships
   today, parakeet-service for the NeMo transducer, and verse-index-service for
   the verse matcher. Nothing is stubbed.

   What it measures, on tests/fixtures/asr-bench (36 checked-in clips plus the
   1.9 s live fixture):

     WER              word error rate against the exact spoken text
     time to first    model load + the first transcript — what an operator
                      waits for after pressing Play on a cold model
     per-chunk        mean and worst pass latency, and real-time factor
                      (pass time / audio time; below 1.0 keeps up live)
     verse top-1/5    whether a true verse is the matcher's first or one of
                      its first five answers for that transcript

   Two conditions: `clean` is the clip as checked in; `noisy` adds a fixed
   pink-noise floor at 15 dB SNR with a seeded generator, so it is the same
   audio on every machine and every run. The clean condition is optimistic
   and the noisy one is pessimistic for a real church room; neither replaces a
   recording of a real service, which this repo does not have.

   Run: node scripts/asr-bench.cjs                       (every engine, both conditions)
        node scripts/asr-bench.cjs --engines=moonshine-base,parakeet --conditions=clean
        node scripts/asr-bench.cjs --save=baseline      (writes artifacts/asr-bench/baseline.json)
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures');
const BENCH = path.join(FIXTURES, 'asr-bench');
const ARTIFACTS = path.join(ROOT, 'artifacts', 'asr-bench');
const USER_CACHE = path.join(os.homedir(), 'Library/Application Support/bible-song-pro-studio');
const TARGET_RATE = 16000;

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const WANTED_ENGINES = (flag('engines', 'moonshine-base,moonshine-tiny,whisper-tiny-en,whisper-base-multi,parakeet') || '').split(',');
const CONDITIONS = (flag('conditions', 'clean,noisy') || '').split(',');
const SAVE = flag('save', '');
const SNR_DB = Number(flag('snr', '15'));

/* ------------------------------------------------------------------ audio */

/** A WAV as mono float samples at 16 kHz. */
function readWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${path.basename(file)} is not a RIFF/WAVE file`);
  }
  let offset = 12;
  let format = null;
  let data = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === 'fmt ') {
      format = {
        channels: buf.readUInt16LE(start + 2),
        rate: buf.readUInt32LE(start + 4),
        bits: buf.readUInt16LE(start + 14),
      };
    } else if (id === 'data') {
      data = buf.subarray(start, Math.min(start + size, buf.length));
    }
    offset = start + size + (size % 2);
  }
  if (!format || !data) throw new Error(`${path.basename(file)} has no fmt/data chunk`);
  if (format.bits !== 16) throw new Error(`${path.basename(file)} is ${format.bits}-bit; the fixtures are 16-bit`);

  const frames = data.length / 2 / format.channels;
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) {
    let sum = 0;
    for (let c = 0; c < format.channels; c += 1) sum += data.readInt16LE((i * format.channels + c) * 2) / 32768;
    mono[i] = sum / format.channels;
  }
  return { samples: format.rate === TARGET_RATE ? mono : resample(mono, format.rate, TARGET_RATE), rate: TARGET_RATE };
}

/** Linear resample — good enough for a benchmark fixture, and deterministic. */
function resample(input, from, to) {
  if (from === to) return input;
  const ratio = from / to;
  const length = Math.floor(input.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const pos = i * ratio;
    const left = Math.floor(pos);
    const frac = pos - left;
    const a = input[left] || 0;
    const b = input[left + 1] || a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function rms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

/**
 * The clip plus a fixed noise floor. Pink-ish (a smoothed random walk), seeded
 * by the clip name, so the same fixture gets byte-identical noise on every
 * machine and a rerun is comparable.
 */
function addNoise(samples, seedText, snrDb) {
  let seed = 0;
  for (let i = 0; i < seedText.length; i += 1) seed = (seed * 31 + seedText.charCodeAt(i)) >>> 0;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const signal = rms(samples);
  const target = signal / Math.pow(10, snrDb / 20);
  const out = new Float32Array(samples.length);
  let walk = 0;
  for (let i = 0; i < samples.length; i += 1) {
    walk = 0.98 * walk + 0.2 * (next() * 2 - 1);
    out[i] = samples[i] + walk * 0.35 * target;
  }
  return out;
}

/* --------------------------------------------------------------- scoring */

const NUM_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};

/**
 * Terms that are compared as one token. A recogniser writes "3:16", "3 16" or
 * "three sixteen" for the same thing, and a WER that counts those as
 * different edits measures punctuation, not hearing.
 */
function normalise(text) {
  const raw = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9']+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (!(raw[i] in NUM_WORDS)) {
      out.push(raw[i].replace(/^'+|'+$/g, ''));
      continue;
    }
    /* Accumulate a spoken number: "one hundred nineteen" → 119. */
    let total = 0;
    let current = 0;
    while (i < raw.length && raw[i] in NUM_WORDS) {
      const value = NUM_WORDS[raw[i]];
      if (value === 100) current = Math.max(1, current) * 100;
      else current += value;
      i += 1;
    }
    total += current;
    i -= 1;
    out.push(String(total));
  }
  return out;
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

/** Word error rate: edits over reference length. */
function wer(reference, hypothesis) {
  const ref = normalise(reference);
  const hyp = normalise(hypothesis);
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;
  return editDistance(ref, hyp) / ref.length;
}

/* --------------------------------------------------------------- verse hit */

function makeVerses() {
  const { createVerseIndexService } = require(path.join(ROOT, 'src/electron/verse-index-service.cjs'));
  const index = createVerseIndexService();
  index.warm('KJV');
  return index;
}

async function verseHit(index, transcript, truth, hybrid) {
  const hits = hybrid
    ? await hybrid.search(transcript, { versionId: 'KJV', limit: 5 })
    : index.search(transcript, { versionId: 'KJV', limit: 5 });
  const truthKey = `${truth.book}|${truth.chapter}|${truth.verse}`;
  const key = (hit) => `${hit.book}|${hit.chapter}|${hit.verse}`;
  return {
    top1: hits.length > 0 && key(hits[0]) === truthKey,
    top5: hits.some((hit) => key(hit) === truthKey),
    answer: hits.length > 0 ? `${hits[0].book} ${hits[0].chapter}:${hits[0].verse}` : '(nothing)',
  };
}

/* ---------------------------------------------------------------- engines */

/**
 * A temporary profile that borrows the operator's real model caches through
 * symlinks. Downloads therefore land in the same cache the app uses, so a
 * model fetched here is a model the app finds later.
 */
function makeProfile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-asr-bench-'));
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

function localEngine(modelKey) {
  const { createOnnxWhisperService } = require(path.join(ROOT, 'src/electron/whisper-onnx-service.cjs'));
  return {
    name: modelKey,
    note: `transformers.js ${modelKey}`,
    async load() {
      const service = createOnnxWhisperService({ app: profileApp });
      const started = Date.now();
      const result = await service.warmup({ modelKey });
      if (!result.ok) throw new Error(`${modelKey}: ${result.error}`);
      return { ms: Date.now() - started, transcribe: (audio) => service.transcribe({ audioData: audio }) };
    },
  };
}

function parakeetEngine() {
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

function buildEngine(key) {
  if (key === 'parakeet') return parakeetEngine();
  return localEngine(key);
}

/* ------------------------------------------------------------------ main */

function loadClips() {
  const manifest = JSON.parse(fs.readFileSync(path.join(BENCH, 'manifest.json'), 'utf8'));
  const clips = manifest.clips.map((clip) => {
    const wav = readWav(path.join(BENCH, clip.file));
    return {
      id: clip.file,
      text: clip.text,
      reference: clip.reference,
      samples: wav.samples,
      seconds: wav.samples.length / TARGET_RATE,
    };
  });
  /* The checked-in live fixture, at 48 kHz, so the bench shares the app's own
     end-to-end test clip as well as the synthesised set. */
  const live = path.join(FIXTURES, 'live-verse.wav');
  if (fs.existsSync(live)) {
    const wav = readWav(live);
    clips.unshift({
      id: 'live-verse.wav',
      text: 'Turn with me to John chapter three verse sixteen',
      reference: { book: 'John', chapter: 3, verse: 16 },
      samples: wav.samples,
      seconds: wav.samples.length / TARGET_RATE,
    });
  }
  return clips;
}

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
const pct = (values, p) => {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};
const ms = (value) => Math.round(value);
const pct100 = (value) => `${(value * 100).toFixed(1)}%`;

async function runEngine(engine, clips, condition, verses, hybrid) {
  const loaded = await engine.load();
  const rows = [];
  for (const clip of clips) {
    const audio = condition === 'noisy' ? addNoise(clip.samples, clip.id + condition, SNR_DB) : clip.samples;
    const started = process.hrtime.bigint();
    const result = await loaded.transcribe(audio);
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    const text = String((result && result.text) || '').trim();
    const hit = await verseHit(verses, text, clip.reference, hybrid);
    rows.push({
      id: clip.id,
      seconds: Number(clip.seconds.toFixed(2)),
      ms: elapsed,
      ok: Boolean(result && result.ok),
      error: (result && result.error) || '',
      text,
      wer: wer(clip.text, text),
      verseTop1: hit.top1,
      verseTop5: hit.top5,
      verseAnswer: hit.answer,
    });
    process.stdout.write(`\r  ${engine.name.padEnd(18)} ${condition.padEnd(6)} ${rows.length}/${clips.length}`);
  }
  process.stdout.write('\n');
  const latencies = rows.map((row) => row.ms);
  return {
    engine: engine.name,
    note: engine.note,
    condition,
    loadMs: loaded.ms,
    firstResultMs: loaded.ms + rows[0].ms,
    latencyMeanMs: mean(latencies),
    latencyWorstMs: Math.max(...latencies),
    latencyP95Ms: pct(latencies, 0.95),
    realTimeFactor: mean(rows.map((row) => row.ms / (row.seconds * 1000))),
    wer: mean(rows.map((row) => row.wer)),
    werWorst: Math.max(...rows.map((row) => row.wer)),
    top1: mean(rows.map((row) => (row.verseTop1 ? 1 : 0))),
    top5: mean(rows.map((row) => (row.verseTop5 ? 1 : 0))),
    failures: rows.filter((row) => !row.ok).length,
    rows,
  };
}

function printTable(results) {
  const head = ['engine', 'cond', 'WER', 'first', 'mean ms', 'worst ms', 'RTF', 'top-1', 'top-5'];
  const lines = results.map((r) => [
    r.engine,
    r.condition,
    pct100(r.wer),
    `${ms(r.firstResultMs)} ms`,
    `${ms(r.latencyMeanMs)}`,
    `${ms(r.latencyWorstMs)}`,
    r.realTimeFactor.toFixed(2),
    pct100(r.top1),
    pct100(r.top5),
  ]);
  const widths = head.map((cell, i) => Math.max(cell.length, ...lines.map((line) => line[i].length)));
  const pad = (cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]));
  console.log(`\n${head.map(pad).join('  ')}`);
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  lines.forEach((line) => console.log(line.map(pad).join('  ')));
}

async function main() {
  fs.mkdirSync(ARTIFACTS, { recursive: true });

  /* Re-scoring saved transcripts. Re-running the engines to compare two
     matchers would change the audio-side noise as well as the matcher, and the
     matcher is the only thing being compared. */
  const transcriptsFrom = flag('transcripts', '');
  if (transcriptsFrom) {
    const saved = JSON.parse(fs.readFileSync(path.resolve(ROOT, transcriptsFrom), 'utf8'));
    const verses = makeVerses();
    let hybrid = null;
    if (flag('hybrid', '')) {
      const { createHybridMatcher } = require(path.join(ROOT, 'src/electron/verse-hybrid-service.cjs'));
      hybrid = await createHybridMatcher({ app: profileApp });
      console.log(hybrid.ready ? 'matcher: BM25 + embeddings' : `matcher: BM25 only (${hybrid.reason})`);
    }
    const references = new Map(loadClips().map((clip) => [clip.id, clip.reference]));
    const rescored = [];
    for (const result of saved.results) {
      const rows = [];
      for (const row of result.rows) {
        const hit = await verseHit(verses, row.text, references.get(row.id) || { book: '', chapter: 0, verse: 0 }, hybrid);
        rows.push({ ...row, verseTop1: hit.top1, verseTop5: hit.top5, verseAnswer: hit.answer });
      }
      const score = (key) => rows.reduce((sum, row) => sum + (row[key] ? 1 : 0), 0) / Math.max(1, rows.length);
      rescored.push({ ...result, top1: score('verseTop1'), top5: score('verseTop5'), rows });
    }
    printTable(rescored);
    const payload = { at: new Date().toISOString(), replayed: transcriptsFrom, matcher: hybrid ? 'bm25+embeddings' : 'bm25', results: rescored };
    const out = path.join(ARTIFACTS, `${SAVE || 'rescored'}.json`);
    fs.writeFileSync(out, JSON.stringify(payload, null, 2));
    console.log(`\nwritten: ${path.relative(ROOT, out)}`);
    return;
  }

  const clips = loadClips();
  const seconds = clips.reduce((sum, clip) => sum + clip.seconds, 0);
  console.log(`asr-bench: ${clips.length} clips, ${seconds.toFixed(1)} s of speech, ${CONDITIONS.join(' + ')}`
    + `${CONDITIONS.includes('noisy') ? ` (${SNR_DB} dB SNR)` : ''}\n`);

  const verses = makeVerses();
  let hybrid = null;
  if (flag('hybrid', '')) {
    const { createHybridMatcher } = require(path.join(ROOT, 'src/electron/verse-hybrid-service.cjs'));
    hybrid = await createHybridMatcher({ app: profileApp, versionId: 'KJV' });
    console.log(hybrid.ready ? 'verse matcher: BM25 + embeddings' : `verse matcher: BM25 only (${hybrid.reason})`);
  }

  const results = [];
  for (const engineKey of WANTED_ENGINES) {
    let engine;
    try {
      engine = buildEngine(engineKey);
    } catch (err) {
      console.log(`  ${engineKey}: not available — ${err.message}`);
      continue;
    }
    for (const condition of CONDITIONS) {
      try {
        results.push(await runEngine(engine, clips, condition, verses, hybrid));
      } catch (err) {
        console.log(`  ${engineKey} (${condition}): failed — ${err.message}`);
      }
    }
  }

  printTable(results);

  const payload = {
    at: new Date().toISOString(),
    condition: { noisySnrDb: SNR_DB, clips: clips.length, seconds: Number(seconds.toFixed(1)) },
    matcher: hybrid ? (hybrid.ready ? 'bm25+embeddings' : 'bm25') : 'bm25',
    results,
  };
  const out = path.join(ARTIFACTS, `${SAVE || 'run'}.json`);
  fs.writeFileSync(out, JSON.stringify(payload, null, 2));
  console.log(`\nwritten: ${path.relative(ROOT, out)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
