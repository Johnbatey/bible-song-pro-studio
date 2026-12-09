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

   A candidate set still comes from BM25 (the top 60), so the embedding half
   can reorder what BM25 found but cannot drag in a verse nothing pointed at.
   That keeps a wrong verse off the wall — the failure the church cares about
   more than a missed one.

   The verse vectors are built once and kept in the app data folder, not built
   at every start: see VECTORS_FILE below. Missing model or missing file means
   `ready === false`, and every caller then gets plain BM25 — the matcher the
   app shipped before this existed.

   Live cost: one query embedding per utterance, computed in a worker thread
   (src/electron/verse-embedding-worker.cjs) so the main process keeps
   answering the microphone. Measured per-query cost is in docs/asr-engines.md.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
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

/**
 * One worker per matcher, created on demand. A build takes minutes; a query
 * takes milliseconds. Both run off the main thread.
 */
function createWorkerRunner() {
  let worker = null;
  let nextId = 1;
  let waiting = 0;
  const pending = new Map();
  let onProgress = () => {};

  /* An idle worker must not hold the app open, but a worker a promise is
     waiting on must: unref'ing it while a build is in flight made the event
     loop empty, and Node exited 0 with the build half done. */
  function hold() {
    waiting += 1;
    if (worker) worker.ref();
  }
  function release() {
    waiting = Math.max(0, waiting - 1);
    if (worker && waiting === 0) worker.unref();
  }

  function ensure() {
    if (worker) return worker;
    worker = new Worker(path.join(__dirname, 'verse-embedding-worker.cjs'));
    worker.on('message', (message) => {
      if (message.type === 'progress') {
        onProgress(message);
        return;
      }
      const request = pending.get(message.id);
      if (message.type === 'built') {
        const [resolve, reject] = pending.get('build') || [];
        pending.delete('build');
        if (resolve) resolve(message);
        else if (reject) reject(new Error('build result with no waiter'));
        return;
      }
      if (!request) return;
      pending.delete(message.id);
      if (message.type === 'error') request.reject(new Error(message.error));
      else request.resolve(message);
    });
    worker.on('error', (err) => {
      for (const request of pending.values()) request.reject(err);
      pending.clear();
      worker = null;
    });
    worker.on('exit', () => {
      worker = null;
    });
    if (waiting === 0) worker.unref();
    return worker;
  }

  return {
    set onProgress(next) { onProgress = next; },
    build({ cacheDir, texts }) {
      const target = ensure();
      hold();
      return new Promise((resolve, reject) => {
        pending.set('build', [resolve, reject]);
        target.postMessage({ type: 'build', id: 0, cacheDir, texts, batch: BATCH });
      }).finally(release);
    },
    embed({ cacheDir, text }) {
      const target = ensure();
      const id = nextId;
      nextId += 1;
      hold();
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        target.postMessage({ type: 'embed', id, cacheDir, text });
      }).finally(release);
    },
    stop() {
      if (worker) worker.terminate().catch(() => {});
      worker = null;
      pending.clear();
    },
  };
}

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < b.length; i += 1) sum += a[i] * b[i];
  return sum;
}

/**
 * The matcher. `ready` says the vectors are loaded and the worker answered at
 * least once; everything else falls back to BM25 without an error.
 */
