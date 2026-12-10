/* =========================================================================
   The on-device transcriber
   -------------------------------------------------------------------------
   Runs speech recognition locally through transformers.js, with no network
   involved once the model is on disk. Still called whisper-onnx for its engine
   key and its file name — both are written into settings and into
   transcription-service.cjs — but it is no longer only Whisper: Moonshine runs
   here too, and the model is the operator's choice.

   Moonshine is why this moved from @xenova/transformers 2.x to
   @huggingface/transformers 3.x. The Moonshine architecture landed in v3 and
   does not exist in v2 at all, so there was no adding it without the upgrade.

   The two families do not take the same call. Whisper accepts the long-form
   arguments — chunking, striding, per-chunk timestamps, a language and a task
   — because it was trained on 30-second windows and everything longer is
   stitched. Moonshine takes the audio and very little else: it handles
   variable-length input natively, and handing it Whisper's generation kwargs
   makes it throw. So the options are chosen per family, and there is a bare
   retry underneath in case a future model rejects something anyway.
   ========================================================================= */
const fs = require('fs');
const path = require('path');

/* The loaded module is cached per service, not per process: Node caches the
   import itself, so a second service gets the same object, while a caller that
   supplies its own importer never hands its stand-in to the next service. */
const defaultImportTransformers = () => import('@huggingface/transformers');

/**
 * What an operator can pick from.
 *
 * Moonshine Tiny leads and is the default. It was built for streaming speech
 * and answers fastest on short utterances, which is the shape of the audio this
 * app feeds it (see LOCAL_CHUNK_SECONDS in LiveScripturePanel) — Whisper's
 * 30-second window is the wrong instrument for a verse said in four.
 *
 * Whisper stays, because it is what earlier installs ran and some rooms will
 * have tuned around it. An operator who had picked it keeps it: the choice is
 * persisted in settings now (sttLocalModel) and only a fresh install lands on
 * the default.
 *
 * Every id here is a real Hugging Face repo carrying a full set of ONNX
 * weights, `_quantized` included, which is what `dtype: 'q8'` below resolves
 * to. None of them is a placeholder, and adding one that is would fail at the
 * first download rather than at review — see scripts/verify-local-models.cjs,
 * which checks each id against the Hub.
 *
 * No download sizes here on purpose. The real figures depend on which weight
 * files the runtime picks for the dtype it settles on, and a number printed in
 * the UI that disagrees with the progress bar is worse than no number.
 *
 * What is NOT here, and why: Moonshine Streaming Small and Medium.
 *
 * Those models are real (moonshine-ai/moonshine-streaming, MIT), but they are
 * not usable by this runtime. The streaming checkpoints are a five-graph
 * pipeline — frontend, encoder, adapter, cross_kv, decoder_kv — and
 * transformers.js has no `moonshine_streaming` implementation to load them:
 * there is no `onnx-community` export of them, and pointing this catalogue at
 * the safetensors repo downloads half a gigabyte to fail at the architecture
 * lookup. Listing them here would be the same empty promise the mlx engine was.
 * See docs/asr-engines.md for the probe and the decision.
 */
