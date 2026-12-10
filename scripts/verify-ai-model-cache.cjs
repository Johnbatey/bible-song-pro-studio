/* ── A half-finished model download must not brick the on-device recogniser ──
 *
 * #38 reported the speech model refusing to download with
 *
 *   EPERM: operation not permitted, open '…\huggingface-cache\onnx-community\
 *   moonshine-base-ONNX\onnx\decoder_model_merged_quantized.onnx'
 *
 * and the only way out was reinstalling the app. The cause was the cache
 * itself: an interrupted download leaves the model folder behind with a
 * truncated `.onnx` in it, the old "is it cached?" check only asked whether the
 * folder existed, and every later attempt then died opening that file.
 *
 * This drives the repair with a loader that fails the way Windows did, so it
 * needs no model, no network and no 145 MB download:
 *
 *   1. a folder without usable weights is not "downloaded" (the UI used to say
 *      it was, which is why no download was ever offered again);
 *   2. a model that is not all there is cleared before the next attempt writes
 *      into it;
 *   3. a write that fails with EPERM drops the file it could not write and
 *      tries once more, and the second attempt succeeds;
 *   4. the operator is told what happened in words they can act on, instead of
 *      a syscall name.
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createOnnxWhisperService,
  LOCAL_MODELS,
  modelCacheDir,
  isModelCached,
  discardModelCache,
  isLockedFileError,
  describeModelLoadError,
  loadWithCacheRepair,
  MIN_WEIGHT_BYTES,
} = require('../src/electron/whisper-onnx-service.cjs');

/* The service derives the cache from userData, so the temp folder is the
   profile and the cache is the folder it makes inside it. */
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-model-cache-'));
const cacheDir = path.join(userData, 'huggingface-cache');
process.on('exit', () => {
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
});

const model = LOCAL_MODELS.find((m) => m.key === 'moonshine-base') || LOCAL_MODELS[0];
const modelDir = modelCacheDir(cacheDir, model);
const weightsDir = path.join(modelDir, 'onnx');
const onnxFile = path.join(weightsDir, 'decoder_model_merged_quantized.onnx');

function writeFile(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes, 1));
}

/* The way Windows reported it: the code, the path, and nothing an operator in a
   booth could act on. */
function lockedFileError() {
  return Object.assign(
    new Error(`EPERM: operation not permitted, open '${onnxFile}'`),
    { code: 'EPERM', path: onnxFile },
  );
}

