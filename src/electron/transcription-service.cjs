const os = require('os');
const { createOnnxWhisperService } = require('./whisper-onnx-service.cjs');

/**
 * The transcription door, and the engine behind it.
 *
 * `onnx` is the transformers.js catalogue — Moonshine and Whisper, chosen by
 * sttLocalModel — and it is the only engine. There used to be a second: `mlx`.
 * It never transcribed anything: it echoed the text it was given back as a
 * transcript, with a fixed confidence, and it was offered in Settings next to
 * engines that work. It has been removed rather than left looking like a
 * choice. See docs/asr-engines.md.
 */
function createTranscriptionService({ app }) {
  const onnx = createOnnxWhisperService({ app });
  const activeEngine = 'onnx';

  function platform() {
    return { os: os.platform(), arch: os.arch(), isAppleSilicon: os.platform() === 'darwin' && os.arch() === 'arm64' };
  }

  function status() {
    return {
      ok: true,
      activeEngine,
      platform: platform(),
      engines: { onnx: onnx.status() },
    };
  }

  function setActiveEngine(name) {
    /* 'local' is what the dock's cloud/local pair sends, and it means the
       transformer catalogue. */
    const wanted = name === 'local' ? 'onnx' : name;
    if (wanted !== 'onnx') {
      return { ok: false, error: `Unknown engine: ${name}. The on-device engine is "onnx".`, status: status() };
    }
    return { ok: true, activeEngine, status: status() };
  }

  async function warmup(payload = {}) {
    const result = await onnx.warmup(payload);
    return { ...result, activeEngine };
  }

  async function transcribe(payload = {}) {
    const result = await onnx.transcribe(payload);
    return { ...result, activeEngine };
  }

  async function dispose() {
    const result = await onnx.dispose();
    return { ...result, activeEngine };
  }

  /* Which transformer model runs. */
  function setLocalModel(value) {
    return onnx.setModel(value);
  }

  return { status, setActiveEngine, warmup, transcribe, dispose, setLocalModel };
}

module.exports = { createTranscriptionService };
