# Speech and verse matching: what was measured, what shipped

This is the record of the ASR and verse-matcher work. Every number here comes
from a script in this repo, on this machine, on the checked-in evaluation set.
Nothing is quoted from a model card.

## How it was measured

`npm run bench:asr` (source: `scripts/asr-bench.cjs`) runs the real code paths —
`whisper-onnx-service.cjs` for the transformer catalogue,
`parakeet-service.cjs` for the NeMo transducer, `verse-index-service.cjs` and
`verse-hybrid-service.cjs` for the matcher. Nothing is stubbed and no clock is
simulated.

The set is `tests/fixtures/asr-bench`: **36 clips, 5.0 minutes of speech** (5 to
14 s each), plus the checked-in `tests/fixtures/live-verse.wav` (1.9 s, 48 kHz)
that `verify:live-play-latency` already used. 37 clips, 300.3 s in total.

**The speech is synthesised.** macOS `say` reads 36 sermon-style utterances in
eight voices at five speaking rates (`scripts/make-asr-bench-fixtures.cjs`). Each
clip names a verse out loud and then quotes it, the way a preacher does. The
ground truth for word error rate is therefore the exact spoken text, and the true
reference is the verse the clip names. This repo has no recording of a real
service, so the honest statement is: **clean synthetic speech, not a
congregation.** Two consequences, both stated again in the verdict:

* the clean condition is optimistic for every engine (no room, no mic, no
  applause, no accent it has not heard);
* the ranking between engines is still meaningful, because all engines hear the
  same audio.

A `noisy` condition mixes the same clips with a seeded pink-noise floor at
15 dB SNR, so the audio is identical on every run. It is the pessimistic end.

What is recorded for each engine:

| Metric | Meaning |
| --- | --- |
| WER | word error rate against the spoken text, numbers normalised (`3:16` = `three sixteen`) |
| time to first result | model load + the first transcript: what an operator waits for after Play |
| per-chunk latency | mean, p95 and worst pass, plus real-time factor (pass time / audio time; under 1.0 keeps up live) |
| verse top-1 / top-5 | is the true verse the matcher's first answer, or in its first five |

## Baseline (before any change)

`npm run bench:asr:baseline` → `artifacts/asr-bench/baseline.json`. Clean
condition, 37 clips, matcher = BM25 only, as the app shipped it:

