# Model credits and licences

Every on-device model the app can run, who made it, and the licence its author
publishes. Settings shows the same licence beside each choice; this file is the
one that travels with the source.

## Speech recognition

| Model | Source | Licence | Where it runs |
| --- | --- | --- | --- |
| Moonshine Base | Useful Sensors (`onnx-community/moonshine-base-ONNX`) | MIT | transformers.js |
| Moonshine Tiny | Useful Sensors (`onnx-community/moonshine-tiny-ONNX`) | MIT | transformers.js |
| Whisper Tiny (English) | OpenAI (`Xenova/whisper-tiny.en`) | MIT | transformers.js |
| Whisper Tiny (multilingual) | OpenAI (`Xenova/whisper-tiny`) | MIT | transformers.js |
| Whisper Base (multilingual) | OpenAI (`Xenova/whisper-base`) | MIT | transformers.js |
| Parakeet TDT 0.6B v3 | NVIDIA (`nvidia/parakeet-tdt-0.6b-v3`), ONNX conversion by the sherpa-onnx project | CC-BY-4.0 | sherpa-onnx (`nemo_transducer`) |

Required attribution for the CC-BY-4.0 model, shown in Settings and in the
catalogue entry:

> NVIDIA Parakeet TDT 0.6B v3 (CC-BY-4.0), converted to ONNX by the sherpa-onnx
> project.

The Parakeet archive is `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`
from `github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models`. It is a download
of its own (465 MiB to fetch, 640 MB on disk) and is never bundled.

## Verse matching

| Model | Source | Licence | Where it runs |
| --- | --- | --- | --- |
| all-MiniLM-L6-v2 | sentence-transformers (`Xenova/all-MiniLM-L6-v2`, q8) | Apache-2.0 | worker thread, once per translation |

## Not included, and why

**Moonshine Streaming Small and Medium** (MIT, `moonshine-ai/moonshine-streaming`)
are real models, but this app's runtime cannot load them: there is no
`onnx-community` export, and `transformers.js` has no `moonshine_streaming`
implementation. See `docs/asr-engines.md`.

**MLX Whisper** was offered until this release and never transcribed anything.
It is removed, not credited.
