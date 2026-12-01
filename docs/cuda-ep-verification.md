# Capturing the CUDA execution provider on Linux

PR #30 installs ONNX Runtime's CUDA execution provider from Microsoft's PyPI wheel and
lets the app opt into it with `BSP_WHISPER_DEVICE=cuda`. Everything that needs a real
GPU — the installer, `ldd`, the CUDA session, the packaged build — is unproven, because
the branch was developed on macOS.

This runbook is the capture plan. Run it on a Linux x64 machine with an NVIDIA GPU and
record **E1–E9** as described in [Where each capture goes](#where-each-capture-goes).
Tick the sign-off table only for steps whose output you actually pasted.

Nothing here belongs in CI: `setup:cuda` downloads ~280 MB and is deliberately absent
from `verify:all`.

## Prerequisites

```bash
uname -sm                                  # Linux x86_64
lsb_release -ds                            # Ubuntu 22.04+ / 24.04 or equivalent
nvidia-smi                                 # driver present; note the CUDA version in the header
ldconfig -p | grep -E 'libcublas\.so\.12|libcudnn\.so\.9|libnvrtc\.so\.12'
```

Expected: three or more `libcublas*, libcudnn, libnvrtc` entries. ONNX Runtime 1.21.0
needs CUDA 12.8+ and cuDNN 9.x. If `ldconfig` shows nothing, install them (or use an
NVIDIA CUDA 12.8 devel/runtime image and set `LD_LIBRARY_PATH`), then re-run.

Record in **E1**: `uname -sm`, `lsb_release -ds`, the `nvidia-smi` header, and the
`ldconfig` output.

## 1. The default install stays CPU-only

```bash
git clone https://github.com/Johnbatey/bible-song-pro-studio.git
cd bible-song-pro-studio
git checkout build/cuda-ep-setup-script
npm ci
git status --porcelain            # empty: the install changed no tracked file
find node_modules -name 'libonnxruntime_providers_cuda.so'   # no output
npm run setup:cuda -- --check; echo "exit=$?"
```

Expected, in this order:

- `npm ci` finishes without fetching any CUDA library (no `onnxruntime-linux-x64-gpu`
  request in the log).
- `find` prints nothing — the checked-in default has no provider binary.
- `--check` exits **1** with `[setup-cuda-ep] missing in …/bin/napi-v3/linux/x64:
  libonnxruntime.so.1.21.0, libonnxruntime_providers_cuda.so,
  libonnxruntime_providers_shared.so`. That failure is the baseline proof that nothing
  was installed yet.

Record in **E2**: the `npm ci` tail, the `find` line count, and the `--check` output with
its exit status.

## 2. Install the provider

```bash
npm run setup:cuda 2>&1 | tee /tmp/bsp-setup-cuda-ep.log; echo "exit=${PIPESTATUS[1]}"
```

Expected lines (`[setup-cuda-ep] ` prefix omitted):

```
onnxruntime-node@1.21.0: 2 installation(s)
downloading onnxruntime_gpu-1.21.0-cp310-cp310-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl (267.8 MiB)
all CUDA provider dependencies resolve
installed into node_modules/onnxruntime-node/bin/napi-v3/linux/x64
all CUDA provider dependencies resolve
installed into node_modules/@huggingface/transformers/node_modules/onnxruntime-node/bin/napi-v3/linux/x64
smoke test passed: session created (providers: cuda)
done. Launch with BSP_WHISPER_DEVICE=cuda to use the provider; `npm run verify:local-models` checks the models.
note: `npm ci` recreates node_modules — re-run `npm run setup:cuda` after every install.
```

The exit status must be 0. The two lines that matter most are
`all CUDA provider dependencies resolve` (the `ldd` gate inside the script) and
`smoke test passed: session created (providers: cuda)` (a real `InferenceSession` with
`executionProviders: ['cuda']`).

If it fails, capture the exact failure and stop; the messages are distinguishable:

| Message | Meaning |
|---|---|
| `provider libraries are installed but some dependencies do not resolve:` + `libcublas.so.11`/`libcudnn.so.8` | the CUDA-11-linked 1.21.0 build; the wheel is wrong for this box |
| the same block but only `libcudnn.so.9 … not found` | cuDNN 9 missing from the loader path |
| `CUDA EP smoke test failed …` | libraries copied but the session refused CUDA; paste the ORT error |
| `checksum mismatch for …whl` | download corrupted or PyPI metadata changed |

Record in **E3**: `/tmp/bsp-setup-cuda-ep.log` verbatim and the exit status.

## 3. Re-check without downloading

```bash
npm run setup:cuda -- --check 2>&1 | tee /tmp/bsp-setup-cuda-ep-check.log; echo "exit=${PIPESTATUS[1]}"
```

Expected: `onnxruntime-node@1.21.0: 2 installation(s)`, then
`all CUDA provider dependencies resolve` once per installation directory, no
`downloading` line, exit 0.

Record in **E4**: the whole log and the exit status.

## 4. `ldd` the provider directly

The script only reports unresolved lines; the resolved paths are the evidence that this
is a CUDA 12 build.

```bash
for d in \
  node_modules/onnxruntime-node \
  node_modules/@huggingface/transformers/node_modules/onnxruntime-node; do
  echo "== $d"
  ldd "$d/bin/napi-v3/linux/x64/libonnxruntime_providers_cuda.so" \
    | grep -E 'cublas|cudnn|nvrtc|not found'
done
```

Expected: `libcublas.so.12`, `libcublasLt.so.12`, `libcudnn.so.9`, `libnvrtc.so.12` each
with a resolved path, and no `not found` line, for both directories.

Record in **E5**: the full command output.

## 5. A real CUDA session, and the row that reports it

```bash
BSP_WHISPER_DEVICE=cuda npm start 2>&1 | tee /tmp/bsp-cuda-start.log
```

In the app: **Settings → Live AI**, wait for the model to load, then transcribe a few
seconds of speech. In DevTools:

```js
await window.BSP.ai.status()
```

Expected: `device: 'cuda'`, `lastNotice: ''`, `ready: true` after warmup (`warmupState`
reaches `'ready'`), and the row reads `Loaded and ready to transcribe. · CUDA`.
A transcription must produce text while this status is `'cuda'` — that is what proves
the provider was used rather than merely installed.

Also record whether anything in `/tmp/bsp-cuda-start.log` names the CUDA provider
(transformers.js logs the session in debug builds only; absence there is not a failure
if step 2's smoke test passed and this status says `cuda`).

Record in **E6**: the `status()` JSON, the `/tmp/bsp-cuda-start.log` tail, one screenshot
of the Settings row reading `· CUDA`, and the transcript of the transcription you ran.

## 6. The fallback, actually rendered

Move the provider out of the way in **both** copies so the request cannot be satisfied.
The backup directory mirrors each installation's relative path, so the restore below
cannot put a library back into the other copy:

```bash
provider=bin/napi-v3/linux/x64/libonnxruntime_providers_cuda.so
backup=/tmp/bsp-cuda-provider
rm -rf "$backup"
for d in \
  node_modules/onnxruntime-node \
  node_modules/@huggingface/transformers/node_modules/onnxruntime-node; do
  mkdir -p "$backup/$d/$(dirname "$provider")"
  mv "$d/$provider" "$backup/$d/$provider"
done
ls "$backup/node_modules/onnxruntime-node/$provider" \
   "$backup/node_modules/@huggingface/transformers/node_modules/onnxruntime-node/$provider"
BSP_WHISPER_DEVICE=cuda npm start 2>&1 | tee /tmp/bsp-cuda-fallback.log
```

The `ls` must print both files — that is the proof neither copy still has the provider.

In DevTools:

```js
await window.BSP.ai.status()
```

Expected: `device: 'cpu'`, `ready: true`, and `lastNotice` carrying the reason CUDA was
abandoned. In Settings the row reads `Loaded and ready to transcribe. · CPU`, and
**hovering the line shows that reason as a tooltip** — the one thing the renderer tests
cannot prove, because they only feed a mocked `status()`.

Restore and confirm the box is healthy again before moving on (re-declare the two
variables, so this block also works in a fresh shell):

```bash
provider=bin/napi-v3/linux/x64/libonnxruntime_providers_cuda.so
backup=/tmp/bsp-cuda-provider
for d in \
  node_modules/onnxruntime-node \
  node_modules/@huggingface/transformers/node_modules/onnxruntime-node; do
  mv "$backup/$d/$provider" "$d/$provider"
done
rm -rf "$backup"
npm run setup:cuda -- --check
```

Record in **E7**: the `status()` JSON, the fallback log tail, a screenshot of the row
showing `· CPU` **and** a second screenshot with the tooltip visible (or the `title`
attribute read from the DOM: `document.querySelector('…').title`), and the restored
`--check` output.

## 7. Default behaviour is untouched

With the provider installed but the variable unset:

```bash
env -u BSP_WHISPER_DEVICE npm start
```

Expected: `status()` reports `device: 'cpu'` and `lastNotice: ''`; the row reads
`· CPU` with no tooltip. Installing the provider must not change the default path.

Record in **E8**: the `status()` JSON and a screenshot of the row.

## 8. Packaged build

```bash
npm run build:linux
ls release/
```

Then run the artifact that the release ships (`release/*.AppImage` after
`chmod +x`, or the `.deb` installed with `dpkg -i`), and check that the provider binary
made it into the package:

```bash
find release -name 'libonnxruntime_providers_cuda.so'
```

Expected: one copy, unpacked next to the rest of the ONNX Runtime binaries, exactly at

```text
release/linux-unpacked/resources/app.asar.unpacked/node_modules/@huggingface/transformers/node_modules/onnxruntime-node/bin/napi-v3/linux/x64/libonnxruntime_providers_cuda.so
```

For the `.AppImage` or the installed `.deb` the same relative path sits under the
application's `resources/` directory; it is never inside `app.asar` itself.

This path is confirmed rather than assumed. electron-builder unpacks any file whose
extension is `.so`, `.dll`, `.dylib`, `.node` or `.exe` out of `app.asar` on its own
(`asarUnpack` in `package.json` lists only koffi, `@koromix`, sharp and `@img`), so the
provider is pulled out with its neighbours by filename alone. A Linux `dir` package
built from this branch, with a stand-in `libonnxruntime_providers_cuda.so` dropped into
that directory, produced exactly the path above, alongside `libonnxruntime.so.1`,
`libonnxruntime_providers_shared.so` and `onnxruntime_binding.node`.

The packaged app launched with `BSP_WHISPER_DEVICE=cuda` must then report
`device: 'cuda'` with a working transcription. If `find` prints nothing, or prints a
path inside `app.asar`, the provider was not packaged — record that as a packaging gap
rather than a pass, and note whether `npm run setup:cuda` inside the installed tree
fixes the packaged app. Re-run step 2 before this step if you ran `npm ci` in between.

Record in **E9**: the `find` output, the packaged app's `status()` JSON, and one
screenshot of the Settings row from the packaged application.

## Where each capture goes

All evidence goes on **PR #30**, never in the commit history:

1. Post one PR comment titled
   `Linux/CUDA capture — <distro>, driver <nvidia-smi version>, <date>`, with the
   terminal logs from E1–E9 as fenced `text` blocks in the order above.
2. Attach the screenshots (E6, E7, E8, E9) to that same comment. Screenshots stay out of
   the repository.
3. Paste the sign-off table below, with the paths that actually applied, at the end of
   the comment.
4. Once the comment exists, replace the "Not run on Linux or a GPU" paragraph in the PR
   description with a line linking that comment, and mark the PR ready for review.

| ID | Evidence | Command | Pass looks like |
|---|---|---|---|
| E1 | Host and driver | `uname -sm`, `nvidia-smi`, `ldconfig` | CUDA 12.x libs visible |
| E2 | Clean install is CPU-only | `npm ci`, `find`, `--check` | no provider binary; `--check` exits 1 |
| E3 | Installer | `npm run setup:cuda` | exit 0, `providers: cuda` |
| E4 | Installer re-check | `npm run setup:cuda -- --check` | exit 0, nothing downloaded |
| E5 | Library dependencies | `ldd …providers_cuda.so` | all four libs resolve |
| E6 | Real CUDA session | `BSP_WHISPER_DEVICE=cuda npm start` | `device: 'cuda'`, text transcribed, row `· CUDA` |
| E7 | Rendered fallback | step 6, provider moved away | `device: 'cpu'`, tooltip shows `lastNotice` |
| E8 | Default unchanged | `env -u BSP_WHISPER_DEVICE npm start` | `device: 'cpu'`, no tooltip |
| E9 | Packaged build | `npm run build:linux` + run artifact | EP present in package, `device: 'cuda'` |

A step that fails is still evidence: post its output unchanged, name the failing line,
and leave its row unticked. The PR leaves draft only when E1–E9 are all captured, or the
unrunnable ones are explained in the comment.