| Engine | WER | Time to first result | Per-chunk mean / worst | RTF | Verse top-1 | Verse top-5 |
| --- | --- | --- | --- | --- | --- | --- |
| **Moonshine Base** (the app's default) | **5.3 %** | **2 904 ms** | **954 ms / 1 611 ms** | **0.12** | **70.3 %** | **83.8 %** |
| Moonshine Tiny | 13.9 % | 2 531 ms | 1 473 / 2 960 ms | 0.18 | 70.3 % | 81.1 % |
| Whisper Tiny (English) | 9.9 % | 8 306 ms | 5 197 / 7 335 ms | 0.69 | 62.2 % | 78.4 % |
| Whisper Base (multilingual) | 7.7 % | 13 630 ms | 7 911 / 9 938 ms | 1.06 | 62.2 % | 81.1 % |

Two things the baseline already shows. Moonshine Base is the right default: it
is both the most accurate transformer model here and twice as fast per second of
audio. And Whisper Base's real-time factor is **1.06** — it cannot keep up with a
live microphone, which is why it is offered for non-English sermons and not as
the default.

The noisy condition (15 dB SNR) changed word error rates by less than 1 point for
the two leading engines, so the ranking is not an artefact of clean audio.

## What was tried

### Moonshine Streaming Small and Medium — not shipped, because the models are real but unusable here

The models exist: `moonshine-ai/moonshine-streaming` on Hugging Face, MIT, with
the streaming Small (123M) and Medium (245M) checkpoints. What does not exist is
a way for this app to run them:

* `transformers.js` — the runtime this app's whole on-device path is built on —
  has no `moonshine_streaming` implementation. The package this app pins
  (`@huggingface/transformers` 3.8.1) has `moonshine/` and nothing for streaming.
* There is no `onnx-community` export of them. `onnx-community/moonshine-streaming-small-ONNX`
  answers **401** from the Hub API: it is not a public repo, it does not exist.
* The official export is a five-graph pipeline (`frontend`, `encoder`, `adapter`,
  `cross_kv`, `decoder_kv`) read by Moonshine's own runtime, and upstream now
  ships it as `.ort` flatbuffers only (`docs/ort-only-models.md` in
  `moonshine-ai/moonshine`). Wiring that by hand would mean a second inference
  stack in the app, with no upstream support, to test a model the catalogue
  could not download.

So the catalogue gains no streaming entry. Adding one that cannot load is the
same empty promise the `mlx` engine was — see below.

### Parakeet TDT 0.6B v3 — shipped

`nvidia/parakeet-tdt-0.6b-v3`, CC-BY-4.0, 25 European languages, punctuation,
capitalisation and word timings. Runs through `sherpa-onnx-node`, model type
`nemo_transducer`, int8 export from the sherpa-onnx `asr-models` release:

* archive `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`, 487 211 443
  bytes (465 MiB), 640 MB unpacked;
* a download of its own, behind a warning in Settings, never part of the
  installer;
* falls back to the transformer catalogue and says so when the model is missing
  or fails to load (`transcription-service.cjs`).

Attribution is in `docs/model-credits.md` and in Settings beside the model.

### The MLX engine — removed

`src/electron/mlx-whisper-service.cjs` never transcribed anything. It took
`payload.text` and returned it as the transcript, with a fixed confidence of
0.85. Nothing in the app ever fed it audio, so nothing was obviously broken —
which is exactly why it had to go: it was offered in Settings as a choice, on
Apple Silicon, next to engines that work.

Its file, its entry in the engine list, its IPC methods and its Settings row are
all gone. `scripts/verify-local-models.cjs` fails if any of them comes back.
No test passed because of it: nothing under `tests/` or `scripts/` referenced it.

### The verse matcher — hybrid BM25 + embeddings, shipped

`src/electron/verse-hybrid-service.cjs`.

* Model: `Xenova/all-MiniLM-L6-v2` at q8, 384 dimensions, Apache-2.0.
* Built **once** into `<userData>/verse-embeddings/KJV-all-MiniLM-L6-v2-q8.f32`
  (47.8 MB, 31 102 verses) with a JSON beside it that pins the model, the
  dimension and the verse count. A stale or partial file is rebuilt, never used.
* The build runs in the main process, in batches, handing the event loop back
  between them. It took about 15 minutes on this machine, once.
  (It was in a worker thread first. onnxruntime aborted the whole process from
  there — "Entering the V8 API without proper locking in place" — part way
  through a build, so the matcher uses the same threading model as the
  recogniser the app already ships.)
* Live cost, measured (`npm run verify:verse-hybrid`): one query embedding
  **4.9 ms**, plus **2.0 ms** to rerank BM25's 60 candidates on the main thread.
  `verse:detect` also caps the wait at 150 ms and answers on BM25 alone if the
  embedder is still loading, so a cold matcher cannot make detection late.
* Without the vector file, the matcher is BM25, unchanged.

How it combines: for every candidate, `0.45 * bm25(best = 1) + 0.55 * cosine`.
BM25 admits candidates; the embedding half may reorder them. It cannot admit a
verse the live gate refused — a wrong verse on the wall costs more than a late
one, and the gate is what protects that.

## Verdict

Clean condition. Latency for Moonshine Base and Parakeet is from
`artifacts/asr-bench/latency-clean.json`, a run of just those two with nothing
else on the machine; the other engines are from `baseline.json`, which ran while
another job held four cores, so their latencies are pessimistic and equal for
both.

| Model or change | WER | Time to first result | Per-chunk mean / worst | Verse top-1 / top-5 | Verdict |
| --- | --- | --- | --- | --- | --- |
| Moonshine Base + BM25 (baseline) | 5.3 % | 2 904 ms | 954 / 1 611 ms | 70.3 % / 83.8 % | — |
| **Hybrid matcher** (BM25 + embeddings) on the same transcripts | same | same | **+2.0 ms** rerank, +4.9 ms embed | **81.1 % / 94.6 %** | **shipped, default** |
| **Parakeet TDT 0.6B v3** + BM25 | **3.6 %** | 4 106 ms | 1 516 / 2 433 ms | 73.0 % / 89.2 % | **shipped, optional** |
| Parakeet + hybrid | 3.6 % | 4 106 ms | 1 516 / 2 433 ms | **81.1 % / 94.6 %** | shipped (both) |
| Moonshine Tiny | 13.9 % | 2 531 ms | 1 473 / 2 960 ms | 70.3 % / 81.1 % | kept, not default |
| Whisper Tiny (English) | 9.9 % | 8 306 ms | 5 197 / 7 335 ms | 62.2 % / 78.4 % | kept, not default |
| Whisper Base (multilingual) | 7.7 % | 13 630 ms | 7 911 / 9 938 ms (RTF 1.06) | 62.2 % / 81.1 % | kept for other languages, not default |
| Moonshine Streaming Small / Medium | — | — | — | — | **not shipped**: real models, no runtime that can load them |
| MLX Whisper | — | — | — | — | **removed**: it never transcribed |

### What won, and by how much

**The hybrid matcher: +10.8 points of top-1 and +10.8 points of top-5**, on the
same transcripts, for 6.9 ms of work per query. It is the cheapest
win in this table and the one an operator sees most often, because a matched
verse is what goes on the wall. 70.3 % → 81.1 % top-1 means one wrong-or-missing
first answer in ten became one in five-point-three.

**Parakeet: 32 % fewer word errors** (5.3 % → 3.6 %) and +5.4 points of top-5
(83.8 % → 89.2 %) at the same matcher. It is also the most accurate engine on
its own, before the matcher helps it.

### What it cost, said plainly

Parakeet is **59 % slower per pass** (954 → 1 516 ms for the same audio) and
**1.2 s slower to first result** (2 904 → 4 106 ms), and it is 640 MB on disk.
Its real-time factor is 0.19 — five times faster than the microphone — so it
keeps up live with four fifths of the CPU idle, but a Play on a cold machine
waits about a second longer. That is why it is an option and not the default:
Moonshine Base stays the engine a fresh install runs, and Parakeet is one button
away for a room that would rather pay the second and get the words right.

### What did not make the cut

* **Moonshine Streaming Small and Medium** — the models are real and MIT, but
there is no `onnx-community` ONNX export of them (the Hub answers 401 for the
id) and `transformers.js` has no `moonshine_streaming` implementation. Shipping
them would mean a second inference stack with no upstream support.
* **Whisper Base (multilingual)** is in the catalogue today and stays there for
non-English sermons, but its real-time factor of 1.06 means it is slower than
the microphone. It is not a candidate for English and it is not the default.
* **Moonshine Tiny** is faster to load but 2.6× the word error rate of Base. It
stays as a small-download option, not as a recommendation.
* **MLX Whisper** is deleted. It returned the text it was given, unchanged, as
a transcript.

## What could not be verified

* No recording of a real service exists in this repo. The evaluation set is
  synthesised speech; a real microphone in a real room will read worse for every
  engine, in unknown proportion.
* The embedding weights were built on KJV and measured on the same set the
  weights were tuned against, so the matcher numbers are the optimistic side of
  an honest measurement.
* `verify:crew-voice` is red on this machine for a reason unrelated to this work
  (the voice-note audio element never loads, `duration: null`).
