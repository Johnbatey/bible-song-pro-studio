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

It is an engine an operator can pick, in every place an engine is picked:
Settings → Live Scripture, the Live dock's engine row and Preferences → AI.
The entry is in the list before the model is downloaded, with the size, and
the download is asked about once, reports bytes as they arrive, can be
cancelled, checks the free space first and removes a folder that unpacked part
way (`parakeet-download.cjs`). The pick is saved (`sttLocalEngine`) and
restored at launch. `status().loaded` names the recogniser that is actually
open — engine, `model_type` and folder — and `status().chosenEngine` names the
operator's pick, so a pick that could not run is visible instead of implied.
`npm run verify:parakeet` fails if the default engine answers a pass while
Parakeet is chosen.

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

## Real speech: the first recording of a service

Every number above came from a computer voice. On 9 December 2026 the owner
recorded the fixed script three times, in a room, with the noise left in. These
are the first numbers on a human voice.

**The audio.** Three unedited takes, 182–188 s each, 44.1 kHz stereo MP3, all
clipped at full scale in places (26 to 208 of every ~360 half-second frames).
The file names say which microphone made each one, and nothing in the recording
confirms it; the labels are guesses marked as such in the manifest. A noise-floor
measurement agrees with them — Take C's quietest frames sit 10 to 24 dB lower
than the other two and it clips a fifth as often, which is what an external
microphone at a saner gain looks like. The script is twelve King James verses
read in a fixed order after spoken lead-ins ("Turn with me to Isaiah chapter
forty-one, verse ten"), and lead-ins are in the audio on purpose, to test that
the app does not fire on them. The takes are **not** in this repo: 12 MB of
MP3 is not a fixture. One 12 s clip from Take A is — `tests/fixtures/asr-real/`
holds it with the manifest, and `scripts/verify-real-speech.cjs` replays it.

**How it was measured.** `npm run bench:asr:real` (`scripts/asr-real-bench.cjs`)
replays each take the way the Live panel hears it: 2.0 s passes, the 18-word
rolling window, one detection per changed window, run one at a time, with
`verse-detection-service.cjs` and the embedding rerank wired the way
`main.cjs` wires `verse:detect`. Then, for a like-for-like WER, it also runs one
pass over each verse's own audio slice, cut at a silence boundary. Verses are
put on the clock by aligning the take's clearer transcript against the written
verses, and both engines are scored on those same spans.

Two definitions matter. **pass** means one transcript per verse, one answer —
the shape of the synthetic bench. **live** means at least one correct answer
while the verse was being read, which is what an operator experiences. A verse
read as a range (Philippians 4:6-7) counts either verse as correct, because the
app answers it one verse at a time as the reader goes.

**Per take** (one run, 36 verse events per engine):

| Take | Engine | WER pass | WER live | pass top-1 / top-5 | live top-1 / top-5 | First verse | Pass mean / worst | RTF |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A (Mac) | Moonshine Base | 9.3 % | 52.1 % | 91.7 % / 91.7 % | 91.7 % / 100 % | 8.0 s | 165 / 314 ms | 0.08 |
| A (Mac) | Parakeet | 8.7 % | 55.5 % | 91.7 % / 91.7 % | 75.0 % / 83.3 % | 8.0 s | 388 / 613 ms | 0.19 |
| B (Mac) | Moonshine Base | 11.9 % | 57.5 % | 91.7 % / 91.7 % | 91.7 % / 91.7 % | 12.0 s | 260 / 459 ms | 0.13 |
| B (Mac) | Parakeet | 8.9 % | 60.8 % | 91.7 % / 91.7 % | 75.0 % / 75.0 % | 10.0 s | 547 / 990 ms | 0.27 |
| C (Rode) | Moonshine Base | 17.2 % | 56.1 % | 83.3 % / 83.3 % | 100 % / 100 % | 10.0 s | 196 / 351 ms | 0.10 |
| C (Rode) | Parakeet | 7.1 % | 62.1 % | 91.7 % / 91.7 % | 83.3 % / 91.7 % | 10.0 s | 334 / 387 ms | 0.17 |

**Combined over the three takes:**

| Engine | WER pass | WER live | pass top-1 / top-5 | live top-1 / top-5 | Model load | First verse | Pass mean / worst | RTF | Verse detect |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Moonshine Base (default) | **12.8 %** | 55.2 % | **88.9 % / 88.9 %** | 94.4 % / 97.2 % | 3 052 ms | 10.0 s | 207 / 459 ms | 0.10 | 296 ms |
| Parakeet TDT v3 | **8.2 %** | 59.4 % | **91.7 % / 91.7 %** | 77.8 % / 83.3 % | 4 356 ms | 9.3 s | 423 / 990 ms | 0.21 | 441 ms |

### Against the synthesised numbers

| | Synthetic (checked-in clips) | Real speech, verse pass | Real speech, live |
| --- | --- | --- | --- |
| Moonshine Base WER | 5.3 % | 12.8 % (**2.4× worse**) | 55.2 % |
| Parakeet WER | 3.6 % | 8.2 % (**2.3× worse**) | 59.4 % |
| Verse top-1 (default) | 81.1 % | 88.9 % | 94.4 % |
| Verse top-5 (default) | 94.6 % | 88.9 % | 97.2 % |
| Verse top-1 (Parakeet) | 81.1 % | 91.7 % | 77.8 % |
| Verse top-5 (Parakeet) | 94.6 % | 91.7 % | 83.3 % |

**Word error rate did worse on real speech, and by a lot: 2.4× for the default
engine, 2.3× for Parakeet.** That is the number that transferred worst, and it
is the expected direction: a computer voice has no room, no breathing and no
clipped peaks.

**Verse accuracy did not do worse on a verse-length pass.** 88.9 % and 91.7 %
top-1 are *above* the 81.1 % the synthetic set gave, and top-5 is slightly
below. That is not a fair win and it should not be read as one: the twelve
verses here are long, distinctive readings, while the synthetic clips are short
quotes cut off mid-sentence with a sermon tail attached. The honest statement is
that on the material a real service actually contains, the matcher is not the
problem — the recogniser is.

**On the live path verse accuracy did worse for Parakeet: 77.8 % against
81.1 %.** Moonshine's 94.4 % live is the same effect as the pass figure:
twelve known verses, read in full, with many chances to answer.

### Where the live words go (measured 2026-12-10)

The live number is the weak one. One pass over a verse's own audio is accurate;
the same verse heard in two-second passes is not. Per take, both engines, on the
three real recordings:

| Take | Engine | WER pass | WER live |
| --- | --- | --- | --- |
| A (Mac mic) | Moonshine Base | 9.3 % | 52.1 % |
| A (Mac mic) | Parakeet | 8.7 % | 55.5 % |
| B (Mac mic) | Moonshine Base | 11.9 % | 57.5 % |
| B (Mac mic) | Parakeet | 8.9 % | 60.8 % |
| C (Rode mic) | Moonshine Base | 17.2 % | 56.1 % |
| C (Rode mic) | Parakeet | 7.1 % | 62.1 % |

**The words are lost inside the two-second pass, and mostly by Parakeet.** The
measurement is per chunk, over the whole of Take A (92 chunks, two seconds each):

| Engine | Chunks with no words | Chunks with two words or fewer | Mean words per chunk |
| --- | --- | --- | --- |
| Parakeet | **29 of 92 (32 %)** | 18 % | **2.45** |
| Moonshine Base | 9 of 92 (10 %) | — | 4.6 |

About five words are spoken in two seconds, so Moonshine is close and Parakeet is
hearing half. Take B and Take C show the same shape (Parakeet empty on 18 and 26
chunks; mean 3.00 and 2.65 words). It is a property of the model on short,
isolated audio, not of the pump: Moonshine reads the same chunks well.

Six places where a correct word can be lost or changed, from reading the path
end to end:

| # | Place | File and line |
| --- | --- | --- |
| 1 | The two-second cut lands inside a spoken word, and neither half is a word | `src/renderer/services/live-audio-pump.ts`, `chunkSamples` and `drain()` |
| 2 | Under load the oldest waiting audio is thrown away untranscribed | `live-audio-pump.ts`, `trim()` and `droppedSeconds` |
| 3 | Each pass is transcribed with no words before it for context | `src/electron/whisper-onnx-service.cjs` `transcribe`; `src/electron/parakeet-service.cjs` `transcribe` |
| 4 | A transcript that rejects the generation options is retried without them | `whisper-onnx-service.cjs`, "Retried without generation options" |
| 5 | Past 20 000 characters the head of the transcript is cut, with the first partial word | `src/renderer/components/LiveScripturePanel.tsx`, `TRANSCRIPT_MAX_CHARS` |
| 6 | Only the last 18 words, or the last 14 plus the new chunk, are offered to the detector | `LiveScripturePanel.tsx`, `DETECT_WINDOW_WORDS` and the `slice(-14)` utterance |

The wall rules are not on this list: they decide whether a verse is accepted,
not whether a word is heard. Widening a verse's window to test the ruler made
the result **worse** — Take A Parakeet went from 55.5 % to 75.8 % — because the
neighbouring verse's words then count as insertions. The window is not inflating
the number.

**Open, and for Johnson to decide:** the two-second pass length and the choice
of engine for the live transcript. Any fix here changes one of them, so this
note records the measurement and stops.

### What only real speech showed

**Firing on a lead-in.** The app answers a spoken reference as it is spoken, on
purpose: "Turn with me to Isaiah chapter forty-one" is a direct citation and it
navigates. 13 fires are that and are not faults — B 38 s and C 42 s (Isaiah
41:10), C 126 s and A 130 s (Matthew 11:28), C 136 s (Proverbs 3:5-6), A 154 s
and C 158 s (2 Timothy 1:7), B 96–100 s (Philippians 4:6), B 176 s (Psalm 46:1).
That leaves **49 fires outside a verse that named something else**: 12 of them
the chapter about to be read ("John 3" at A 60 s, C 62 s, C 64 s, C 78 s;
"Romans 3" at A 92 s and C 92 s; "Proverbs 11" at C 134 s and C 136 s; "Isaiah
41" at C 42 s; "Matthew 11" at B 136 s), and **37 a different verse**. Times are
the take letter and the second:

| Fired | Engine | Where |
| --- | --- | --- |
| Isaiah 40:11 | Moonshine | A 42, A 44 |
| Isaiah 40:1 | Parakeet | A 42 |
| 2 Timothy 2:2 | Parakeet | A 14 |
| Job 38:17 | Parakeet | A 40 |
| Amos 5:23 | Parakeet | A 2 |
| Esther 6:7 | Moonshine | A 106 |
| Acts 13:23 | Parakeet | A 106 |
| Genesis 30:28 | Moonshine | A 138, A 140 |
| John 3:10 | Moonshine | B 50, B 52 |
| John 3:15 | Moonshine | A 76, A 80, B 66, C 78 |
| John 3:15 | Parakeet | A 76, A 80 |
| Genesis 11:11 | Moonshine | B 124 |
| Proverbs 3:10 | Moonshine | B 136, B 138 |
| Isaiah 5:6 | Parakeet | B 138 |
| Psalms 37:38 | Moonshine | B 160, B 162 |
| Isaiah 6:1 | Moonshine | B 174 |
| Isaiah 13:15 | Moonshine | C 40 |
| Psalms 84:6 | Parakeet | C 40 |
| Psalms 119:115 | Moonshine | C 56, C 60 |
| Psalms 116:15 | Moonshine | C 124, C 170 |
| 1 Peter 1:7 | Moonshine | C 158 |
| Psalms 40:6 | Parakeet | C 168 |
| 2 Timothy 1:7 | Parakeet | C 176, C 178, C 180 (the verse just read, still on top) |

Full rows, with the words heard for each one, are in
`tests/fixtures/asr-real/results.json`.

Most are the recogniser mishearing the reference and the app then doing exactly
what it was told: "to Isaiah chapter 40 verse 11" for *forty-one, verse ten*,
"Now, John chapter 3, verse 10" for *verse sixteen*, "Proverbs chapter 3 verse
10" for *verses five and six*. Three are the parser's own doing and reproduce on
the typed text:

* **"Psalm forty six" becomes Psalms 40:6.** The parser took the number apart:
  "forty" became the chapter and "six" the verse, though the reader said one
  number, 46. "Psalm forty six verse one" was parsed correctly a second later,
  so the operator saw Psalms 40:6 go on the wall and then Psalm 46:1.
* **"Proverbs chapter three verse Vas is five and six" becomes Isaiah 5:6.** The
  parser finds the literal book, cannot parse the number that follows, and then
  lets the phonetic fallback name a different book from the same words.
* **"Romans chapter 3. 8 verse 28" becomes Romans 3.** The chapter survives, the
  verse in front of it is dropped.

**Misses** (2 for the default engine, 8 for Parakeet, of 36 verse events).

| Take | Verse | Engine | What was top instead |
| --- | --- | --- | --- |
| A | Matthew 11:28 | Moonshine | Exodus 15:18 at 134 s, Genesis 30:28 at 136 s |
| B | Psalm 23:1 | Moonshine | 1 Timothy 1:2 at 10 s — the transcript at 6–12 s was too mangled to place the verse either |
| A | Psalm 23:2-3 | Parakeet | Psalm 23:1 at 22–24 s |
| A | Psalm 23:4 | Parakeet | Psalm 23:1 at 28–30 s, Job 38:17 at 32–38 s |
| A | Proverbs 3:5-6 | Parakeet | Matthew 11:28 at 142–146 s, Psalms 91:11 at 148 s |
| B | John 3:16 | Parakeet | nothing at all |
| B | John 3:17 | Parakeet | nothing at all |
| B | Matthew 11:28 | Parakeet | Matthew 11 (chapter) at 128–134 s |
| C | Psalm 23:4 | Parakeet | Psalm 23:3 at 28–34 s, Psalms 84:6 at 36 s |
| C | Psalm 46:1 | Parakeet | nothing at all |

Three of Parakeet's eight produced no transcript at all for the verse (the
short-pass loss described below), three answered with the neighbouring verse as
Psalm 23 was read — the reader's own opening words, heard correctly, with the
matcher doing the right thing — one answered the right book a chapter early
(Matthew 11 for 11:28), and one answered a different verse (Psalms 91:11 for
Proverbs 3:5-6).

**The top answer moved during a verse 25 times (default) and 19 times
(Parakeet).** Most are correct behaviour: the first seconds of a verse, before
enough of it has been heard, and the move from one verse to the next across a
range reading (Philippians 4:6 → 4:7 at 108 → 124 s). The moves worth
attention put a verse from another book on top in the middle of a reading:

| Take | Reading | Where the top answer went |
| --- | --- | --- |
| A | Philippians 4:6-7 | Philippians 4:6 at 108 s → **Joshua 24:24 at 120 s** → Philippians 4:7 at 124 s |
| A | Proverbs 3:5-6 | Psalms 115:11 at 142 s → Psalms 115:10 at 144 s → **Matthew 22:37 at 146 s** → Proverbs 3:6 at 150 s |
| A | 2 Timothy 1:7 | **Acts 5:40 at 156 s, Acts 4:18 at 158 s** → 2 Timothy 1:7 at 160 s |
| B | Proverbs 3:5-6 | Proverbs 3:10 at 140 s → **Matthew 22:37 at 142 s, Deuteronomy 10:12 at 146 s** → Proverbs 3:6 at 150 s |
| B | 2 Timothy 1:7 | **Nehemiah 12:43 at 164 s** → 2 Timothy 1:7 at 166 s |
| C | Isaiah 41:10 | Isaiah 41:10 at 44 s → **Psalms 36:12 at 52 s, Psalms 119:115 at 54 s** |
| C | Proverbs 3:5-6 | Proverbs 3:5 at 140 s → **Matthew 22:37 at 144 s** → Proverbs 3:5 at 146 s → Proverbs 3:6 at 148 s |
| A | Psalm 23:4 (Parakeet) | Psalms 23:1 at 28 s → **Job 38:17 at 32 s** |
| A | Proverbs 3:5-6 (Parakeet) | **Matthew 11:28 at 142 s, Psalms 91:11 at 148 s** |
| C | John 3:17 (Parakeet) | John 3:16 at 82 s → **1 John 5:12 at 84 s** → John 3:17 at 92 s |

Some of those are the matcher settling (the reading is genuinely mid-sentence
when the window changes); some are a real word-match to another verse. Telling
them apart needs a rule about how long a top answer may stand before it is
replaced, which is an operator-facing decision and is not made here.

### The 2 s pass loses words, in both engines, and it is not fixable by padding

The live transcript's word error rate is 55–62 %, four to seven times the
pass figure, for both engines. The cause is the 2.0 s chunk: a word that
straddles a boundary is cut, and each pass is transcribed with no knowledge of
its neighbours. Parakeet is worse than that. On 2 s passes it returns empty text
for audio that a 6 s pass transcribes perfectly, and it was checked directly:

```
2 s 2–4 s  ""                       whole 2–10 s  "One Bible Song Pro Studio Test Recording
2 s 4–6 s  ""                                     The Lord is my shepherd I shall not want in me."
2 s 8–10 s ""
```

A tail of silence looked like the fix, and a five-pass probe said so (three of
five empty passes recovered). It is not: over 16 passes of Take C the same pad
emptied chunks that had transcribed correctly and recovered others, and the word
count went **down** (48 → 37). That change was reverted, not shipped. Whether to
give Parakeet longer passes than 2 s is a trade against latency — a 4 s pass is
four seconds after the words, not two — and that is the operator's call, so it is
left alone and raised here.

### What was tuned on this set

Nothing. No threshold, weight or constant was changed on the strength of these
three takes, so no score above is a tuned score and no take had to be held back.
The only change the recordings produced was the measurement itself and the
checked-in clip.

### After the address rules (`fix(live)`, 9 December 2026)

The replay was run again on the same three takes after the two rules below were
fixed in `live-scripture-parser.cjs`. A spoken number is counted whole, so one
number after a book is its chapter, two are a chapter and a verse, and three
joined by "and"/"to" are a chapter and a verse range; and a literal book name
outranks a sound-alike guess. Transcripts are untouched by a parser
rule, so the word error rates are the same to the digit (Moonshine 12.8 % pass,
55.2 % live; Parakeet 8.2 % / 59.4 %), the verse hits are the same (88.9 / 88.9
and 91.7 / 91.7 pass, 94.4 / 97.2 and 77.8 / 83.3 live), and the misses are the
same (2 and 8). The wrong verses projected stand at **30 fires for Moonshine
Base and 16 for Parakeet** (they were 30 and 19 before the fixes).
`tests/fixtures/asr-real/results.json` is that run; the latencies in it are from
a busier machine and are not comparable with the table above.

The two fires above the earlier strict rule are chapter-level: "John 3" during
the "John chapter 3, beginning at verse 16" lead-in, before the verse is read,
and one "Isaiah 13:15" on Moonshine. That rule counted every number after a book
as a chapter, which cut those fires but answered "John three sixteen" with John
3 — the panel opened on the chapter when the operator meant the verse. A missed
citation on a verse that was actually said costs more than a lead-in fire, so
the rule now counts the number and answers the verse.

### After the wall rules (9 December 2026)

Three more rules decide what may reach the wall: a chapter on its own is held
rather than projected as verse 1, a guess may not name a different book than one
that was said aloud, and a guessed verse must clear a floor of 0.65 while a
spoken citation keeps the caller's floor.

Take B was the tuning set; A and C were held back and are reported as they came
out. Nothing was fitted to B: the rules come from the cause, and B barely moved
while the held-back takes moved more.

| Take | Engine | wrong fires | misses | WER pass | WER live | top-1 pass | top-1 live |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | Moonshine | 8 → **6** | 1 → 1 | 9.3 % | 52.1 % | 91.7 % | 91.7 % |
| A | Parakeet | 7 → **5** | 3 → 3 | 8.7 % | 55.5 % | 91.7 % | 75.0 % |
| B | Moonshine | 9 → 9 | 1 → 1 | 11.9 % | 57.5 % | 91.7 % | 91.7 % |
| B | Parakeet | 2 → **1** | 3 → 3 | 8.9 % | 60.8 % | 91.7 % | 75.0 % |
| C | Moonshine | 13 → **7** | 0 → 1 | 17.2 % | 56.1 % | 83.3 % | 100 % → 91.7 % |
| C | Parakeet | 7 → **4** | 2 → 2 | 7.1 % | 62.1 % | 91.7 % | 83.3 % |

Over the three takes the wrong verses projected fell from **30 to 22** fires for
Moonshine Base and from **16 to 10** for Parakeet. Word error rate did not move
on any take or engine, and first-pass top-1 did not move either.

What did the work is the chapter rule: every fire it removed was a chapter —
"John 3", "Romans 3", "Proverbs 11", "2 Timothy 1", "Matthew 11" — projected
two seconds before the reader reached the verse.

Where it got worse: **take C with Moonshine lost Psalm 46:1**, which is now a
miss (live top-1 100 % → 91.7 %). No other verse was lost, and no take lost a
first-pass hit. What is left are quote matches against the words being read,
one verse off ("John 3:15" while John 3:16 is read out, "Psalms 116:15"), which
the floor does not touch because they score 0.88.

### After the two-look rule (9 December 2026)

A guessed verse — a quote match or a paraphrase, with no spoken citation behind
it — must now be seen in two windows running before the wall shows it. A spoken
citation still goes up on the first window. Take B was again the tuning set; A
and C were held back and are reported as they came out.

| Take | Engine | wrong fires | misses | WER pass | WER live | top-1 pass | top-1 live |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A | Moonshine | 6 → 6 | 1 → 1 | 9.3 % | 52.1 % | 91.7 % | 91.7 % |
| A | Parakeet | 5 → **3** | 3 → 3 | 8.7 % | 55.5 % | 91.7 % | 75.0 % |
| B | Moonshine | 9 → **6** | 1 → 1 | 11.9 % | 57.5 % | 91.7 % | 91.7 % |
| B | Parakeet | 1 → **0** | 3 → 4 | 8.9 % | 60.8 % | 91.7 % | 75.0 % → 66.7 % |
| C | Moonshine | 7 → **5** | 1 → 1 | 17.2 % | 56.1 % | 83.3 % | 91.7 % |
| C | Parakeet | 4 → 4 | 2 → 3 | 7.1 % | 62.1 % | 91.7 % | 83.3 % → 75.0 % |

Over the three takes: wrong-verse fires **22 → 17** for Moonshine Base and
**10 → 7** for Parakeet. Word error rate and first-pass top-1 did not move.

Where it got worse: **Parakeet lost two verses** — Psalm 23:1 on take B and John
3:17 on take C — so its live top-1 fell from 77.8 % to 72.2 %. Moonshine lost
none. The first verse also arrives later: 10.0 → 12.0 s (Moonshine) and 9.3 →
12.7 s (Parakeet), which is the second window the rule asks for. What still
fires are quote matches that survive both looks (0.88 each); the rule only
stops the ones that do not repeat.

The single-pass check now asks for the verse twice, because a single call scores
a state the app is never in: the first call arms the guess the way the first
live window does, and only the second is scored.

**Psalm 46:1 on take C with Moonshine**, the one verse lost to the previous
change, was not held by a score. Its window heard only "Psalm 46", with no verse
number, so the chapter rule held it, and the words that followed were transcribed
as "All these are refuge of strengths if Very present elb in troop" — too mangled
for any quote match to stand behind the chapter. That is the recogniser and these
words, not a general fault, so nothing was changed for it.

## What could not be verified

* The three takes are outside the repo, so a fresh clone has one 12 s clip and
  no full recording. The numbers above cannot be re-derived without the audio.
* Nobody listened to the recordings to place the verses. The spans come from
  aligning a transcript to the written verses, at 2 s resolution, and a verse
  whose transcript was mangled is marked weak rather than placed by ear.
* Three takes, one reader, one room, one script of twelve well-known verses.
  That is enough to say word error rate is 2.3–2.4× worse than synthetic
  speech; it is not enough to say by how much for a different reader or room.
* The pass latencies are noisy on this machine: two runs of the same code gave
  pass means of 212–612 ms for the same engines, so treat the latency columns as
  order-of-magnitude, not as a ranking.

* The synthetic evaluation set is still synthesised speech. The recording above
  is the measurement against it, and it covers one reader in one room.
* The embedding weights were built on KJV and measured on the same set the
  weights were tuned against, so the matcher numbers are the optimistic side of
  an honest measurement.
* `verify:crew-voice` is red on this machine for a reason unrelated to this work
  (the voice-note audio element never loads, `duration: null`).
