#!/usr/bin/env node
/* =========================================================================
   verify-live-scripture-latency — how late Live Scripture runs, at Play and an
   hour into a service
   -------------------------------------------------------------------------
   Two complaints, both about the same two things: what does the operator wait
   for when they press Play, and does that wait grow while the service runs.

   So this measures the two queues behind the feature, on a simulated clock and
   against a simulated recogniser and detector:

     pump — the microphone frames that wait for the on-device transcriber.
            Scenario A feeds twelve minutes of 64 ms frames through the real
            pump (src/renderer/services/live-audio-pump.ts) and asks, for every
            pass: how much audio did it carry, and how late was the oldest word
            in it.

     gate — the detection requests that wait for the main process. Scenario B
            feeds ten minutes of one request every 150 ms (the cadence of
            Deepgram interims) through the real gate
            (src/renderer/services/detection-gate.ts) and asks how deep the
            backlog got and how late the answer that was used arrived.

   Why a simulated clock: a wall-clock budget on a shared CI box fails on a busy
   day either way — too tight and it is noise, too loose and a regression walks
   through it. The recogniser here costs a stated number of milliseconds per
   second of audio and the clock is a virtual one, so the numbers are exactly
   the scheduling behaviour of this code and nothing else. The constants below
   come from measurements on the development machine (see the report): the
   warm pass at about 0.17 s per audio second, a contended pass slower than
   real time, and a cold model load of several seconds. The detection costs are
   the measured p50 and p95 of verse-detection-service.detect itself.

   The bounds are therefore about *growth*, which is what was reported: no pass
   may carry more than a couple of chunks, no queue may grow with the length of
   the service, and the last minute must not be slower than the first. A
   control at the end runs the same scenarios with the limits removed — the
   shape of the code before the fix — and fails the same bounds, which is what
   keeps this check from passing quietly.

   Run: node scripts/verify-live-scripture-latency.cjs
        node scripts/verify-live-scripture-latency.cjs --report   (numbers only)
   ========================================================================= */
'use strict';

const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { createLiveAudioPump } = require(path.join(ROOT, 'src/renderer/services/live-audio-pump.ts'));
const { createDetectionGate } = require(path.join(ROOT, 'src/renderer/services/detection-gate.ts'));

const REPORT_ONLY = process.argv.includes('--report');

/* The capture worklet's chunk: 1024 samples at 16 kHz, so 64 ms per frame. */
const FRAME_SAMPLES = 1024;
const SAMPLE_RATE = 16000;
const FRAME_MS = (FRAME_SAMPLES / SAMPLE_RATE) * 1000;
/* LOCAL_CHUNK_SECONDS in LiveScripturePanel. */
const CHUNK_SECONDS = 2.0;

/* Model costs, in milliseconds. Warm: one pass runs about 0.17 s per second of
   audio (Moonshine Base, quantised, on this Mac). Slow: a contended machine, or
   a long-form pass, is slower than the microphone and never catches up. Cold:
   the weights have to come off disk before the first pass can answer. */
const WARM_SECOND_MS = 170;
const SLOW_SECOND_MS = 1200;
const PASS_BASE_MS = 120;
const MODEL_LOAD_MS = 8000;

/* verse-detection-service.detect, measured on this machine: p50 100 ms, p95
   354 ms. Fastest first, so a run alternates them. */
const DETECT_COSTS_MS = [100, 350];
/* Deepgram Nova-2 hands back interims at roughly this cadence. */
const INTERIM_GAP_MS = 150;

const failures = [];
function check(name, ok, detail) {
  if (ok) console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
}

