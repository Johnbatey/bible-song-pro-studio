/* =========================================================================
   parakeet-download — the 640 MB fetch, and where it lands
   -------------------------------------------------------------------------
   Parakeet is not a Hugging Face repo, so nothing downloads it by id. It is a
   .tar.bz2 asset on the sherpa-onnx release page, and it unpacks to a folder
   of three ONNX graphs plus a token table (see parakeet-service.cjs).

   So: stream the archive to a temporary file with the byte count kept where
   Settings can read it, unpack it with the system tar (Node has no bzip2), and
   delete the archive. Nothing is left in the repo, nothing is left half
   unpacked in a place the recogniser would open.

   If it fails — no network, a full disk, an archive that is not what it says —
   the caller gets {ok:false, error} and the app keeps the recogniser it had.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PARAKEET_DOWNLOAD, MODEL_DIR_NAME } = require('./parakeet-service.cjs');

const state = {
  phase: 'idle', // idle | downloading | unpacking | done | error
  received: 0,
  total: PARAKEET_DOWNLOAD.archiveBytes,
  error: '',
  startedAt: 0,
  finishedAt: 0,
};

function progress() {
  return { ...state };
}

function reset() {
  state.phase = 'idle';
  state.received = 0;
  state.error = '';
  state.startedAt = 0;
  state.finishedAt = 0;
}

/** The archive streamed to a temp file. Follows GitHub's redirect to S3. */
async function fetchArchive(target) {
  const response = await fetch(PARAKEET_DOWNLOAD.url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`the model server answered ${response.status}`);
  }
  const length = Number(response.headers.get('content-length')) || PARAKEET_DOWNLOAD.archiveBytes;
  state.total = length;
  const out = fs.createWriteStream(target);
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    state.received += value.length;
    if (!out.write(Buffer.from(value))) {
      await new Promise((resolve) => out.once('drain', resolve));
    }
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
}

/** `tar -xjf` into the models folder. bsdtar on macOS and Windows, GNU on Linux. */
function unpack(archive, modelsDir) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xjf', archive, '-C', modelsDir], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => reject(new Error(`could not run tar: ${err.message}`)));
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`tar exited ${code}${stderr ? `: ${stderr.trim().split('\n').slice(-1)[0]}` : ''}`));
    });
  });
}

async function downloadParakeet({ app, service }) {
  if (state.phase === 'downloading' || state.phase === 'unpacking') {
    return { ok: false, error: 'The Parakeet download is already running.', progress: progress() };
  }
  const userData = app ? app.getPath('userData') : process.cwd();
  const modelsDir = path.join(userData, 'models');
  const modelDir = path.join(modelsDir, MODEL_DIR_NAME);
  if (service.status().downloaded) {
    state.phase = 'done';
    return { ok: true, alreadyInstalled: true, modelDir, progress: progress() };
  }

  reset();
  state.phase = 'downloading';
  state.startedAt = Date.now();
  const archive = path.join(os.tmpdir(), `${MODEL_DIR_NAME}.tar.bz2`);
  try {
    fs.mkdirSync(modelsDir, { recursive: true });
    await fetchArchive(archive);
    state.phase = 'unpacking';
    await unpack(archive, modelsDir);
    if (!service.status().downloaded) {
      throw new Error('the archive unpacked but the recogniser files are not all there');
    }
    state.phase = 'done';
    state.finishedAt = Date.now();
    return {
      ok: true,
      modelDir,
      ms: state.finishedAt - state.startedAt,
      bytes: state.received,
      progress: progress(),
    };
  } catch (err) {
    state.phase = 'error';
    state.error = err.message;
    state.finishedAt = Date.now();
    return { ok: false, error: `Parakeet could not be downloaded: ${err.message}`, progress: progress() };
  } finally {
    try { fs.rmSync(archive, { force: true }); } catch (_) {}
  }
}

module.exports = { downloadParakeet, progress, PARAKEET_ARCHIVE: PARAKEET_DOWNLOAD, state };