const MODELS = [
  {
    key: 'moonshine-base',
    id: 'onnx-community/moonshine-base-ONNX',
    label: 'Moonshine Base',
    approxSize: '145 MB',
    note: 'The recommended default. Built for live speech with superior accuracy on names and citations.',
    family: 'moonshine',
    dtype: 'q8',
    licence: 'MIT',
    languages: 'English',
  },
  {
    key: 'moonshine-tiny',
    id: 'onnx-community/moonshine-tiny-ONNX',
    label: 'Moonshine Tiny',
    approxSize: '75 MB',
    note: 'Built for live speech — ultra fast response time with a lightweight footprint.',
    family: 'moonshine',
    dtype: 'q8',
    licence: 'MIT',
    languages: 'English',
  },
  {
    key: 'whisper-tiny-en',
    id: 'Xenova/whisper-tiny.en',
    label: 'Whisper Tiny (English)',
    approxSize: '75 MB',
    note: 'English only. Well proven, but tuned for 30-second windows.',
    family: 'whisper',
    multilingual: false,
    dtype: 'q8',
    licence: 'MIT',
    languages: 'English',
  },
  {
    key: 'whisper-tiny-multi',
    id: 'Xenova/whisper-tiny',
    label: 'Whisper Tiny (multilingual)',
    approxSize: '75 MB',
    note: 'Understands French, Spanish and 90+ more. Slower than Moonshine.',
    family: 'whisper',
    multilingual: true,
    dtype: 'q8',
    licence: 'MIT',
    languages: 'multilingual',
  },
  {
    key: 'whisper-base-multi',
    id: 'Xenova/whisper-base',
    label: 'Whisper Base (multilingual)',
    approxSize: '145 MB',
    note: 'The most accurate multilingual model. Best for non-English sermons.',
    family: 'whisper',
    multilingual: true,
    dtype: 'q8',
    licence: 'MIT',
    languages: 'multilingual',
  },
];

/** Language codes a multilingual model can be locked to. */
const SUPPORTED_LANGUAGES = ['en', 'fr', 'es'];

/* By key, not by position. The list is ordered for the operator reading the
   dropdown, and a reorder must not quietly change which recogniser a fresh
   install runs. */
const DEFAULT_MODEL = MODELS.find((m) => m.key === 'moonshine-base') || MODELS[0];

/**
 * Whisper's long-form arguments, which Moonshine does not take.
 */
function generationOptions(model, payload = {}) {
  if (model.family !== 'whisper') return {};
  const options = {
    return_timestamps: 'chunk',
    chunk_length_s: payload.chunkLength || 30,
    stride_length_s: payload.strideLength || 4,
    initial_prompt: payload.initialPrompt || 'Bible scripture reading and preaching: Genesis, Exodus, Leviticus, Numbers, Deuteronomy, Joshua, Judges, Ruth, Samuel, Kings, Chronicles, Ezra, Nehemiah, Esther, Job, Psalms, Proverbs, Ecclesiastes, Song of Solomon, Isaiah, Jeremiah, Lamentations, Ezekiel, Daniel, Hosea, Joel, Amos, Obadiah, Jonah, Micah, Nahum, Habakkuk, Zephaniah, Haggai, Zechariah, Malachi, Matthew, Mark, Luke, John, Acts, Romans, Corinthians, Galatians, Ephesians, Philippians, Colossians, Thessalonians, Timothy, Titus, Philemon, Hebrews, James, Peter, Jude, Revelation, Chapter, Verse.',
  };
  /* Only a multilingual checkpoint has a language to be told and a task to
     choose between. See the note on whisper-tiny-en above. */
  if (model.multilingual) {
    /* 'auto' is the absence of a language, not a language: Whisper detects it
       from the audio when none is given. Passing the string through would send
       it looking for a language called "auto" and throw. */
    const requested = payload.language;
    if (requested && requested !== 'auto') options.language = requested;
    options.task = payload.task || 'transcribe';
  }
  return options;
}

/** By key or by full repo id, so a settings value from either era resolves. */
function findModel(value) {
  if (!value) return null;
  return MODELS.find((m) => m.key === value || m.id === value) || null;
}

/**
 * The cache repair below exists because of #38.
 *
 * A 145 MB download that is interrupted — the app closed mid-model, the machine
 * slept, antivirus quarantined a file, a cloud-synced folder held it — leaves a
 * truncated `.onnx` in the cache. transformers.js then treats that file as
 * present and dies opening it, which on Windows surfaces as `EPERM: operation
 * not permitted`, and every retry dies the same way. The only way out an
 * operator could find was uninstalling the app and installing it again.
 *
 * So a model is only "downloaded" when its weights are actually there, a model
 * that is not all there is cleared before the next attempt writes into it, and
 * a file the attempt could not write is cleared and the load tried once more.
 * The raw syscall name is translated into something a booth can act on.
 */

/** Where a model's own files live under the cache. */
function modelCacheDir(cacheDir, candidate) {
  return path.join(cacheDir, candidate.id);
}

