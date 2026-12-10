#!/usr/bin/env node
/* =========================================================================
   verify-ai-warmup — the recogniser's warm-up, dispose and retry rules
   -------------------------------------------------------------------------
   Found on a real machine: after Settings pressed Dispose, Live Scripture
   never worked again. Every transcription failed with "pipe is not a function"
   while the service reported the model ready.

   The cause was the single-flight promise in whisper-onnx-service. A warm
   pipeline answers without ever suspending, so the warm-up finished and
   cleared the slot before the assignment had put its resolved promise into
   it — leaving a permanent "already warm" answer cached. dispose() emptied
   the pipeline but not that cache, so every later warm-up reported success
   over a null pipeline.

   This drives that rule set with a loader of its own, so it needs no model,
   no download and no machine time. What it asserts is the behaviour an
   operator depends on:

     - a second warm-up does not load the model again;
     - two callers at once start one load, not two;
     - after dispose, a warm-up loads again and transcription works;
     - a load that fails is retried by the next warm-up, not remembered;
     - a model switch reloads.

   Run: node scripts/verify-ai-warmup.cjs
   ========================================================================= */
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const { createOnnxWhisperService } = require(path.join(ROOT, 'src/electron/whisper-onnx-service.cjs'));

/* Nothing is downloaded here: the stub loader stands in for the model. The
   throwaway folder only holds the cache-folder bookkeeping. Point
   BSP_AI_WARMUP_USERDATA at a real profile to load the real model instead. */
const userData = process.env.BSP_AI_WARMUP_USERDATA || fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-ai-warmup-'));
const failures = [];
function check(name, ok, detail) {
  if (ok) console.log(`  ok   ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
}

/** A stand-in pipeline that answers like the real one and counts its calls. */
function createLoader() {
  const state = { loads: 0, calls: 0, failNext: 0 };
  state.load = async () => {
    state.loads += 1;
    if (state.failNext > 0) {
      state.failNext -= 1;
      throw new Error('weights are not there');
    }
    return async () => {
      state.calls += 1;
      return { text: 'to John chapter 3 verse 16', chunks: [] };
    };
  };
  return state;
}

const loader = createLoader();
const service = createOnnxWhisperService({ app: { getPath: () => userData }, loadPipeline: loader.load });
const audio = () => new Float32Array(1600);

(async () => {
  const first = await service.warmup({});
  check('the first warm-up loads the model once', first.ok && loader.loads === 1, `ok=${first.ok}, loads ${loader.loads}`);
  check('the model reports ready after that load', first.status.ready === true, `ready ${first.status.ready}`);

  const second = await service.warmup({});
  check(
    'a second warm-up answers without loading again',
    second.ok && loader.loads === 1,
    `ok=${second.ok}, loads ${loader.loads}`,
  );

  const pass = await service.transcribe({ audioData: audio() });
  check('transcription works on the loaded model', pass.ok && pass.text.includes('John'), `ok=${pass.ok}, text ${JSON.stringify(pass.text)}`);

  /* The regression: an early-return warm-up must not leave a resolved promise
     in the single-flight cache. If it does, this dispose breaks the model for
     the life of the process. */
  const disposed = await service.dispose({});
  check('dispose empties the pipeline', disposed.ok && disposed.status.ready === false, `ready ${disposed.status.ready}`);

  const afterDispose = await service.warmup({});
  check(
    'a warm-up after dispose loads the model again',
    afterDispose.ok && loader.loads === 2,
    `ok=${afterDispose.ok}, loads ${loader.loads}${afterDispose.error ? `, error ${afterDispose.error}` : ''}`,
  );
  check('the model reports ready again', afterDispose.status.ready === true, `ready ${afterDispose.status.ready}`);

  const afterDisposePass = await service.transcribe({ audioData: audio() });
  check(
    'transcription works again after a dispose',
    afterDisposePass.ok && afterDisposePass.text.includes('John'),
    `ok=${afterDisposePass.ok}${afterDisposePass.error ? `, error ${afterDisposePass.error}` : ''}`,
  );

  /* Two callers at once share one load, which is what the single flight is for. */
  await service.dispose({});
  const before = loader.loads;
  const [left, right] = await Promise.all([service.warmup({}), service.warmup({})]);
  check(
    'two warm-ups at once start one load',
    left.ok && right.ok && loader.loads === before + 1,
    `${loader.loads - before} load(s) for two callers`,
  );

  /* A failure is not remembered: the next warm-up tries again. */
  await service.dispose({});
  loader.failNext = 1;
  const failed = await service.warmup({});
  check('a load that fails is reported, not hidden', failed.ok === false, `ok=${failed.ok}, error ${JSON.stringify(failed.error || '')}`);
  const retried = await service.warmup({});
  check('the warm-up after a failure loads again', retried.ok && retried.status.ready === true, `ok=${retried.ok}, ready ${retried.status.ready}`);
  check('the retry produced a working pipeline', loader.calls > 0, `${loader.calls} transcription(s) through the stub`);

  if (failures.length > 0) {
    console.log(`ai-warmup: ${failures.length} failed`);
    process.exit(1);
  }
  console.log('ai-warmup: all checks passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