async function run() {
  console.log('Testing that a damaged model cache repairs itself instead of failing forever (#38)...');

  /* 1. No folder at all is not downloaded. */
  assert.equal(isModelCached(cacheDir, model), false, 'a model with no folder must not read as downloaded');

  /* 2. A folder left by an aborted download is not downloaded either. This is
        the assertion that would have failed before the fix: the folder existed,
        so the status said "downloaded" while the weights were missing. */
  fs.mkdirSync(weightsDir, { recursive: true });
  assert.equal(isModelCached(cacheDir, model), false, 'an empty model folder must not read as downloaded');
  writeFile(onnxFile, 0);
  assert.equal(isModelCached(cacheDir, model), false, 'a zero-length .onnx must not read as downloaded');
  const service = createOnnxWhisperService({ app: { getPath: () => userData } });
  const listed = service.status().models.find((m) => m.key === model.key);
  assert.equal(listed.downloaded, false, 'the settings row must offer the download again for an aborted download');

  /* 3. A fragment is not a download. This is the assertion that fails on the
        old rule, which accepted any file with a byte in it: a write that the
        machine interrupted leaves a small file behind, the app called it
        downloaded, and every load then died opening it — the EPERM in #38. */
  writeFile(onnxFile, 64);
  assert.equal(isModelCached(cacheDir, model), false, 'a truncated weight file must not read as downloaded');
  assert.equal(
    service.status().models.find((m) => m.key === model.key).downloaded,
    false,
    'the settings row must offer the download again after an interrupted write',
  );

  /* 3b. Real weights are downloaded. */
  writeFile(onnxFile, MIN_WEIGHT_BYTES + 1024);
  assert.equal(isModelCached(cacheDir, model), true, 'a model with weights in it must read as downloaded');
  assert.equal(
    service.status().models.find((m) => m.key === model.key).downloaded,
    true,
    'a downloaded model must read as downloaded',
  );

  /* 4. An attempt that fails on EPERM drops the file it could not write and
        tries once more — the retry is what the operator gets from the download
        button, without a reinstall. */
  writeFile(path.join(modelDir, 'tokenizer.json'), 128);
  let attempts = 0;
  const recovered = await loadWithCacheRepair({
    cacheDir,
    model,
    load: async () => {
      attempts += 1;
      if (attempts === 1) throw lockedFileError();
      assert.equal(fs.existsSync(onnxFile), false, 'the file that could not be written must be gone before the retry');
      assert.equal(fs.existsSync(path.join(modelDir, 'tokenizer.json')), true, 'the retry must not throw away the rest of the model');
      return { loaded: true };
    },
  });
  assert.equal(attempts, 2, `a locked file must be retried once (attempts: ${attempts})`);
  assert.deepEqual(recovered, { loaded: true }, 'the retry must be allowed to succeed');

  /* 4b. A lock that ends shortly is survived: the retry waits, so a file the
        machine holds for a moment does not cost the operator the download. */
  writeFile(onnxFile, MIN_WEIGHT_BYTES + 1024);
  let paused = 0;
  const startedAt = Date.now();
  await loadWithCacheRepair({
    cacheDir,
    model,
    attempts: 3,
    pauseMs: 200,
    load: async () => {
      paused += 1;
      if (paused < 3) throw lockedFileError();
      return { loaded: true };
    },
  });
  assert.equal(paused, 3, `a locked file must be retried until it loads (attempts: ${paused})`);
  assert.ok(Date.now() - startedAt >= 300, 'the retries must pause between attempts, not run back to back');

  /* 4c. A lock that never ends leaves the cache cleared, so the next launch
        starts the download instead of meeting the same file again. */
  writeFile(onnxFile, MIN_WEIGHT_BYTES + 1024);
  await assert.rejects(
    () => loadWithCacheRepair({ cacheDir, model, attempts: 2, pauseMs: 50, load: async () => { throw lockedFileError(); } }),
    (err) => err.code === 'EPERM',
    'a lock that never ends must be reported',
  );
  assert.equal(fs.existsSync(modelDir), false, 'after every attempt failed, the broken model must be cleared for the next launch');

  /* 5. A model that is not all there is cleared before the attempt writes into
        it, so a half-finished download is never reused. */
  writeFile(onnxFile, 0);
  let sawCleanFolder = null;
  await loadWithCacheRepair({
    cacheDir,
    model,
    load: async () => {
      sawCleanFolder = fs.existsSync(modelDir);
      return { loaded: true };
    },
  });
  assert.equal(sawCleanFolder, false, 'a half-finished model must be cleared before the download starts');

  /* 6. Anything that is not a file lock is passed through untouched: a network
        failure must not be reported as a locked file, and must not wipe a
        download that is fine. */
  writeFile(onnxFile, MIN_WEIGHT_BYTES + 1024);
  const offline = Object.assign(new Error('fetch failed'), { code: 'ENOTFOUND' });
  await assert.rejects(
    () => loadWithCacheRepair({ cacheDir, model, load: async () => { throw offline; } }),
    (err) => err === offline,
    'a non-lock failure must be reported as it was',
  );
  assert.equal(fs.existsSync(onnxFile), true, 'a non-lock failure must leave the cache alone');

  /* 7. A path outside the model folder is never deleted, whoever passed it. */
  const stranger = path.join(cacheDir, 'keep-me.txt');
  fs.writeFileSync(stranger, 'important');
  await assert.rejects(() => loadWithCacheRepair({
    cacheDir,
    model,
    load: async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM', path: stranger }); },
  }));
  assert.equal(fs.existsSync(stranger), true, 'a lock error naming a file outside the cache entry must not delete it');

  /* 8. The message names the folder and says what to do. */
  assert.equal(isLockedFileError({ code: 'EPERM' }), true, 'EPERM is a locked file');
  assert.equal(isLockedFileError({ code: 'ENOTFOUND' }), false, 'ENOTFOUND is not a locked file');
  const described = describeModelLoadError(cacheDir, lockedFileError(), model);
  assert.ok(!/EPERM/.test(described), 'the operator must not be shown a syscall name: ' + described);
  assert.ok(described.includes(modelDir), 'the message must say where the file is: ' + described);
  assert.ok(/another copy of the app/i.test(described), 'the message must name the usual cause: ' + described);
  assert.ok(described.includes('download button'), 'the message must say how to recover: ' + described);
  assert.equal(
    describeModelLoadError(cacheDir, offline, model),
    'fetch failed',
    'a message that is already plain must be passed through',
  );

  /* 9. Clearing an entry works whether or not there is one. */
  assert.equal(discardModelCache(cacheDir, model), true, 'clearing a downloaded model must succeed');
  assert.equal(fs.existsSync(modelDir), false, 'clearing a model must remove its folder');
  assert.equal(discardModelCache(cacheDir, model), true, 'clearing a model that is not there must be a no-op');

  console.log('✓ An aborted or locked model download is cleared and retried, is not reported as downloaded,');
  console.log('  and its failure is explained in words an operator can act on.');
}

run().then(
  () => process.exit(0),
  (err) => {
    console.error('✗ Model cache verification failed:', err && err.message);
    process.exit(1);
  },
);
