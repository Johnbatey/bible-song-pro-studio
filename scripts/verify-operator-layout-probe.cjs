const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

/* Deliberate-break probe for scripts/verify-operator-layout.cjs.
 *
 * A check is only worth what it rejects. The single-panel state added there is
 * easy to satisfy by accident — anything that opens a dock and saves a layout
 * passes — so this probe breaks the behaviour on purpose and requires the check
 * to go red, then puts the file back and requires green. If someone later
 * loosens the state to just "some dock appeared", the red run turns green and
 * this probe fails, which is the point.
 *
 * The break is the failure mode an operator would actually feel: picking one
 * panel on the welcome canvas and getting the whole desk. It is one line, the
 * only chip handler in DockEmptyState, and it is removed again in a finally
 * block (plus on SIGINT/SIGTERM) so a Ctrl-C does not leave a mutated source
 * file behind. The file is restored from the exact text read at start, so
 * uncommitted work in that file survives the probe.
 *
 * Runs the verifier against a dev server started for this probe, on an
 * OS-assigned port: the shared Electron userData keeps bsp_dockLayout per
 * origin, and a hardcoded port can be another clone of this repo serving code
 * without the break in it — a red run against someone else's build proves
 * nothing.
 */
const ROOT = path.join(__dirname, '..');
const CHIP_FILE = path.join(ROOT, 'src/renderer/components/dock/DockEmptyState.tsx');
const CHIP_HANDLER = 'onClick={() => openDock(dock.id as DockId)}';
const BROKEN_HANDLER = 'onClick={() => { openDock(dock.id as DockId); onRestoreLayout(); }}';
/* verify-operator-layout's own wording for the state this probe is aimed at. */
const EXPECTED_FAILURE = /"Songs" chip should open exactly that dock/i;
const host = '127.0.0.1';
const VERIFIER_TIMEOUT_MS = 240000;

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, host, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function responds(baseUrl) {
  return new Promise((resolve) => {
    const req = http.get(baseUrl, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => req.destroy());
  });
}

async function startDevServer() {
  const port = await findFreePort();
  const baseUrl = `http://${host}:${port}/`;
  /* detached, so the server can be stopped by process group: `npm run dev`
   * does not forward SIGTERM to the Vite child, and a probe that leaves a dev
   * server listening after it exits is a probe nobody will trust in CI. */
  const child = spawn('npm', ['run', 'dev', '--', '--host', host, '--port', String(port), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
    detached: true,
  });

  let tail = '';
  let exited = null;
  child.stdout.on('data', (chunk) => { tail = (tail + chunk.toString()).slice(-4000); });
  child.stderr.on('data', (chunk) => { tail = (tail + chunk.toString()).slice(-4000); });
  child.on('exit', (code) => { exited = code; });

  const startedAt = Date.now();
  for (;;) {
    if (exited !== null) {
      throw new Error(`Vite exited with ${exited} before the probe could start.\n${tail}`);
    }
    if (await responds(baseUrl)) break;
    if (Date.now() - startedAt > 30000) {
      throw new Error(`Timed out waiting for ${baseUrl}.\n${tail}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  const groupAlive = () => {
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  return {
    baseUrl,
    stop: () => {
      if (!groupAlive()) return;
      process.kill(-child.pid, 'SIGTERM');
      // Vite normally leaves on the first signal; this is the backstop for the
      // case where it does not, and it holds nothing open while it waits.
      const giveUpAt = Date.now() + 5000;
      const poll = setInterval(() => {
        if (!groupAlive() || Date.now() > giveUpAt) {
          clearInterval(poll);
          if (groupAlive()) process.kill(-child.pid, 'SIGKILL');
        }
      }, 200);
      poll.unref();
    },
  };
}

function runVerifier(baseUrl) {
  return new Promise((resolve) => {
    const child = spawn('npm', ['run', 'verify:operator-layout', '--', baseUrl], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
    });

    let output = '';
    const collect = (chunk) => { output = (output + chunk.toString()).slice(-20000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    const timer = setTimeout(() => {
      output += `\nProbe gave up after ${VERIFIER_TIMEOUT_MS}ms and killed the verifier.`;
      child.kill('SIGTERM');
    }, VERIFIER_TIMEOUT_MS);

    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: null, output: `${output}\n${error.message}` });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

const firstError = (output) => (output.match(/^Error: .*$/m) || ['(no "Error:" line in the verifier output)'])[0];
const tail = (output) => output.slice(-2000);

async function main() {
  const original = fs.readFileSync(CHIP_FILE, 'utf8');
  const relative = path.relative(ROOT, CHIP_FILE);
  const occurrences = original.split(CHIP_HANDLER).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `Expected exactly one welcome-canvas chip handler in ${relative}, found ${occurrences}. ` +
        'The chip markup changed, so CHIP_HANDLER/BROKEN_HANDLER in this probe need to follow it.',
    );
  }

  const server = await startDevServer();
  let broken = false;
  const restore = () => {
    if (!broken) return;
    fs.writeFileSync(CHIP_FILE, original);
    broken = false;
  };

  const onSignal = () => {
    restore();
    server.stop();
    process.exit(130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    fs.writeFileSync(CHIP_FILE, original.replace(CHIP_HANDLER, BROKEN_HANDLER));
    broken = true;
    console.log('Broke the welcome-canvas chip: it now opens its dock and rebuilds the whole arrangement.');

    const red = await runVerifier(server.baseUrl);
    if (red.code === 0) {
      throw new Error(
        'verify:operator-layout passed while a welcome-canvas chip rebuilt the whole arrangement, ' +
          `so its single-panel state is not checking what it claims.\n${tail(red.output)}`,
      );
    }
    if (red.code === null) {
      throw new Error(`The verifier could not be run at all.\n${tail(red.output)}`);
    }
    if (!EXPECTED_FAILURE.test(red.output)) {
      throw new Error(
        'verify:operator-layout failed, but not on the assertion this probe targets ' +
          `(${EXPECTED_FAILURE}); a failure for another reason proves nothing about the single-panel state.\n${tail(red.output)}`,
      );
    }
    console.log(`Expected failure (exit ${red.code}): ${firstError(red.output)}`);

    restore();
    if (fs.readFileSync(CHIP_FILE, 'utf8') !== original) {
      throw new Error(`Restoring ${relative} did not reproduce the original file byte for byte.`);
    }

    const green = await runVerifier(server.baseUrl);
    if (green.code !== 0) {
      throw new Error(
        `verify:operator-layout failed after the break was reverted (exit ${green.code}), ` +
          `so the failure above cannot be attributed to the break alone.\n${tail(green.output)}`,
      );
    }

    console.log(
      'Deliberate-break probe passed: the single-panel assertion rejects a chip that rebuilds ' +
        'the arrangement, and the reverted file passes again.',
    );
  } finally {
    restore();
    server.stop();
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