/* A weight file smaller than this is a fragment, not a model: every checkpoint
   in the catalogue has at least one .onnx of tens of megabytes. It is the size
   of an interrupted write — the file Windows then refuses to open with EPERM. */
const MIN_WEIGHT_BYTES = 1024 * 1024;

/** Every `.onnx` file under a model's folder that is big enough to be weights. */
function weightFiles(dir, depth = 0) {
  if (depth > 3) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...weightFiles(full, depth + 1));
    } else if (entry.name.endsWith('.onnx')) {
      try {
        if (fs.statSync(full).size >= MIN_WEIGHT_BYTES) found.push(full);
      } catch (_) {}
    }
  }
  return found;
}

/**
 * Whether a model is on disk. Its weights, not its folder: an aborted download
 * leaves the folder behind with a zero-length or truncated file in it, and
 * asking only whether the folder exists told the operator it was downloaded,
 * pointed them at a model that cannot load, and never offered the download
 * again.
 */
function isModelCached(cacheDir, candidate) {
  return weightFiles(modelCacheDir(cacheDir, candidate)).length > 0;
}

/* Windows answers a write to a file another process has open with EPERM; a
   folder it cannot empty adds ENOTEMPTY. */
const LOCKED_FILE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EEXIST']);

function isLockedFileError(err) {
  return Boolean(err && LOCKED_FILE_CODES.has(err.code));
}

/** `realpath` that falls back to the resolved path when the file is gone. */
function realpathOf(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return target;
  }
}

/**
 * Removes the one file an attempt could not write, when it can be named and it
 * belongs to this model — a re-download then refetches that file rather than
 * the whole model. Returns false when nothing could be removed, so the caller
 * clears the entry instead.
 */
function discardBlockedFile(cacheDir, candidate, filePath) {
  if (!filePath) return false;
  const dir = path.resolve(modelCacheDir(cacheDir, candidate));
  const resolved = path.resolve(String(filePath));
  /* Only ever inside this model's own folder: err.path comes from a library,
     and a stray path must not delete anything else on the disk. Compared
     case-insensitively on Windows, where the drive and folder names are, and
     through the real path on both, because a profile reached through a symlink
     (/var for /private/var on macOS) spells the same folder two ways. */
  const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const realDir = realpathOf(dir);
  const realFile = realpathOf(resolved);
  const inside = samePath(realDir, realFile)
    ? false
    : (realFile + path.sep).startsWith(realDir + path.sep);
  if (!inside) return false;
  try {
    fs.rmSync(resolved, { force: true });
    return true;
  } catch (err) {
    console.warn('[whisper-onnx] Could not remove', resolved, '-', err.message);
    return false;
  }
}

/** Forgets a model's download, so the next attempt fetches it again. */
function discardModelCache(cacheDir, candidate) {
  const dir = modelCacheDir(cacheDir, candidate);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
    return true;
  } catch (err) {
    console.warn('[whisper-onnx] Could not clear', dir, '-', err.message);
    return false;
  }
}

/**
 * The operator's version of a load failure.
 *
 * "EPERM: operation not permitted, open '…decoder_model_merged_quantized.onnx'"
 * tells someone in a church booth nothing they can act on. What happened is
 * that the computer would not let the app write the model file, which in
 * practice means another copy of the app is still running, or antivirus or a
 * synced folder is holding it. Say that, say what was cleared, and say that the
 * download button is enough to retry.
 */
function describeModelLoadError(cacheDir, err, candidate) {
  const detail = (err && err.message) || String(err || 'The model could not be loaded.');
  if (!isLockedFileError(err)) return detail;
  const dir = modelCacheDir(cacheDir, candidate);
  const name = (err && err.path) ? path.basename(String(err.path)) : path.basename(dir);
  return `This computer would not let Bible Song Pro write ${name} in ${dir}. `
    + 'Another copy of the app still running, antivirus, or a cloud-synced folder holding that file is the usual cause. '
    + 'Whatever was left of the download has been cleared — close any other copy of the app and press the download button again.';
}