async function createHybridMatcher({ app, versionId = 'KJV', weights = DEFAULT_WEIGHTS } = {}) {
  const userData = app ? app.getPath('userData') : process.cwd();
  const cacheDir = path.join(userData, 'huggingface-cache');
  const index = createVerseIndexService();
  const docs = index.getIndex(versionId).docs;
  const runner = createWorkerRunner();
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

  /** Builds the vector file once, or explains why it could not. */
  async function build() {
    fs.mkdirSync(path.dirname(vectorsPath), { recursive: true });
    const texts = docs.map((doc) => doc.text);
    try {
      const result = await runner.build({ cacheDir, texts });
      if (!result.bytes || result.count !== docs.length) {
        return { ok: false, error: `embedder returned ${result.count} vectors for ${docs.length} verses` };
      }
      const tmp = `${vectorsPath}.tmp`;
      fs.writeFileSync(tmp, result.bytes);
      fs.renameSync(tmp, vectorsPath);
      fs.writeFileSync(metaPath, JSON.stringify({
        model: MODEL_ID,
        dim: DIM,
        count: docs.length,
        versionId,
        builtAt: new Date().toISOString(),
        buildMs: result.ms,
      }, null, 2) + '\n');
      buildProgress = 1;
      vectors = null;
      loadVectors();
      ready = Boolean(vectors);
      reason = ready ? '' : 'the vector file could not be read back';
      return { ok: ready, count: docs.length, ms: result.ms, bytes: result.bytes.length };
    } catch (err) {
      reason = `the embedder could not load (${err.message})`;
      return { ok: false, error: reason };
    }
  }

  /** A query vector, from the cache or the worker. */
  async function embed(text) {
    const key = String(text || '').trim();
    if (!key) return null;
    if (queryCache.has(key)) return queryCache.get(key);
    const started = Date.now();
    try {
      const result = await runner.embed({ cacheDir, text: key });
      lastQueryMs = Date.now() - started;
      const vector = result.vector instanceof Float32Array ? result.vector : Float32Array.from(result.vector);
      if (queryCache.size > 64) queryCache.delete(queryCache.keys().next().value);
      queryCache.set(key, vector);
      ready = ready || Boolean(loadVectors());
      return vector;
    } catch (err) {
      reason = `a query could not be embedded (${err.message})`;
      ready = false;
      return null;
    }
  }

  /**
   * The forty nearest verses to a query vector, over the whole translation.
   *
   * This is a plain dot product against a flat array — 31 000 x 384 — which is
   * a few milliseconds and needs no index of its own. It is what lets the
   * embedding half find a verse BM25 never surfaced: reranking BM25's shortlist
   * alone would only ever re-order words that already matched.
   */
  function nearest(queryVector, limit = CANDIDATES) {
    const matrix = loadVectors();
    if (!matrix) return [];
    const scores = new Float32Array(docs.length);
    for (let docId = 0; docId < docs.length; docId += 1) {
      let sum = 0;
      const base = docId * DIM;
      for (let i = 0; i < DIM; i += 1) sum += queryVector[i] * matrix[base + i];
      scores[docId] = sum;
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
   * BM25's shortlist joined to the embedding half's shortlist, ranked by the
   * weighted sum. A verse only needs one of the two to be considered.
   */
  function rank(text, queryVector, options = {}) {
    const limit = options.limit || 10;
    const bm25Hits = index.search(text, { versionId, limit: CANDIDATES });
    if (!queryVector || !ready) return bm25Hits.slice(0, limit);
    const byRef = new Map();
    const add = (hit) => { byRef.set(`${hit.book}|${hit.chapter}|${hit.verse}`, { ...byRef.get(`${hit.book}|${hit.chapter}|${hit.verse}`), ...hit }); };
    bm25Hits.forEach(add);
    nearest(queryVector, CANDIDATES).forEach((hit) => {
      const key = `${hit.book}|${hit.chapter}|${hit.verse}`;
      const existing = byRef.get(key);
      /* BM25's own numbers win where both found it, so its score survives. */
      byRef.set(key, existing ? { ...existing, embeddingScore: hit.embeddingScore } : hit);
    });
    const merged = [...byRef.values()];
    return rerank(merged, queryVector).slice(0, limit).map((hit) => ({
      ...hit,
      score: Math.max(0, Math.min(1, hit.hybridScore)),
    }));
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
      const cosine = docId >= 0 ? dot(queryVector, matrix.subarray(docId * DIM, docId * DIM + DIM)) : 0;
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

  const docIndex = new Map();
  docs.forEach((doc, docId) => docIndex.set(`${doc.book}|${doc.chapter}|${doc.verse}`, docId));
  function docIdOf(hit) {
    const id = docIndex.get(`${hit.book}|${hit.chapter}|${hit.verse}`);
    return id === undefined ? -1 : id;
  }

  const loaded = loadVectors();
  ready = Boolean(loaded);
  if (!ready) reason = 'no vector file yet';

  /* Loading MiniLM takes about a second the first time. Do it now, on the
     worker thread, so the first sentence of the service is not the one that
     pays for it. Nothing waits on this. */
  if (ready) {
    embed('warm the embedder').catch(() => {});
  }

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
    dispose() { runner.stop(); },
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
