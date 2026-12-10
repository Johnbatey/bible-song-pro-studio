/* =========================================================================
   verse-hybrid-service — BM25 plus sentence embeddings, one ranking
   -------------------------------------------------------------------------
   BM25 counts words. A preacher who says "the Lord is my shepherd, I shall not
   want" is matched well; one who says "God watches over me like a shepherd
   cares for his sheep" shares almost no stems with Psalm 23 and BM25 has
   nothing to count. The embedding half answers that: both sentences land near
   each other in vector space even with no word in common.

   How the two are combined, per candidate verse:

       hybrid = w_bm25 * bm25(normalised to the best hit for this query)
              + w_emb  * cosine(query, verse)

   The verse vectors are built once and kept in the app data folder, not built
   at every start: see vectorsFile below. Missing model or missing file means
   `ready === false`, and every caller then gets plain BM25 — the matcher the
   app shipped before this existed.

   Where it runs: the main process, asynchronously, the same way
   whisper-onnx-service runs its recogniser. It was in a worker thread first,
   and onnxruntime aborted the whole process from there ("Entering the V8 API
   without proper locking in place") part way through a build. One runtime, one
   threading model, and it is the one the app already ships.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createVerseIndexService } = require('./verse-index-service.cjs');

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const DIM = 384;
const BATCH = 16;
const DEFAULT_WEIGHTS = { bm25: 0.45, embedding: 0.55 };
/** Candidates the embedding half may reorder. Beyond this BM25 is already wrong. */
const CANDIDATES = 60;

function vectorsFile(userData, versionId) {
  return path.join(userData, 'verse-embeddings', `${versionId}-all-MiniLM-L6-v2-q8.f32`);
}

function metaFile(userData, versionId) {
  return path.join(userData, 'verse-embeddings', `${versionId}-all-MiniLM-L6-v2-q8.json`);
}

let transformers = null;
let extractor = null;
let extractorPromise = null;

/** The feature-extraction pipeline, loaded once per process. */
async function loadEmbedder(cacheDir) {
  if (extractor) return extractor;
  if (extractorPromise) return extractorPromise;
  extractorPromise = (async () => {
    if (!transformers) transformers = await import('@huggingface/transformers');
    transformers.env.cacheDir = cacheDir;
    transformers.env.allowLocalModels = true;
    extractor = await transformers.pipeline('feature-extraction', MODEL_ID, { dtype: 'q8' });
    return extractor;
  })();
  try {
    return await extractorPromise;
  } finally {
    if (extractor) extractorPromise = null;
  }
}

/** Mean-pooled, L2-normalised vectors for a batch of texts. */
async function embedBatch(cacheDir, texts) {
  const pipe = await loadEmbedder(cacheDir);
  const output = await pipe(texts, { pooling: 'mean', normalize: true });
  const out = new Float32Array(texts.length * DIM);
  out.set(output.data.subarray(0, texts.length * DIM));
  return out;
}

/** One verse's vector against the query vector. `b` is the whole matrix, so
    the length comes from the query: 384, not 12 million. */
function dot(query, matrix, offset = 0) {
  let sum = 0;
  for (let i = 0; i < query.length; i += 1) sum += query[i] * matrix[offset + i];
  return sum;
}

/**
 * The matcher. `ready` says the vectors are loaded; everything else falls back
 * to BM25 without an error.
 */