const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;
const median = (values) => {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const pct = (values, p) => {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};

/**
 * A virtual clock. `sleep` parks a promise until `advanceTo` walks past it, so
 * twelve simulated minutes run in a second and nothing depends on this machine.
 */
function createClock() {
  let now = 0;
  const due = [];

  async function flush() {
    /* A pass in the pump is a chain of a few awaits deep; let every
       continuation that is already runnable run before the clock moves on. */
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  }

  return {
    now: () => now,
    sleep(ms) {
      return new Promise((resolve) => due.push({ at: now + Math.max(0, ms), resolve }));
    },
    async advanceTo(target) {
      for (;;) {
        let earliest = -1;
        for (let i = 0; i < due.length; i += 1) {
          if (earliest === -1 || due[i].at < due[earliest].at) earliest = i;
        }
        if (earliest === -1 || due[earliest].at > target) break;
        const timer = due.splice(earliest, 1)[0];
        if (timer.at > now) now = timer.at;
        timer.resolve();
        await flush();
      }
      if (target > now) now = target;
      await flush();
    },
  };
}

/** Per-minute p50 of one field of a run's samples. */
function byMinute(samples, field) {
  const rows = new Map();
  for (const sample of samples) {
    const minute = Math.floor(sample.endedAt / 60000) + 1;
    if (!rows.has(minute)) rows.set(minute, []);
    rows.get(minute).push(sample[field]);
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([minute, values]) => ({ minute, count: values.length, p50: median(values) }));
}

function printMinutes(title, rows) {
  console.log(`      ${title}`);
  for (const row of rows) {
    console.log(`        minute ${String(row.minute).padStart(2)}  passes ${String(row.count).padStart(3)}  p50 ${seconds(row.p50)}`);
  }
}

/* ===========================================================================
   Scenario A — the on-device pump, twelve minutes of microphone
   ========================================================================= */
async function runAudioScenario({ label, secondMs, maxPendingChunks, minutes, warmUpMs = 0, coldLoadMs = MODEL_LOAD_MS }) {
  const clock = createClock();
  const samples = [];
  let firstResultAt = null;
  let passes = 0;

  const pump = createLiveAudioPump({
    sampleRate: SAMPLE_RATE,
    chunkSeconds: CHUNK_SECONDS,
    maxPendingChunks,
    run: async (audio) => {
      const startedAt = clock.now();
      const audioMs = (audio.length / SAMPLE_RATE) * 1000;
      passes += 1;
      const cold = passes === 1 ? coldLoadMs : 0;
      await clock.sleep(cold + PASS_BASE_MS + secondMs * (audioMs / 1000));
      const endedAt = clock.now();
      samples.push({
        endedAt,
        audioSeconds: audioMs / 1000,
        /* How late the oldest word in the pass arrives: the audio was spoken at
           the start of the window, the transcript lands at `endedAt`. */
        oldestDelay: endedAt - (startedAt - audioMs),
        /* How late the newest word is, which is what the operator watching a
           screen actually notices. */
        freshLag: endedAt - startedAt,
      });
      if (firstResultAt === null) firstResultAt = endedAt;
    },
  });

  const frame = new Float32Array(FRAME_SAMPLES);
  const totalFrames = Math.round((minutes * 60 * 1000) / FRAME_MS);
  /* A Play that waits for the model opens the microphone afterwards, so the
     frames start late by however long that wait was. */
  if (warmUpMs > 0) await clock.advanceTo(clock.now() + warmUpMs);
  for (let i = 0; i < totalFrames; i += 1) {
    pump.push(frame);
    await clock.advanceTo(clock.now() + FRAME_MS);
  }

  const stats = pump.stats();
  return {
    label,
    minutes,
    warmUpMs,
    coldLoadMs,
    firstResultMs: firstResultAt,
    stats,
    samples,
    oldest: byMinute(samples, 'oldestDelay'),
    fresh: byMinute(samples, 'freshLag'),
    maxPassSeconds: Math.max(0, ...samples.map((s) => s.audioSeconds)),
  };
}

/* ===========================================================================
   Scenario B — the detection gate, ten minutes of interim transcripts
   ========================================================================= */
async function runDetectionScenario({ label, gapMs, queueDepth, minutes }) {
  const clock = createClock();
  const requestedAt = new Map();
  const samples = [];
  let jobs = 0;

  /* The main process is one thread: every detection request that reaches it
     waits for the one before it to finish. The queue is therefore between the
     gate and the service, and a request that arrives while the thread is busy
     has to be modelled as waiting, not as running beside it. */
  let busyUntil = Promise.resolve();
  let serviceQueue = 0;
  let maxServiceQueue = 0;
  async function detect() {
    serviceQueue += 1;
    if (serviceQueue > maxServiceQueue) maxServiceQueue = serviceQueue;
    const ahead = busyUntil;
    let release;
    busyUntil = new Promise((resolve) => { release = resolve; });
    await ahead;
    serviceQueue -= 1;
    await clock.sleep(DETECT_COSTS_MS[jobs % DETECT_COSTS_MS.length]);
    jobs += 1;
    release();
  }

  const gate = createDetectionGate({
    queueDepth,
    run: async (text) => {
      await detect();
      samples.push({ endedAt: clock.now(), wait: clock.now() - requestedAt.get(text) });
    },
  });

  const total = Math.round((minutes * 60 * 1000) / gapMs);
  for (let i = 0; i < total; i += 1) {
    const text = `utterance-${i}`;
    requestedAt.set(text, clock.now());
    gate.request(text, i % 3 === 0);
    await clock.advanceTo(clock.now() + gapMs);
  }
  /* Let the backlog answer, so the last minute is a real minute and not a
     running queue that was never drained. */
  await clock.advanceTo(clock.now() + 120000);

  return { label, minutes, samples, waits: byMinute(samples, 'wait'), stats: { ...gate.stats(), maxServiceQueue } };
}

/* ===========================================================================
   Runs
   ========================================================================= */
async function main() {
  console.log('Live Scripture latency — simulated microphone and detector\n');

  const heapBefore = process.memoryUsage().heapUsed;

  /* ---------------------------------------------------------------- A */
  console.log('A. On-device engine, warm model (170 ms of work per audio second)');
  const warm = await runAudioScenario({ label: 'warm', secondMs: WARM_SECOND_MS, maxPendingChunks: 2, minutes: 12 });
  printMinutes('result delay by minute', warm.oldest);
  console.log(
    `      first result ${seconds(warm.firstResultMs)}, largest pass ${seconds(warm.maxPassSeconds * 1000)}, `
    + `most audio waiting ${seconds(warm.stats.maxPendingSeconds * 1000)}, dropped ${seconds(warm.stats.droppedSeconds * 1000)}`,
  );

  /* ------------------------------------------------- what Play waits for */
  console.log('\nB. Play while the model still has to load: the load is awaited, the microphone opens after it');
  const atPlay = await runAudioScenario({ label: 'cold-at-play', secondMs: WARM_SECOND_MS, maxPendingChunks: 2, minutes: 12, warmUpMs: MODEL_LOAD_MS, coldLoadMs: 0 });
  printMinutes('result delay by minute', atPlay.oldest);
  console.log(
    `      first result ${seconds(atPlay.firstResultMs)}, largest pass ${seconds(atPlay.maxPassSeconds * 1000)}, `
    + `most audio waiting ${seconds(atPlay.stats.maxPendingSeconds * 1000)}, dropped ${seconds(atPlay.stats.droppedSeconds * 1000)}`,
  );

  console.log('\nC. Play with the model warmed when the panel opened, so the recogniser is already in memory');
  const prewarmed = await runAudioScenario({ label: 'prewarmed', secondMs: WARM_SECOND_MS, maxPendingChunks: 2, minutes: 12, warmUpMs: 0, coldLoadMs: 0 });
  printMinutes('result delay by minute', prewarmed.oldest);
  console.log(
    `      first result ${seconds(prewarmed.firstResultMs)}, largest pass ${seconds(prewarmed.maxPassSeconds * 1000)}, `
    + `most audio waiting ${seconds(prewarmed.stats.maxPendingSeconds * 1000)}, dropped ${seconds(prewarmed.stats.droppedSeconds * 1000)}`,
  );

  /* ---------------------------------------------------------------- A slow */
  console.log('\nD. On-device engine, pass slower than the microphone (1.2 s per audio second)');
  const slow = await runAudioScenario({ label: 'slow', secondMs: SLOW_SECOND_MS, maxPendingChunks: 2, minutes: 12 });
  printMinutes('result delay by minute', slow.oldest);
  console.log(
    `      first result ${seconds(slow.firstResultMs)}, largest pass ${seconds(slow.maxPassSeconds * 1000)}, `
    + `most audio waiting ${seconds(slow.stats.maxPendingSeconds * 1000)}, dropped ${seconds(slow.stats.droppedSeconds * 1000)}`,
  );

  /* ---------------------------------------------------------------- B */
  console.log('\nE. Cloud engine, one detection request every 150 ms (detect p50 100 ms, p95 350 ms)');
  const gate = await runDetectionScenario({ label: 'gate', gapMs: INTERIM_GAP_MS, queueDepth: 1, minutes: 10 });
  printMinutes('answer delay by minute', gate.waits);
  console.log(
    `      most detections at once ${gate.stats.maxInFlight}, most waiting at the gate ${gate.stats.maxQueued}, `
    + `most waiting at the detector ${gate.stats.maxServiceQueue}, started ${gate.stats.started}, ran ${gate.samples.length}`,
  );
  console.log(`      heap ${((process.memoryUsage().heapUsed - heapBefore) / 1048576).toFixed(1)} MB over the three runs`);

  if (REPORT_ONLY) {
    console.log('\n(report only: the budgets below were not applied)');
    return 0;
  }

  /* ================================================================ budgets */
  const AUDIO_CAP_SECONDS = CHUNK_SECONDS * 2 + 0.2;

  console.log('\nBudget — Play to first result');
  check(
    'a Play that has to load the model loses no speech',
    atPlay.stats.droppedSeconds === 0,
    `dropped ${seconds(atPlay.stats.droppedSeconds * 1000)} while the model loaded`,
  );
  check(
    'a Play that has to load the model answers inside the load plus one pass',
    atPlay.firstResultMs <= MODEL_LOAD_MS + 4000,
    `first result ${seconds(atPlay.firstResultMs)} against a ${seconds(MODEL_LOAD_MS + 4000)} bound`,
  );
  check(
    'a Play on a warmed recogniser answers inside three seconds',
    prewarmed.firstResultMs <= 3000,
    `first result ${seconds(prewarmed.firstResultMs)}`,
  );
  check(
    'a Play on a warmed recogniser starts without dropping the opening speech',
    prewarmed.stats.droppedSeconds === 0 && prewarmed.stats.maxPassSeconds <= CHUNK_SECONDS + 0.1,
    `dropped ${seconds(prewarmed.stats.droppedSeconds * 1000)}, largest pass ${seconds(prewarmed.maxPassSeconds * 1000)}`,
  );

  const warmLast = warm.oldest[warm.oldest.length - 1]?.p50;
  const warmFirst = warm.oldest[0]?.p50;
  const slowLast = slow.oldest[slow.oldest.length - 1]?.p50;
  const slowFirst = slow.oldest[0]?.p50;

  console.log('\nBudget — on-device engine');
  check(
    'a pass that carries a model load still answers inside that load plus one pass',
    warm.firstResultMs <= MODEL_LOAD_MS + 4000,
    `first result ${seconds(warm.firstResultMs)} against a ${seconds(MODEL_LOAD_MS + 4000)} bound`,
  );
  check(
    'no pass ever carries more than two chunks of audio',
    warm.maxPassSeconds <= AUDIO_CAP_SECONDS && slow.maxPassSeconds <= AUDIO_CAP_SECONDS,
    `largest pass ${seconds(warm.maxPassSeconds * 1000)} warm, ${seconds(slow.maxPassSeconds * 1000)} slow, cap ${seconds(AUDIO_CAP_SECONDS * 1000)}`,
  );
  check(
    'no more than two chunks of audio ever wait for the recogniser',
    warm.stats.maxPendingSeconds <= AUDIO_CAP_SECONDS && slow.stats.maxPendingSeconds <= AUDIO_CAP_SECONDS,
    `most waiting ${seconds(warm.stats.maxPendingSeconds * 1000)} warm, ${seconds(slow.stats.maxPendingSeconds * 1000)} slow`,
  );
  check(
    'the warm engine keeps results inside three seconds',
    warmLast !== null && warmLast <= 3000,
    `last-minute p50 ${seconds(warmLast)}`,
  );
  check(
    'the warm engine is no slower at minute twelve than at minute one',
    warmFirst !== null && warmLast !== null && warmLast <= Math.max(warmFirst * 1.5, warmFirst + 300),
    `minute one ${seconds(warmFirst)} → minute twelve ${seconds(warmLast)}`,
  );
  check(
    'a pass slower than the microphone stays bounded instead of snowballing',
    slowLast !== null && slowLast <= 12000,
    `last-minute p50 ${seconds(slowLast)} (minute one ${seconds(slowFirst)})`,
  );

  const gateLast = gate.waits[gate.waits.length - 1]?.p50;
  const gateFirst = gate.waits[0]?.p50;
  console.log('\nBudget — cloud engine');
  check(
    'only one detection runs at a time',
    gate.stats.maxInFlight <= 1,
    `most at once ${gate.stats.maxInFlight}`,
  );
  check(
    'only one detection waits behind it, at the gate or at the detector',
    gate.stats.maxQueued <= 1 && gate.stats.maxServiceQueue <= 2,
    `most waiting at the gate ${gate.stats.maxQueued}, at the detector ${gate.stats.maxServiceQueue}`,
  );
  check(
    'the answer the operator sees is one detection old, not a minute old',
    gateLast !== null && gateLast <= 1200,
    `last-minute p50 ${seconds(gateLast)}`,
  );
  check(
    'detection is no slower at minute ten than at minute one',
    gateFirst !== null && gateLast !== null && gateLast <= gateFirst * 1.5 + 200,
    `minute one ${seconds(gateFirst)} → minute ten ${seconds(gateLast)}`,
  );

  /* ================================================================ control
     The same scenarios with the limits taken off — the code as it was. These
     have to break the bounds above, or the bounds are measuring nothing. */
  console.log('\nControl — the same runs with the limits removed');
  const unbounded = await runAudioScenario({ label: 'control', secondMs: SLOW_SECOND_MS, maxPendingChunks: Infinity, minutes: 12 });
  const unboundedLast = unbounded.oldest[unbounded.oldest.length - 1]?.p50;
  check(
    'an unbounded audio queue is caught by the pass budget',
    unbounded.maxPassSeconds > AUDIO_CAP_SECONDS,
    `largest pass ${seconds(unbounded.maxPassSeconds * 1000)} over the ${seconds(AUDIO_CAP_SECONDS * 1000)} cap`,
  );
  check(
    'an unbounded audio queue is caught by the growth budget',
    unbounded.last === undefined && unboundedLast !== null && unboundedLast > 12000,
    `last-minute result delay ${seconds(unboundedLast)}`,
  );
  const unboundedGate = await runDetectionScenario({ label: 'control', gapMs: INTERIM_GAP_MS, queueDepth: Infinity, minutes: 10 });
  const unboundedGateLast = unboundedGate.waits[unboundedGate.waits.length - 1]?.p50;
  check(
    'an unbounded detection queue is caught by the queue-depth budget',
    unboundedGate.stats.maxQueued > 1,
    `most waiting at the gate ${unboundedGate.stats.maxQueued}`,
  );
  check(
    'an unbounded detection queue is caught by the answer-age budget',
    unboundedGateLast !== null && unboundedGateLast > 1200,
    `last-minute p50 ${seconds(unboundedGateLast)}`,
  );

  console.log('');
  if (failures.length > 0) {
    console.log(`live-scripture-latency: ${failures.length} failed`);
    return 1;
  }
  console.log('live-scripture-latency: all checks passed');
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
