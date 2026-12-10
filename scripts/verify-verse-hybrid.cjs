#!/usr/bin/env node
/* =========================================================================
   verify-verse-hybrid — the embedding half exists, reorders, and admits nothing
   -------------------------------------------------------------------------
   Three things this has to prove, because they are the three ways the hybrid
   matcher could go wrong:

     1. It finds a verse whose words BM25 does not match at all. Here the
        vectors are synthetic — one unit vector planted on one verse — so the
        check needs no model, no network and no five-minute build. What it
        proves is the wiring: the query vector reaches the verse, the verse
        reaches the answer.

     2. Reordering does not change what the live detector is allowed to show.
        `detect` gates on the BM25 score, so `rerank` has to leave that score
        alone and only change the order. A promoted verse with a refused score
        would be a wrong verse on the wall.

     3. With no vector file, the matcher says so and hands back plain BM25 —
        the matcher the app shipped before any of this.

   On the code before this change the module does not exist, so this fails:
   that is the point of it being here.

   Run: node scripts/verify-verse-hybrid.cjs
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const failures = [];
function check(name, run) {
  try {
    run();
    console.log(`  ok   ${name}`);
  } catch (err) {
    console.log(`  FAIL ${name} — ${err.message}`);
    failures.push(name);
  }
}

async function checkAsync(name, run) {
  try {
    await run();
    console.log(`  ok   ${name}`);
  } catch (err) {
    console.log(`  FAIL ${name} — ${err.message}`);
    failures.push(name);
  }
}

const DIM = 384;

/** A userData folder with a planted vector file and a current meta beside it. */
function plantVectors(userData, versionId, docCount, hotVerse) {
  fs.mkdirSync(path.join(userData, 'verse-embeddings'), { recursive: true });
  const matrix = new Float32Array(docCount * DIM);
  matrix[hotVerse * DIM] = 1;
  fs.writeFileSync(path.join(userData, 'verse-embeddings', `${versionId}-all-MiniLM-L6-v2-q8.f32`), Buffer.from(matrix.buffer));
  fs.writeFileSync(path.join(userData, 'verse-embeddings', `${versionId}-all-MiniLM-L6-v2-q8.json`), JSON.stringify({
    model: 'Xenova/all-MiniLM-L6-v2', dim: DIM, count: docCount, versionId,
  }));
}

