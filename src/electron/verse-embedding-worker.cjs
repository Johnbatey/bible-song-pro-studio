/* =========================================================================
   verse-embedding-worker — sentence embeddings for the verse matcher
   -------------------------------------------------------------------------
   Runs in a worker thread, not in the main process, because the thing it
   builds is 31 000 vectors long: an ONNX pass over every verse in a
   translation blocks whatever thread it runs on for minutes, and the main
   process is the one that feeds audio and answers the operator's screens.

   Two jobs:

     build   embed every verse once and hand back the buffers
     embed   turn one utterance into one vector, for a live query

   The model is all-MiniLM-L6-v2 at q8 (about 23 MB, 384 dimensions, English).
   English is deliberate: the corpus being embedded is the KJV, and the query
   is English preaching. A multilingual model would cost three times the file
   and the same vectors for the same English words.

   Licence: Apache-2.0 (sentence-transformers/all-MiniLM-L6-v2).
   ========================================================================= */
'use strict';

const { parentPort } = require('node:worker_threads');

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const DIM = 384;

let extractor = null;
let loading = null;

async function load(cacheDir) {
  if (extractor) return extractor;
  if (loading) return loading;
  loading = (async () => {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.cacheDir = cacheDir;
    env.allowLocalModels = true;
    extractor = await pipeline('feature-extraction', MODEL_ID, { dtype: 'q8' });
    return extractor;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

/** Mean-pooled, L2-normalised vectors for a batch of texts. */
async function embedBatch(cacheDir, texts) {
  const pipe = await load(cacheDir);
  const output = await pipe(texts, { pooling: 'mean', normalize: true });
  const flat = output.data;
  const rows = texts.length;
  const out = new Float32Array(rows * DIM);
  out.set(flat.subarray(0, rows * DIM));
  return out;
}

parentPort.on('message', async (message) => {
  try {
    if (message.type === 'build') {
      const { cacheDir, texts, batch } = message;
      const total = texts.length;
      const buffers = [];
      const started = Date.now();
      for (let i = 0; i < total; i += batch) {
        const slice = texts.slice(i, i + batch);
        buffers.push(await embedBatch(cacheDir, slice));
        parentPort.postMessage({ type: 'progress', done: Math.min(total, i + slice.length), total });
      }
      const all = Buffer.concat(buffers.map((b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength)));
      parentPort.postMessage({ type: 'built', dim: DIM, count: total, bytes: all, ms: Date.now() - started });
      return;
    }
    if (message.type === 'embed') {
      const vector = await embedBatch(message.cacheDir, [message.text]);
      parentPort.postMessage({ type: 'embedded', id: message.id, vector, ms: 0 });
      return;
    }
    parentPort.postMessage({ type: 'error', id: message.id, error: `unknown message ${message.type}` });
  } catch (err) {
    parentPort.postMessage({ type: 'error', id: message.id, error: err.message });
  }
});

module.exports = { MODEL_ID, DIM };
