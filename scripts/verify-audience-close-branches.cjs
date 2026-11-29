/* ── Proving both ways the audience-close check can fail to set itself up ───
 *
 * The check's setup branch has two exits that never happen on a machine with a
 * desktop: a runner with no operator window is reported as headless and exits
 * 0, and anything failing with that window on screen exits 1. Old code reported
 * headless in both cases on Windows, and then crashed in the report itself.
 *
 * This runs the real check twice through scripts/audience-close-branch-case.cjs,
 * once per scenario, and judges what the check did: its exit code, and the one
 * message that belongs to that branch. A run that exits 1 for the wrong reason,
 * or that says "headless" when its window was up, fails here.
 *
 * Needs a real desktop, because the first scenario hides a real window, and a
 * built dist/ (no-window waits out the check's 90s window timeout):
 *
 *   unset ELECTRON_RUN_AS_NODE && node scripts/verify-audience-close-branches.cjs
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

/* Under plain node this is the Electron binary to launch, not the API. */
const electron = require('electron');

const casePath = path.join(__dirname, 'audience-close-branch-case.cjs');
const dist = path.join(__dirname, '..', 'dist');
const CASE_TIMEOUT_MS = 240000;

const CASES = [
  {
    scenario: 'no-window',
    expect: 0,
    claim: 'a runner whose operator window never comes up is reported as headless',
    want: /::warning::Headless runner: Audience close/,
    forbid: /audience-close: setup failed/,
  },
  {
    scenario: 'after-window',
    expect: 1,
    claim: 'a setup failure after the operator window is on screen exits 1',
    want: /audience-close: setup failed — injected failure: clicking the top bar Audience button failed/,
    forbid: /::warning::Headless runner/,
  },
];

function runCase({ scenario }) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    /* The check has to run as an app, not as a node script, and must not be
       held to a desktop here — the probe supplies the headless reason. */
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.BSP_CI_REQUIRE_DESKTOP;
    delete env.GITHUB_STEP_SUMMARY;

    const child = spawn(electron, [casePath, scenario], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const started = Date.now();
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    const timer = setTimeout(() => {
      output += `\n(audience-close-branches: no exit after ${CASE_TIMEOUT_MS}ms)`;
      child.kill('SIGKILL');
    }, CASE_TIMEOUT_MS);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, output, ms: Date.now() - started });
    });
  });
}

(async () => {
  for (const page of ['index.html', 'audience-display.html']) {
    if (!fs.existsSync(path.join(dist, page))) {
      console.error(`audience-close-branches: dist/${page} is missing — run npm run build:renderer first`);
      process.exit(1);
    }
  }

  let failures = 0;
  for (const entry of CASES) {
    const result = await runCase(entry);
    const problems = [];
    if (result.code !== entry.expect) {
      problems.push(`exit ${result.code}${result.signal ? ` (${result.signal})` : ''}, expected ${entry.expect}`);
    }
    if (!entry.want.test(result.output)) problems.push(`never printed ${entry.want}`);
    if (entry.forbid.test(result.output)) problems.push(`printed ${entry.forbid}, which belongs to the other branch`);

    if (problems.length === 0) {
      console.log(`  ok   ${entry.scenario}: ${entry.claim} (exit ${result.code}, ${Math.round(result.ms / 100) / 10}s)`);
    } else {
      failures += 1;
      console.error(`  FAIL ${entry.scenario}: ${entry.claim}`);
      for (const problem of problems) console.error(`       ${problem}`);
      console.error(`--- ${entry.scenario} output ---\n${result.output.trim().slice(-2000)}`);
    }
  }

  if (failures === 0) {
    console.log('audience-close-branches: both setup failures land on the branch they belong to');
    process.exit(0);
  }
  console.error(`audience-close-branches: ${failures} case(s) failed`);
  process.exit(1);
})();