async function main() {
  let hybrid;
  check('the hybrid matcher is part of the app', () => {
    hybrid = require(path.join(ROOT, 'src/electron/verse-hybrid-service.cjs'));
    assert.equal(typeof hybrid.createHybridMatcher, 'function');
  });
  if (!hybrid) {
    console.log('\nverify-verse-hybrid: the module is missing');
    process.exit(1);
  }

  const { createVerseIndexService } = require(path.join(ROOT, 'src/electron/verse-index-service.cjs'));
  const index = createVerseIndexService();
  const docs = index.getIndex('KJV').docs;
  const hotVerse = docs.findIndex((doc) => doc.book === 'Psalms' && doc.chapter === 23 && doc.verse === 1);
  assert.ok(hotVerse >= 0, 'Psalm 23:1 is not in the index');

  /* 1 — a verse BM25 cannot see is found by the embedding half. “the pastor
     tends his flock” shares no stem with “The LORD is my shepherd”. */
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-hybrid-'));
  plantVectors(userData, 'KJV', docs.length, hotVerse);
  const matcher = await hybrid.createHybridMatcher({ app: { getPath: () => userData } });
  const query = 'the pastor tends his flock';
  const queryVector = new Float32Array(DIM);
  queryVector[0] = 1;

  await checkAsync('the planted verse is the nearest verse', async () => {
    const nearest = matcher.nearest(queryVector, 5);
    assert.equal(nearest[0]?.reference, 'Psalms 23:1');
  });

  await checkAsync('the hybrid ranking puts it first even though BM25 does not', async () => {
    const bm25 = index.search(query, { versionId: 'KJV', limit: 5 });
    assert.ok(bm25.length === 0 || bm25[0].reference !== 'Psalms 23:1', 'the query is not meant to match by words');
    const ranked = matcher.rank(query, queryVector, { limit: 5 });
    assert.equal(ranked[0]?.reference, 'Psalms 23:1', `got ${ranked[0]?.reference}`);
  });

  /* 2 — admission is decided by BM25, so its score is untouched by reordering. */
  await checkAsync('reordering leaves the BM25 score that decides admission alone', async () => {
    const hits = index.search('the Lord is my shepherd I shall not want', { versionId: 'KJV', limit: 10 });
    const before = hits.map((hit) => `${hit.reference}:${hit.score.toFixed(6)}`);
    const after = matcher.rerank(hits, queryVector).map((hit) => `${hit.reference}:${hit.score.toFixed(6)}`).sort();
    assert.deepEqual(after, before.slice().sort(), 'a score changed during rerank');
    assert.ok(matcher.rerank(hits, queryVector)[0].hybridScore !== undefined, 'no hybrid score was produced');
  });

  /* 3 — no vectors means BM25, word for word. */
  await checkAsync('with no vector file the matcher is plain BM25', async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-hybrid-bare-'));
    const plain = await hybrid.createHybridMatcher({ app: { getPath: () => bare } });
    assert.equal(plain.ready, false);
    const text = 'the Lord is my shepherd I shall not want';
    const expected = index.search(text, { versionId: 'KJV', limit: 5 }).map((hit) => hit.reference);
    const got = plain.rank(text, queryVector, { limit: 5 }).map((hit) => hit.reference);
    assert.deepEqual(got, expected);
  });

  /* The live path's contract: `detect` only reranks when it is handed both a
     vector and the reranker, and the detections do not multiply. */
  await checkAsync('detection accepts the reranker without changing its answers', async () => {
    const { createVerseDetectionService } = require(path.join(ROOT, 'src/electron/verse-detection-service.cjs'));
    const detection = createVerseDetectionService();
    const options = { modes: ['semantic'], versionId: 'KJV' };
    const plain = detection.detect('the pastor tends his flock with care', options);
    const reranked = detection.detect('the pastor tends his flock with care', {
      ...options, queryVector, rerank: matcher.rerank,
    });
    assert.equal(reranked.ok, true);
    assert.ok(reranked.detections.length <= 4, 'semantic mode grew past its own limit');
    assert.ok(reranked.detections.every((hit) => hit.confidence > 0), 'a detection lost its confidence');
    assert.ok(Array.isArray(plain.detections), 'the plain path broke');
  });

  /* The live path's cost, measured when this machine has the real model and
     the real vector file. Skipped rather than failed on a machine that has
     neither: what it proves is a budget, and there is nothing to time. */
  const realUserData = path.join(os.homedir(), 'Library/Application Support/bible-song-pro-studio');
  const realVectors = path.join(realUserData, 'verse-embeddings', 'KJV-all-MiniLM-L6-v2-q8.f32');
  if (fs.existsSync(realVectors)) {
    const real = await hybrid.createHybridMatcher({ app: { getPath: () => realUserData } });
    await checkAsync('a live query costs tens of milliseconds, not hundreds', async () => {
      /* A text no earlier call has embedded: the matcher caches a vector by
         utterance, and a cache hit would time nothing but a Map lookup. */
      const text = `consider the lilies of the field how they grow ${Date.now()}`;
      /* The first embed after start also loads the model (about a second).
         That is a one-off, warmed at startup in the app; this measures the
         steady state the live path actually sits in. */
      await real.embed('warm the embedder for the timing run');
      const hits = index.search(text, { versionId: 'KJV', limit: 60 });
      /* One timed call measures this machine's scheduler as much as the
         matcher: on a loaded machine a single sample can be many times the
         steady state, and that is not the cost the live path sits in. Take
         the best of five, each on a sentence the cache has not seen (the
         matcher caches a vector by utterance). The budget is not moved. */
      const embeds = [];
      const reranks = [];
      let vector = null;
      for (let sample = 0; sample < 5; sample += 1) {
        const started = process.hrtime.bigint();
        vector = await real.embed(`${text} ${sample}`);
        embeds.push(Number(process.hrtime.bigint() - started) / 1e6);
        const t2 = process.hrtime.bigint();
        real.rerank(hits, vector);
        reranks.push(Number(process.hrtime.bigint() - t2) / 1e6);
      }
      const embedMs = Math.min(...embeds);
      const rerankMs = Math.min(...reranks);
      console.log(`       embedding ${embedMs.toFixed(1)} ms, reranking 60 candidates ${rerankMs.toFixed(2)} ms (best of 5; embeds ${embeds.map((m) => m.toFixed(1)).join('/')} ms)`);
      assert.ok(embedMs < 150,
        `a query took ${embedMs.toFixed(0)} ms to embed (best of 5; samples ${embeds.map((m) => m.toFixed(0)).join('/')} ms)`);
      assert.ok(rerankMs < 5,
        `reranking took ${rerankMs.toFixed(1)} ms (best of 5; samples ${reranks.map((m) => m.toFixed(1)).join('/')} ms)`);
    });
    await real.dispose();
  } else {
    console.log('  --   live query cost: skipped (no vector file on this machine; run npm run bench:asr:hybrid)');
  }

  /* Wait for what the matchers started. The warm embed runs the native runtime
     on its own threads, and a process that ends while they are still working
     aborts inside the native code — "mutex lock failed" — which is what the
     chain saw. Nothing is retried: the check simply leaves no work running. */
  await matcher.dispose();
  console.log('');
  if (failures.length) {
    console.log(`verify-verse-hybrid: ${failures.length} failed`);
    process.exitCode = 1;
    return;
  }
  /* exitCode, not exit(): the same leave-no-work-running rule. */
  console.log('verify-verse-hybrid: all checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
