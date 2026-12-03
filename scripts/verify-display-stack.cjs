const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');

const host = '127.0.0.1';

/* The stack used to hardcode 5173, so any other dev server on that port — another
   clone, a `npm run dev` someone left running — took the whole suite down before
   a single check ran. Ask the OS for a port nothing holds, then pin Vite to it:
   strictPort matters here because the children are handed this exact origin, so
   a silent fallback to a different port would point them at someone else's app. */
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

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: 'inherit',
      shell: false,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '' },
      ...options,
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} exited with ${code}`));
    });
  });
}

function waitForServer(baseUrl, deadlineMs = 15000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(baseUrl, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - startedAt > deadlineMs) {
          reject(new Error(`Timed out waiting for ${baseUrl}`));
          return;
        }
        setTimeout(tick, 250);
      });
      req.setTimeout(1000, () => {
        req.destroy();
      });
    };
    tick();
  });
}

function startViteServer(port, baseUrl) {
  const server = spawn('npm', ['run', 'dev', '--', '--host', host, '--port', String(port), '--strictPort'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });
  let ready = false;
  let exited = false;
  let exitCode = null;
  let stderrTail = '';
  let stdoutTail = '';

  server.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    stdoutTail = (stdoutTail + text).slice(-4000);
    if (/VITE v[\s\S]*ready in/i.test(stdoutTail)) ready = true;
    process.stdout.write(chunk);
  });
  server.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    stderrTail = (stderrTail + text).slice(-4000);
    process.stderr.write(chunk);
  });
  server.on('exit', (code) => {
    exited = true;
    exitCode = code;
  });

  const waitUntilReady = async () => {
    const startedAt = Date.now();
    while (!ready) {
      if (exited) {
        throw new Error(`Vite dev server exited before verification started with code ${exitCode}.${stderrTail ? `\n${stderrTail}` : ''}`);
      }
      if (Date.now() - startedAt > 15000) {
        throw new Error(`Timed out waiting for this Vite process to become ready.${stdoutTail ? `\n${stdoutTail}` : ''}${stderrTail ? `\n${stderrTail}` : ''}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await waitForServer(baseUrl, 3000);
  };

  const stop = () => {
    if (!exited) server.kill('SIGTERM');
  };

  return { waitUntilReady, stop };
}

async function main() {
  const port = await findFreePort();
  const baseUrl = `http://${host}:${port}`;
  const server = startViteServer(port, baseUrl);

  try {
    await server.waitUntilReady();
    await run('npm', ['run', 'verify:program-surface', '--', `${baseUrl}/program-surface-harness.html`]);
    /* The fixture is named here because the page's own fallback is a different
       one; it must stay in step with FIXTURE in verify-audience-display. */
    await run('npm', ['run', 'verify:audience-display', '--', `${baseUrl}/audience-display-fixture.html?fixture=${encodeURIComponent('Lower Third')}`]);
    await run('npm', ['run', 'verify:display-parity', '--', baseUrl]);
    await run('npm', ['run', 'verify:operator-layout', '--', `${baseUrl}/`]);
    await run('npm', ['run', 'verify:mode-switch', '--', `${baseUrl}/`]);
  } finally {
    server.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