async function createHybridMatcher({ app, versionId = 'KJV', weights = DEFAULT_WEIGHTS } = {}) {
  const userData = app ? app.getPath('userData') : process.cwd();
  const cacheDir = path.join(userData, 'huggingface-cache');
  const index = createVerseIndexService();
  const docs = index.getIndex(versionId).docs;
  const queryCache = new Map();
  const vectorsPath = vectorsFile(userData, versionId);
  const metaPath = metaFile(userData, versionId);

  let vectors = null;
  let ready = false;
  let reason = '';
  let buildProgress = 0;
  let lastQueryMs = 0;

  function metaIsCurrent() {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      return meta.count === docs.length && meta.dim === DIM && meta.model === MODEL_ID;
    } catch {
      return false;
    }
  }

  function loadVectors() {
    if (vectors) return vectors;
    if (!fs.existsSync(vectorsPath) || !metaIsCurrent()) return null;
    const buf = fs.readFileSync(vectorsPath);
    if (buf.byteLength !== docs.length * DIM * 4) return null;
    vectors = new Float32Array(buf.buffer, buf.byteOffset, docs.length * DIM);
    return vectors;
  }

  /**
   * Builds the vector file once, or explains why it could not. Between batches
   * the event loop is handed back, so a build started in a service does not
   * stop the operator's screens or the microphone from being answered.
   */
  async function build() {
    fs.mkdirSync(path.dirname(vectorsPath), { recursive: true });
    const texts = docs.map((doc) => doc.text);
    const started = Date.now();
    try {
      const buffers = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        buffers.push(await embedBatch(cacheDir, texts.slice(i, i + BATCH)));
        buildProgress = Math.min(1, (i + BATCH) / texts.length);
        /* A turn of the event loop. Nothing is held open by this; it is the
           difference between a build and a freeze. */
        await new Promise((resolve) => setImmediate(resolve));
      }
      const all = Buffer.concat(buffers.map((b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength)));
      if (all.length !== docs.length * DIM * 4) {
        return { ok: false, error: `embedder produced ${all.length} bytes for ${docs.length} verses` };
      }
      const tmp = `${vectorsPath}.tmp`;
      fs.writeFileSync(tmp, all);
      fs.renameSync(tmp, vectorsPath);
      fs.writeFileSync(metaPath, JSON.stringify({
        model: MODEL_ID,
        dim: DIM,
        count: docs.length,
        versionId,
        builtAt: new Date().toISOString(),
        buildMs: Date.now() - started,
      }, null, 2) + '\n');
      vectors = null;
      loadVectors();
      ready = Boolean(vectors);
      reason = ready ? '' : 'the vector file could not be read back';
      return { ok: ready, count: docs.length, ms: Date.now() - started, bytes: all.length };
    } catch (err) {
      reason = `the embedder could not load (${err.message})`;
      ready = false;
      return { ok: false, error: reason };
    }
  }

  /** A query vector, from the cache or the embedder. */
  async function embed(text) {
    const key = String(text || '').trim();
    if (!key) return null;
    if (queryCache.has(key)) return queryCache.get(key);
    const started = Date.now();
    try {
      const flat = await embedBatch(cacheDir, [key]);
      lastQueryMs = Date.now() - started;
      const vector = new Float32Array(flat);
      if (queryCache.size > 64) queryCache.delete(queryCache.keys().next().value);
      queryCache.set(key, vector);
      return vector;
    } catch (err) {
      reason = `a query could not be embedded (${err.message})`;
      ready = false;
      return null;
    }
  }

  const docIndex = new Map();
  docs.forEach((doc, docId) => docIndex.set(`${doc.book}|${doc.chapter}|${doc.verse}`, docId));
  function docIdOf(hit) {
    const id = docIndex.get(`${hit.book}|${hit.chapter}|${hit.verse}`);
    return id === undefined ? -1 : id;
  }

  /**
   * The forty nearest verses to a query vector, over the whole translation.
   *
   * A dot product against a flat array — 31 000 x 384 — which is a few tens of
   * milliseconds and needs no index of its own. It is what lets the embedding
   * half find a verse BM25 never surfaced: reranking BM25's shortlist alone
   * would only ever re-order words that already matched. The live detector does
   * not call this; it reranks what BM25 admitted, under a time cap.
   */
  function nearest(queryVector, limit = CANDIDATES) {
    const matrix = loadVectors();
    if (!matrix) return [];
    const scores = new Float32Array(docs.length);
    for (let docId = 0; docId < docs.length; docId += 1) {
      scores[docId] = dot(queryVector, matrix, docId * DIM);
    }
    const ids = Array.from({ length: docs.length }, (_, i) => i);
    ids.sort((a, b) => scores[b] - scores[a]);
    return ids.slice(0, limit).map((docId) => {
      const doc = docs[docId];
      return {
        book: doc.book,
        chapter: doc.chapter,
        verse: doc.verse,
        text: doc.text,
        reference: `${doc.book} ${doc.chapter}:${doc.verse}`,
        version: versionId,
        rawScore: 0,
        score: 0,
        embeddingScore: Number(scores[docId].toFixed(4)),
      };
    });
  }

  /**
   * Reorders hits that BM25 already admitted, and changes nothing else.
   *
   * The live detector gates on the BM25 score (its `score` field) before it
   * decides a verse is worth showing. This leaves that number exactly where it
   * was and only puts the candidates in a better order, so the hybrid half can
   * promote a paraphrase but cannot add a verse the gate would have refused.
   */
  function rerank(hits, queryVector) {
    const matrix = queryVector && ready ? loadVectors() : null;
    if (!matrix) return hits;
    const best = hits.length ? Math.max(...hits.map((hit) => hit.rawScore || 0)) : 0;
    const scored = hits.map((hit) => {
      const docId = docIdOf(hit);
      const cosine = docId >= 0 ? dot(queryVector, matrix, docId * DIM) : 0;
      const bm25 = best > 0 ? (hit.rawScore || 0) / best : 0;
      return {
        ...hit,
        embeddingScore: Number(cosine.toFixed(4)),
        hybridScore: weights.bm25 * bm25 + weights.embedding * cosine,
      };
    });
    scored.sort((a, b) => b.hybridScore - a.hybridScore);
    return scored;
  }

  /**
   * BM25's shortlist joined to the embedding half's shortlist, ranked by the
   * weighted sum. A verse only needs one of the two to be considered.
   */
  function rank(text, queryVector, options = {}) {
    const limit = options.limit || 10;
    const bm25Hits = index.search(text, { versionId, limit: CANDIDATES });
    if (!queryVector || !ready) return bm25Hits.slice(0, limit);
    const byRef = new Map();
    bm25Hits.forEach((hit) => byRef.set(`${hit.book}|${hit.chapter}|${hit.verse}`, { ...hit }));
    nearest(queryVector, CANDIDATES).forEach((hit) => {
      const key = `${hit.book}|${hit.chapter}|${hit.verse}`;
      const existing = byRef.get(key);
      /* BM25's own numbers win where both found it, so its score survives. */
      byRef.set(key, existing ? { ...existing, embeddingScore: hit.embeddingScore } : hit);
    });
    return rerank([...byRef.values()], queryVector).slice(0, limit).map((hit) => ({
      ...hit,
      score: Math.max(0, Math.min(1, hit.hybridScore)),
    }));
  }

  const loaded = loadVectors();
  ready = Boolean(loaded);
  if (!ready) reason = 'no vector file yet';

  /* Loading MiniLM takes about a second the first time. Do it now so the first
     sentence of the service is not the one that pays for it. Nothing in the
     app waits for it, but dispose() does: leaving the runtime mid-load while
     the process ends is what aborted it natively. */
  const warmup = ready ? embed('warm the embedder').catch(() => {}) : Promise.resolve();

  return {
    versionId,
    get ready() { return ready; },
    get reason() { return reason; },
    get buildProgress() { return buildProgress; },
    get lastQueryMs() { return lastQueryMs; },
    vectorsPath,
    build,
    embed,
    rank,
    rerank,
    nearest,
    /** The callers that can wait use this: embed, then rank. */
    async search(text, options = {}) {
      const vector = await embed(text);
      return rank(text, vector, options);
    },
    async status() {
      return {
        ok: true,
        ready,
        reason,
        model: MODEL_ID,
        dim: DIM,
        vectors: Boolean(loadVectors() || fs.existsSync(vectorsPath)),
        vectorsPath,
        lastQueryMs,
        weights,
      };
    },
    /** Nothing is held open, but the warm embed may still be running: the
        pipeline's native threads must not outlive the process that owns them,
        or the runtime aborts on the way out. */
    async dispose() { await warmup.catch(() => {}); },
  };
}

module.exports = {
  createHybridMatcher,
  HYBRID_MODEL: MODEL_ID,
  HYBRID_DIM: DIM,
  HYBRID_WEIGHTS: DEFAULT_WEIGHTS,
  vectorsFile,
  metaFile,
};
