/* =========================================================================
   NVIDIA Parakeet TDT 0.6B v3, on the machine
   -------------------------------------------------------------------------
   The on-device transcriber above runs through transformers.js, which means
   ONNX graphs laid out the way that runtime expects them. Parakeet is not one
   of those: it is a NeMo transducer published as three graphs (encoder,
   decoder, joiner) plus a token table, and the only maintained way to run it
   from Node is sherpa-onnx. So this is a second engine, not another entry in
   the catalogue above.

   What it buys: 0.6B parameters trained on 25 European languages, with
   punctuation, capitalisation and word timings, at int8. What it costs: about
   640 MB on disk, which is why it is a download of its own and never part of
   the installer. int8 is the quantisation sherpa-onnx publishes; the fp32
   export is several gigabytes for no measurable gain on a CPU.

   The model lives in userData/models, not in the Hugging Face cache: it is a
   tarball from the sherpa-onnx releases, not a Hub repo, so nothing would
   fetch it by id. `modelDir` is what the downloader writes into.

   Licence: CC-BY-4.0 (nvidia/parakeet-tdt-0.6b-v3). Attribution has to travel
   with the app; see the credits in Settings → About.
   ========================================================================= */
const fs = require('fs');
const path = require('path');

/** The folder the release tarball expands to, under userData/models. */
const MODEL_DIR_NAME = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8';

/** The sherpa-onnx model type. Stated once: the config and the log both use it. */
const MODEL_TYPE = 'nemo_transducer';

/** Every file the recogniser is opened with, with what it is. */
const FILES = {
  encoder: 'encoder.int8.onnx',
  decoder: 'decoder.int8.onnx',
  joiner: 'joiner.int8.onnx',
  tokens: 'tokens.txt',
};

/* The release asset this folder comes from. Both are recorded in the catalogue
   and shown in the size warning, so neither can drift away from the other. */
const DOWNLOAD = {
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2',
  archiveBytes: 487211443,
  installedBytes: 671000000,
  licence: 'CC-BY-4.0',
  attribution: 'NVIDIA Parakeet TDT 0.6B v3 (CC-BY-4.0), converted to ONNX by the sherpa-onnx project.',
};

/** Loads sherpa-onnx-node, or says why it cannot be loaded. */
function loadSherpa() {
  try {
    // eslint-disable-next-line global-require
    return { ok: true, sherpa: require('sherpa-onnx-node') };
  } catch (err) {
    return { ok: false, error: `sherpa-onnx-node is not installed: ${err.message}` };
  }
}

/**
 * The recogniser config. nemo_transducer is the model type; the three graphs
 * are named apart from the CTC families, which take one.
 */
function recognizerConfig(modelDir) {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: path.join(modelDir, FILES.encoder),
        decoder: path.join(modelDir, FILES.decoder),
        joiner: path.join(modelDir, FILES.joiner),
      },
      tokens: path.join(modelDir, FILES.tokens),
      modelType: MODEL_TYPE,
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
  };
}

/**
 * `loadRecognizer` is a test seam, as in whisper-onnx-service: a harness can
 * drive the missing-model and load-failure paths without a 640 MB download.
 */
