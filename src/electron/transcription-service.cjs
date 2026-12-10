const os = require('os');
const { createOnnxWhisperService, LOCAL_MODELS } = require('./whisper-onnx-service.cjs');
const { createParakeetService, PARAKEET_DOWNLOAD } = require('./parakeet-service.cjs');

/**
 * Two on-device engines, one door.
 *
 * `onnx` is the transformers.js catalogue — Moonshine and Whisper, chosen by
 * sttLocalModel. `parakeet` is NVIDIA's NeMo transducer through sherpa-onnx,
 * which is a separate runtime and a separate 640 MB download.
 *
 * There used to be a third: `mlx`. It never transcribed anything — it echoed
 * the text it was given back as a transcript — and it has been removed rather
 * than left in the list looking like a choice. See docs/asr-engines.md.
 *
 * A parakeet that is not installed, or fails to load, falls back to the onnx
 * engine and says so: an operator in a service gets a transcript and one line
 * in Settings, not a dead microphone.
 */
function createTranscriptionService({ app }) {
  const onnx = createOnnxWhisperService({ app });
  const parakeet = createParakeetService({ app });
  let activeEngine = 'onnx';
  /* What the operator picked. It is kept apart from `activeEngine` because the
     two disagree exactly when a chosen engine cannot run: the choice is still
     the operator's, and Settings has to be able to say both things. */
  let chosenEngine = 'onnx';
  let lastFallback = null;

  function platform() {
    return { os: os.platform(), arch: os.arch(), isAppleSilicon: os.platform() === 'darwin' && os.arch() === 'arm64' };
  }

  /** What Settings offers, one list, whichever runtime runs it. */
  function catalogue() {
    const entries = LOCAL_MODELS.map((model) => ({
      key: model.key,
      engine: 'onnx',
      id: model.id,
      label: model.label,
      note: model.note,
      approxSize: model.approxSize,
      licence: model.licence || '',
      languages: model.multilingual ? 'multilingual' : 'English',
      downloaded: onnx.isCached ? onnx.isCached(model) : Boolean(onnx.status().models.find((m) => m.key === model.key)?.downloaded),
      sizeWarning: false,
    }));
    const parakeetStatus = parakeet.status();
    entries.push({
      key: 'parakeet-tdt-0.6b-v3',
      engine: 'parakeet',
      id: parakeetStatus.modelId,
      label: parakeetStatus.label,
      note: 'Most accurate on this machine\'s test set, and the fastest per second of audio. Punctuation, capitalisation and word timings. 25 European languages.',
      approxSize: '640 MB',
      licence: PARAKEET_DOWNLOAD.licence,
      languages: '25 European languages',
      downloaded: parakeetStatus.downloaded,
      sizeWarning: true,
      download: parakeetStatus.download,
      attribution: PARAKEET_DOWNLOAD.attribution,
    });
    return entries;
  }

  /** What is open in this process right now, named, not inferred. */
  function loadedEngine() {
    const parakeetStatus = parakeet.status();
    const onnxStatus = onnx.status();
    if (activeEngine === 'parakeet' && parakeetStatus.ready) {
      return {
        engine: 'parakeet',
        label: parakeetStatus.label,
        modelType: parakeetStatus.modelType,
        modelName: parakeetStatus.modelName,
        modelDir: parakeetStatus.loadedFrom || parakeetStatus.modelDir,
        ready: true,
      };
    }
    return {
      engine: 'onnx',
      label: onnxStatus.modelLabel,
      modelType: 'transformers',
      modelName: onnxStatus.modelKey,
      modelDir: onnxStatus.cacheDir || '',
      ready: Boolean(onnxStatus.ready),
    };
  }

  function status() {
    return {
      ok: true,
      activeEngine,
      chosenEngine,
      loaded: loadedEngine(),
      platform: platform(),
      engines: {
        onnx: onnx.status(),
        parakeet: parakeet.status(),
      },
      catalogue: catalogue(),
      parakeetDownload: require('./parakeet-download.cjs').progress(),
      lastFallback,
    };
  }

  function setActiveEngine(name) {
    if (name !== 'onnx' && name !== 'parakeet') {
      return { ok: false, error: `Unknown engine: ${name}. Use "onnx" or "parakeet".`, status: status() };
    }
    if (name === 'parakeet') {
      const state = parakeet.status();
      if (!state.downloaded) {
        /* The pick is kept, and so is the reason it cannot run: an operator
           who chose Parakeet and later deleted the folder is told in words,
           not left with a microphone that answers in a different voice. */
        chosenEngine = 'parakeet';
        lastFallback = {
          from: 'parakeet',
          reason: `the model folder is gone (${state.modelDir}). Download Parakeet again, or pick another on-device model.`,
        };
        console.warn(`[stt] Parakeet is chosen but cannot run: ${lastFallback.reason} — answering with ${onnx.status().modelLabel}`);
        return {
          ok: false,
          error: `Parakeet is not downloaded (${PARAKEET_DOWNLOAD.licence}, 640 MB). Download it in Settings → Live Scripture, or keep using ${onnx.status().modelLabel}.`,
          status: status(),
        };
      }
    }
    chosenEngine = name;
    activeEngine = name;
    if (name === 'parakeet') lastFallback = null;
    return { ok: true, activeEngine, chosenEngine, status: status() };
  }

  async function warmup(payload = {}) {
    const requested = payload.engine || activeEngine;
    if (requested === 'parakeet') {
      const result = await parakeet.warmup(payload);
      if (result.ok) return { ...result, activeEngine: 'parakeet' };
      const fallback = await onnx.warmup(payload);
      lastFallback = { from: 'parakeet', reason: result.error || 'Parakeet could not load' };
      return { ...fallback, activeEngine: 'onnx', fellBackFrom: 'parakeet', fallbackReason: lastFallback.reason };
    }
    const result = await onnx.warmup(payload);
    return { ...result, activeEngine: 'onnx' };
  }

  async function transcribe(payload = {}) {
    const requested = payload.engine || activeEngine;
    if (requested === 'parakeet') {
      const result = await parakeet.transcribe(payload);
      if (result.ok) return { ...result, activeEngine: 'parakeet' };
      /* The model is there but this pass failed, or it went away mid-service.
         The on-device catalogue still has a recogniser, so use it. */
      const fallback = await onnx.transcribe(payload);
      lastFallback = { from: 'parakeet', reason: result.error || 'Parakeet could not transcribe' };
      console.warn(`[stt] Parakeet failed this pass (${lastFallback.reason}) — ${onnx.status().modelLabel} answered`);
      return { ...fallback, activeEngine: 'onnx', fellBackFrom: 'parakeet', fallbackReason: lastFallback.reason };
    }
    const result = await onnx.transcribe(payload);
    return { ...result, activeEngine: 'onnx' };
  }

  async function dispose(payload = {}) {
    const requested = payload.engine || activeEngine;
    const result = requested === 'parakeet' ? parakeet.dispose() : await onnx.dispose();
    return { ...result, activeEngine };
  }

  /* Which transformer-based model runs. Only the onnx engine has this choice —
     Parakeet is one model — so this addresses it directly. */
  function setLocalModel(value) {
    return onnx.setModel(value);
  }

  /** Parakeet's 640 MB fetch, progress visible in status(). */
  async function downloadParakeet() {
    const { downloadParakeet: run } = require('./parakeet-download.cjs');
    const result = await run({ app, service: parakeet });
    return { ...result, status: status() };
  }

  /** Stop the fetch or the unpack that is running; see parakeet-download.cjs. */
  function cancelParakeetDownload() {
    const { cancel } = require('./parakeet-download.cjs');
    return { ...cancel(), status: status() };
  }

  return {
    status, setActiveEngine, warmup, transcribe, dispose, setLocalModel, downloadParakeet, cancelParakeetDownload,
  };
}

module.exports = { createTranscriptionService };