/**
 * One model load, repairing the cache and retrying once (#38).
 *
 * `load` is the pipeline call, so this stays testable without a model or a
 * network: scripts/verify-ai-model-cache.cjs drives it with a loader that fails
 * the way Windows did.
 */
async function loadWithCacheRepair({ cacheDir, model, load, attempts = 3, pauseMs = 250 }) {
  /* A model that is not all there is started over: writing into the folder of a
     half-finished download is how the same truncated file gets reused. */
  if (!isModelCached(cacheDir, model)) discardModelCache(cacheDir, model);
  let lastError = null;
  for (let attempt = 1; attempt <= Math.max(1, attempts); attempt += 1) {
    try {
      return await load();
    } catch (err) {
      if (!isLockedFileError(err)) throw err;
      lastError = err;
      /* The lock can be the very file this attempt left open, or antivirus
         reading it as it lands. On Windows the lock outlives the failure by a
         moment, so the next attempt is made after a pause, and the file named
         is cleared first (or the entry, when it cannot be named). */
      if (!discardBlockedFile(cacheDir, model, err.path)) discardModelCache(cacheDir, model);
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, pauseMs * attempt));
    }
  }
  /* Every attempt was refused. The cache is cleared rather than left with the
     file that failed: a next launch that reused it would meet the same lock and
     never download again, which is how #38 came to need a reinstall. */
  discardModelCache(cacheDir, model);
  throw lastError;
}

/* `loadPipeline` is a test seam: scripts/verify-ai-warmup.cjs drives the
   warm-up, dispose and retry rules with a loader of its own, so they are
   checked without a 145 MB model or a download. Production never passes it. */