function createParakeetService({ app, loadRecognizer } = {}) {
  const userData = app ? app.getPath('userData') : process.cwd();
  const modelDir = path.join(userData, 'models', MODEL_DIR_NAME);
  let recognizer = null;
  let warmupState = 'idle';
  let lastError = '';
  let loadMs = 0;

  /** A file that is there and has bytes in it. A truncated download is not
      installed, for the same reason as in the Hugging Face cache path. */
  function fileReady(name) {
    try {
      const full = path.join(modelDir, name);
      return fs.statSync(full).size > 0;
    } catch {
      return false;
    }
  }

  function isInstalled() {
    return Object.values(FILES).every(fileReady);
  }

  function status() {
    const installed = isInstalled();
    return {
      ok: true,
      name: 'parakeet',
      provider: 'parakeet',
      modelId: 'nvidia/parakeet-tdt-0.6b-v3',
      label: 'Parakeet TDT 0.6B v3',
      /* What sherpa-onnx was told to open, and the folder it was told to open
         it from. Settings prints both, so "Parakeet is chosen" and "Parakeet
         is the recogniser that answered" can be told apart by reading. */
      modelType: MODEL_TYPE,
      modelName: MODEL_DIR_NAME,
      /* Only a recogniser that is open in this process is loaded. */
      loadedFrom: recognizer ? modelDir : '',
      downloaded: installed,
      available: installed,
      ready: warmupState === 'ready' && Boolean(recognizer),
      warmupState: installed ? warmupState : 'unavailable',
      modelDir,
      loadMs,
      lastError: installed ? lastError : 'Model not downloaded',
      licence: DOWNLOAD.licence,
      attribution: DOWNLOAD.attribution,
      languages: 25,
      download: { ...DOWNLOAD },
      files: FILES,
    };
  }

  /** One load, or an answer at once when it is already open. */
  async function warmup() {
    if (recognizer) return { ok: true, warmedUp: true, loadMs, status: status() };
    if (!isInstalled()) {
      warmupState = 'unavailable';
      lastError = 'Model not downloaded';
      return { ok: false, error: `Parakeet is not downloaded — expected it in ${modelDir}`, status: status() };
    }
    const loaded = loadSherpa();
    if (!loaded.ok) {
      warmupState = 'error';
      lastError = loaded.error;
      return { ok: false, error: loaded.error, status: status() };
    }
    const build = loadRecognizer || ((sherpa, config) => new sherpa.OfflineRecognizer(config));
    const started = Date.now();
    try {
      warmupState = 'loading';
      recognizer = build(loaded.sherpa, recognizerConfig(modelDir));
      loadMs = Date.now() - started;
      warmupState = 'ready';
      lastError = '';
      /* One line that says which runtime opened which model, where from: the
         log is the second witness when a transcript looks too good to be the
         small transformer. */
      console.log(`[parakeet] loaded model_type ${MODEL_TYPE} from ${modelDir} in ${loadMs} ms (sherpa-onnx-node)`);
      return { ok: true, warmedUp: true, loadMs, status: status() };
    } catch (err) {
      recognizer = null;
      warmupState = 'error';
      lastError = err.message;
      console.warn(`[parakeet] model_type ${MODEL_TYPE} in ${modelDir} did not load: ${err.message}`);
      return { ok: false, error: err.message, status: status() };
    }
  }

  /**
   * Float32 from whichever shape the caller has. The live path always sends
   * 16 kHz mono — that is the capture rate — so 16 kHz is the default, but a
   * stated rate is honoured: the fixtures are 48 kHz, and treating them as
   * 16 kHz turns a verse into a syllable.
   */
  function readAudio(payload) {
    const stated = Number(payload.sampleRate) || 16000;
    if (payload.audioData) {
      const arr = payload.audioData;
      return { samples: arr instanceof Float32Array ? arr : Float32Array.from(arr), sampleRate: stated };
    }
    if (payload.base64) {
      const buffer = Buffer.from(payload.base64, 'base64');
      const int16 = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 2);
      const samples = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i += 1) samples[i] = int16[i] / 32768;
      return { samples, sampleRate: stated };
    }
    return null;
  }

  async function transcribe(payload = {}) {
    if (!recognizer) {
      const warm = await warmup();
      if (!warm.ok) return { ok: false, error: warm.error, status: status() };
    }
    let audio = readAudio(payload);
    if (!audio && payload.filePath) {
      if (!fs.existsSync(payload.filePath)) {
        return { ok: false, error: `Audio file not found: ${payload.filePath}`, status: status() };
      }
      const sherpaLoaded = loadSherpa();
      if (!sherpaLoaded.ok) return { ok: false, error: sherpaLoaded.error, status: status() };
      try {
        const wave = sherpaLoaded.sherpa.readWave(payload.filePath);
        audio = { samples: wave.samples, sampleRate: wave.sampleRate };
      } catch (err) {
        return { ok: false, error: `Could not read ${payload.filePath}: ${err.message}`, status: status() };
      }
    }
    if (!audio || audio.samples.length === 0) {
      return { ok: false, error: 'No audio input provided. Send audioData, base64 or filePath.', status: status() };
    }

    const started = Date.now();
    try {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples: audio.samples, sampleRate: audio.sampleRate });
      recognizer.decode(stream);
      const result = recognizer.getResult(stream);
      const text = String(result.text || '').trim();
      /* Mean token probability, which is the only confidence the recogniser
         offers. It is reported, not thresholded: a low one on a quiet mic is
         normal and must not hide the transcript. */
      const probs = Array.isArray(result.ys_log_probs) ? result.ys_log_probs : [];
      const confidence = probs.length
        ? Math.max(0, Math.min(0.99, probs.reduce((sum, v) => sum + Math.exp(v), 0) / probs.length))
        : (text ? 0.9 : 0);
      return {
        ok: true,
        provider: 'parakeet',
        modelId: 'nvidia/parakeet-tdt-0.6b-v3',
        /* Which graph answered this pass. A caller that meant Parakeet can
           refuse a transcript that did not come from it. */
        modelType: MODEL_TYPE,
        loadedFrom: modelDir,
        text,
        segments: [],
        tokens: Array.isArray(result.tokens) ? result.tokens : [],
        timestamps: Array.isArray(result.timestamps) ? result.timestamps : [],
        confidence,
        duration: audio.samples.length / audio.sampleRate,
        latencyMs: Date.now() - started,
        status: status(),
      };
    } catch (err) {
      return { ok: false, error: err.message, status: status() };
    }
  }

  function dispose() {
    recognizer = null;
    warmupState = isInstalled() ? 'idle' : 'unavailable';
    return { ok: true, status: status() };
  }

  return { status, warmup, transcribe, dispose, modelDir };
}

module.exports = {
  createParakeetService,
  MODEL_DIR_NAME,
  PARAKEET_MODEL_TYPE: MODEL_TYPE,
  PARAKEET_FILES: FILES,
  PARAKEET_DOWNLOAD: DOWNLOAD,
  recognizerConfig,
};
