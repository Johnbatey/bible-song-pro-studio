/* ── A quit with a live NDI feed must blank before the sender dies ──────────
 *
 * A sender that vanishes leaves its last frame on every receiver, so OBS keeps
 * showing the verse the app just quit on. The fix is a burst of transparent
 * frames before sendDestroy, and the quit path is where it is easiest to lose:
 * will-quit has to hold the quit long enough for the burst, then quit again.
 *
 * verify:shutdown proves that logic against a stubbed `electron`; this proves it
 * against a real Electron process, a real main.cjs and a real NDI sender. It
 * launches scripts/verify-ndi-quit-blank-probe.cjs, which opens the app, starts
 * a feed through the renderer's own bridge, closes the main window with the feed
 * live and asks to quit. The evidence is the app's own teardown line:
 *
 *   NDI Feed stopped: [quit-live] "BSP Quit Live Test" (blanked 18 frames)
 *
 * and the assertions below insist on the ordering around it: the feed started,
 * the close came while it was live, the stop blanked at least one frame, and the
 * process left on its own afterwards. A quit that hangs is caught here too, as
 * it is in verify:app-exit.
 *
 * The NDI runtime is a real dependency, so a machine without it reports that
 * nothing was tested instead of a pass; BSP_CI_REQUIRE_NDI=1 turns it back into
 * a failure. A runner with no desktop is reported through headless-desktop.cjs,
 * the same way verify:app-exit does.
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const electronBinary = require('electron');
const { headlessReason, reportHeadless } = require('./headless-desktop.cjs');

const projectRoot = path.join(__dirname, '..');
const probeEntry = path.join('scripts', 'verify-ndi-quit-blank-probe.cjs');
/* The app writes settings and session history under userData; a launch from this
   script must not land in the operator's real profile. */
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-ndi-quit-'));
process.on('exit', () => {
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
});

const timeoutMs = Number(process.env.BSP_CI_NDI_QUIT_TIMEOUT_MS) || 90000;
const runStartedAt = Date.now();
const STOP_PREFIX = 'NDI Feed stopped: [quit-live]';

function fail(message, output) {
  console.error('✗ ' + message);
  if (output) console.error('--- app output ---\n' + output.trim().slice(-4000));
  process.exit(1);
}

(async () => {
  console.log('Starting a live NDI feed, then quitting the app; the feed must be blanked before it goes...');

  /* A shell that exports ELECTRON_RUN_AS_NODE (some tool runners do) would start
     the harness's probe as plain Node with no Electron at all. */
  const env = { ...process.env, ELECTRON_ENABLE_LOGGING: '1' };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(electronBinary, ['--disable-gpu', `--user-data-dir=${userData}`, probeEntry], {
    cwd: projectRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });

  const exit = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, timedOut: false });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ error: err, timedOut: false });
    });
  });

  if (exit.timedOut) {
    try { child.kill('SIGKILL'); } catch (_) {}
  }
  if (exit.error) fail('could not launch the app: ' + exit.error.message, output);

  /* The probe says when the runtime is missing, because that is a property of
     the machine, not a blanked-frame failure. */
  if (output.includes('[CI] ndi unavailable')) {
    const reason = (output.split('\n').find((line) => line.includes('[CI] ndi unavailable')) || '').trim();
    if (process.env.BSP_CI_REQUIRE_NDI === '1') fail(`the NDI runtime is required here and is not there: ${reason}`, output);
    console.warn('::warning::NDI quit blanking not tested: the NDI runtime is not available on this machine.');
    console.warn('  ' + reason);
    console.warn('  nothing was tested here; run this where the NDI runtime is installed,');
    console.warn('  or set BSP_CI_REQUIRE_NDI=1 to fail instead.');
    if (process.env.GITHUB_STEP_SUMMARY) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
          '### NDI quit blanking\n\n**Skipped: no NDI runtime.** ' + reason + '. Nothing was tested here.\n');
      } catch (_) {}
    }
    process.exit(0);
  }

  /* The probe arms its first line only once the main window is up, so its
     absence means the app never got a window — the headless case, or a real
     startup failure. */
  if (!output.includes('[CI] main window up')) {
    const headless = headlessReason();
    if (headless) reportHeadless({ title: 'NDI quit blanking', reason: headless, output });
    if (exit.timedOut) fail(`the process was still running ${Math.round(timeoutMs / 1000)}s and never opened its main window`, output);
    fail(`the app never opened its main window (exit code ${exit.code}, signal ${exit.signal || 'none'})`, output);
  }

  if (exit.timedOut) {
    fail(`the process was still running ${Math.round(timeoutMs / 1000)}s after the quit: the flush or the re-quit is hanging`, output);
  }

  const probeFailure = output.split('\n').find((line) => line.includes('[CI] quit probe failed'));
  if (probeFailure) fail(probeFailure.trim(), output);

  const stoppedLine = output.split('\n').find((line) => line.includes(STOP_PREFIX)) || '';
  if (!stoppedLine) {
    /* The app is gone, so say what the check waited for, how long it waited, and
       what the app said last — a bare "never stopped" cannot be worked from. */
    const startedAt = Date.now() - runStartedAt;
    const teardown = output.split('\n')
      .filter((line) => /NDI|Shutdown|close|quit|blank/i.test(line))
      .slice(-6).map((line) => '  ' + line.trim()).join('\n');
    fail(`waited ${Math.round(startedAt / 1000)}s for a stop line "${STOP_PREFIX}" (blanking burst) and did not see one before the app exited with code ${exit.code}; last teardown lines:\n${teardown || '  none'}`, output);
  }
  const frames = stoppedLine.match(/\(blanked (\d+) frames?\)/);
  if (!frames || Number(frames[1]) < 1) fail(`the stop blanked no frames: ${stoppedLine.trim()}`, output);

  /* Ordering is the point: a burst logged before the close would prove nothing
     about the quit path. */
  const startedAt = output.indexOf('NDI Feed started: [quit-live]');
  const closeAt = output.indexOf('[CI] closing main window with the feed live');
  const stoppedAt = output.indexOf(STOP_PREFIX);
  if (startedAt < 0) fail('the feed never started, so the quit below had nothing to blank', output);
  if (!(startedAt < closeAt && closeAt < stoppedAt)) {
    fail('the teardown lines are out of order: expected start, then the close, then the stop', output);
  }

  if (exit.code !== 0) fail(`the app exited with code ${exit.code} (signal ${exit.signal || 'none'})`, output);

  console.log(`✓ A quit with a live feed blanked ${frames[1]} frame(s) before the sender was destroyed, then the process exited.`);
})();