function createOnnxWhisperService({
  app,
  loadPipeline,
  /* The device test supplies a stand-in; the app always takes the default. */
  importTransformers = defaultImportTransformers,
} = {}) {
  let transformers = null;
  const userData = app ? app.getPath('userData') : process.cwd();
  const cacheDir = path.join(userData, 'huggingface-cache');
  let pipe = null;
  let warmupState = 'idle';
  let activeWarmupPromise = null;
  let lastError = '';
  /** A note about a successful-but-adjusted run. Never an error. */
  let lastNotice = '';
  /* The execution provider the loaded session actually got, and why it is CPU
     when CUDA was asked for. Kept apart from lastNotice because a successful
     transcript clears that one, and the reason CUDA is off must survive it. */
  let activeDevice = 'cpu';
  let deviceNotice = '';
  let model = DEFAULT_MODEL;
  let downloadProgress = 0;

  /** A model is on disk when its weights are — that is what makes the
      difference between "will start instantly" and "needs the internet". */
  function isCached(candidate) {
    return isModelCached(cacheDir, candidate);
  }

  function status() {
    return {
      ok: true,
      name: 'whisper-onnx',
      modelId: model.id,
      modelKey: model.key,
      modelLabel: model.label,
      family: model.family,
      available: true,
      ready: warmupState === 'ready' && Boolean(pipe),
      warmupState,
      downloadProgress,
      cacheDir,
      lastError,
      lastNotice: lastNotice || deviceNotice,
      /* Which provider is really in use. CUDA is an opt-in request, so the
         Settings row must show what the session got, not what was asked for. */
      device: activeDevice,
      backends: ['onnxruntime-node'],
      /* Whether the running model can be told a language at all. The Language
         settings row reads this: offering French to an English-only recogniser
         would be the same empty promise the old mockup made. */
      multilingual: Boolean(model.multilingual),
      supportedLanguages: SUPPORTED_LANGUAGES,
      models: MODELS.map((m) => ({
        key: m.key,
        id: m.id,
        label: m.label,
        note: m.note,
        approxSize: m.approxSize,
        family: m.family,
        multilingual: Boolean(m.multilingual),
        licence: m.licence || '',
        languages: m.languages || '',
        downloaded: isCached(m),
      })),
    };
  }

  async function loadTransformers() {
    try {
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true });
      }
    } catch (e) {
      console.warn('Failed to create huggingface-cache directory:', e);
    }
    if (!transformers) transformers = await importTransformers();
    /* v3 reads the cache location off `env` rather than the TRANSFORMERS_CACHE
       environment variable v2 used, so setting it has to happen after import
       and before the first pipeline call. */
    transformers.env.cacheDir = cacheDir;
    transformers.env.allowLocalModels = true;
    return transformers;
  }

  /** Switches model without loading it. The next warmup or transcribe does that. */
  function setModel(value) {
    const next = findModel(value);
    if (!next) return { ok: false, error: `Unknown model: ${value}`, status: status() };
    if (next.key === model.key) return { ok: true, status: status() };
    model = next;
    /* The loaded pipeline belongs to the old model; keeping it would transcribe
       the next utterance with the recogniser the operator just switched away
       from. */
    pipe = null;
    warmupState = 'idle';
    activeWarmupPromise = null;
    downloadProgress = 0;
    lastError = '';
    lastNotice = '';
    return { ok: true, status: status() };
  }

  /** The one place a pipeline is built; tests replace it, production does not. */
  const loadPipe = loadPipeline || (async () => {
    const { pipeline } = await loadTransformers();
    return loadModel(pipeline);
  });

  /** CUDA is asked for only where this build has its provider: Linux x64. */
  function wantsCuda() {
    return process.env.BSP_WHISPER_DEVICE === 'cuda'
      && process.platform === 'linux'
      && process.arch === 'x64';
  }

  /** One attempt at loading the current model, with its progress in the status. */
  function loadModel(pipeline) {
    const options = {
      dtype: model.dtype,
      progress_callback: (progress) => {
        if (progress.status === 'progress') {
          warmupState = 'downloading';
          downloadProgress = Math.round(progress.progress || 0);
        } else if (progress.status === 'done') {
          downloadProgress = 100;
        }
      },
    };
    if (!wantsCuda()) return pipeline('automatic-speech-recognition', model.id, options);
    /* The execution provider is picked here and nowhere else: transformers.js
       derives it from `device`, and its default in Node is ['cpu'], so an
       installed CUDA provider would otherwise sit unused. */
    return pipeline('automatic-speech-recognition', model.id, { ...options, device: 'cuda' })
      .then((loaded) => {
        activeDevice = 'cuda';
        deviceNotice = '';
        return loaded;
      })
      .catch((cudaError) => {
        /* CUDA is a request, never a requirement: the CPU provider ships with
           onnxruntime-node and always loads. A CUDA session that fails must
           still leave the operator a recogniser rather than an error that
           reads as a dead microphone. The weights are already on disk. */
        activeDevice = 'cpu';
        deviceNotice = `CUDA was requested but did not load, so this session runs on CPU: ${cudaError.message}`;
        return pipeline('automatic-speech-recognition', model.id, options);
      });
  }

  /**
   * Loads the model, or answers at once when it is already loaded.
   *
   * The single-flight promise is what stops two callers starting two loads.
   * It has to be cleared from a continuation of the promise that was actually
   * cached, not from inside the work: a warm pipeline answers without ever
   * suspending, so the body finished (and cleared the slot) before the
   * assignment put the resolved promise back into it. That left a permanent
   * "already warm" answer in the cache — and after dispose(), which empties
   * the pipeline, every later warm-up reported success over a null pipeline
   * and every transcription failed with "pipe is not a function".
   */
  async function warmup(payload = {}) {
    // If a warmup is already in progress, reuse the existing single-flight promise to prevent concurrent stream collisions
    if (activeWarmupPromise) {
      return activeWarmupPromise;
    }

    const run = (async () => {
      try {
        const requested = payload.modelId || payload.modelKey;
        if (requested) {
          const result = setModel(requested);
          if (!result.ok) return result;
        }
        if (pipe) return { ok: true, warmedUp: true, modelId: model.id, status: status() };

        warmupState = 'loading';
        downloadProgress = 0;
        /* Each load starts from the CPU, so a session that fell back earlier
           does not leave a stale reason on the row. */
        activeDevice = 'cpu';
        deviceNotice = '';
        pipe = await loadWithCacheRepair({ cacheDir, model, load: loadPipe });
        warmupState = 'ready';
        downloadProgress = 100;
        lastError = '';
        return { ok: true, warmedUp: true, modelId: model.id, status: status() };
      } catch (err) {
        warmupState = 'error';
        lastError = describeModelLoadError(cacheDir, err, model);
        pipe = null;
        return { ok: false, error: lastError, status: status() };
      }
    })();

    activeWarmupPromise = run;
    /* Only while it is still the cached one: a dispose or a model switch may
       have started something newer, and that one owns the slot now. */
    run.finally(() => {
      if (activeWarmupPromise === run) activeWarmupPromise = null;
    }).catch(() => {});
    return run;
  }

  async function transcribe(payload = {}) {
    try {
      if (!pipe) {
        const warmResult = await warmup(payload);
        if (!warmResult.ok) return warmResult;
      }

      let audioInput;

      // Accept: filePath, audioData (Float32Array as plain array), base64 audio
      if (payload.filePath) {
        if (!fs.existsSync(payload.filePath)) {
          return { ok: false, error: 'Audio file not found: ' + payload.filePath };
        }
        audioInput = payload.filePath;
      } else if (payload.audioData) {
        const arr = payload.audioData;
        // Already a Float32Array when it comes straight off the capture worklet;
        // only copy when a plain array arrives (REST callers, older payloads).
        audioInput = arr instanceof Float32Array ? arr : Float32Array.from(arr);
      } else if (payload.base64) {
        const buffer = Buffer.from(payload.base64, 'base64');
        const int16 = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 2);
        const float32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768.0;
        audioInput = float32;
      } else if (payload.text) {
        // Passthrough mode for non-audio testing
        return {
          ok: true,
          provider: 'whisper-onnx',
          text: payload.text,
          confidence: 0.85,
          isPassthrough: true,
          status: status(),
        };
      } else {
        return { ok: false, error: 'No audio input provided. Send filePath, audioData, or base64.' };
      }

      /* The bare retry is the safety net: a model that rejects one of the
         options above must still produce a transcript rather than a failure
         the operator sees as the microphone having died. */
      let result;
      try {
        result = await pipe(audioInput, generationOptions(model, payload));
        lastNotice = '';
      } catch (optionError) {
        /* Recorded apart from lastError on purpose. This path produced a
           transcript, so the operator has nothing to fix and must not be shown
           a red line in Settings; it is a note for whoever adds the next
           model and finds it rejecting an argument. */
        lastNotice = `Retried without generation options: ${optionError.message}`;
        result = await pipe(audioInput);
      }

      const segments = (result.chunks || []).map((chunk) => ({
        start: chunk.timestamp?.[0] || 0,
        end: chunk.timestamp?.[1] || 0,
        text: chunk.text || '',
      }));

      return {
        ok: true,
        provider: 'whisper-onnx',
        modelId: model.id,
        text: result.text || '',
        segments,
        confidence: (result.text || '').trim() ? 0.88 : 0,
        duration: segments.length > 0 ? segments[segments.length - 1].end : 0,
        status: status(),
      };
    } catch (err) {
      return { ok: false, error: err.message, status: status() };
    }
  }

  async function dispose() {
    try {
      pipe = null;
      warmupState = 'idle';
      downloadProgress = 0;
      /* A warm-up in flight now belongs to a model that is no longer loaded.
         Leaving it cached would make the next warm-up answer "already warm"
         over an empty pipeline. */
      activeWarmupPromise = null;
      return { ok: true, status: status() };
    } catch (err) {
      return { ok: false, error: err.message, status: status() };
    }
  }

  return { status, warmup, transcribe, dispose, setModel, models: MODELS };
}

module.exports = {
  createOnnxWhisperService,
  MIN_WEIGHT_BYTES,
  LOCAL_MODELS: MODELS,
  SUPPORTED_LANGUAGES,
  generationOptions,
  modelCacheDir,
  isModelCached,
  discardModelCache,
  isLockedFileError,
  describeModelLoadError,
  loadWithCacheRepair,
};
