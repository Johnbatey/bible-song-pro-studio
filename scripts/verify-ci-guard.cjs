#!/usr/bin/env node
/* =========================================================================
   verify-ci-guard — the wrapper that fails skipped steps is itself checked
   -------------------------------------------------------------------------
   scripts/ci-verify.cjs is what turns a verify step that stood down into a
   red job, so a bug in it is a hole in every gate at once. CI exercises its
   passing path on every step; the paths that matter most are the ones CI
   cannot produce on purpose — a step reporting a skip, a command that never
   launched, a child killed by a signal — so they are run here against the
   wrapper, under the same node that runs it.

   A step can report a skip two ways: in its output, or only in the job
   summary it appends to ($GITHUB_STEP_SUMMARY, which is how
   scripts/headless-desktop.cjs words it). Both are checked, including that
   summary text written by an earlier step does not count against this one.

   The launch case is also the regression this exists for: a spawn failure
   used to hand a code-less close to the wrapper, which read as success. A
   failed launch has to exit 1, not 254 with a silent pass.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const GUARD = path.join(__dirname, 'ci-verify.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-ci-guard-'));
const summary = path.join(tmp, 'step-summary.md');
const failures = [];
let checks = 0;

function expect(name, command, { status, includes = [], summaryBefore = null }) {
  checks++;
  fs.rmSync(summary, { force: true });
  if (summaryBefore !== null) fs.writeFileSync(summary, summaryBefore);
  const env = { ...process.env, GITHUB_STEP_SUMMARY: summary };
  const result = spawnSync(process.execPath, [GUARD, ...command], { cwd: ROOT, encoding: 'utf8', env });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const problems = [];
  if (result.status !== status) problems.push(`exited ${result.status}, wanted ${status}`);
  for (const needle of includes) {
    if (!output.includes(needle)) problems.push(`did not say "${needle}"`);
  }
  if (problems.length) {
    failures.push(`${name}: ${problems.join('; ')}\n      ${output.trim().split('\n').slice(-3).join('\n      ')}`);
  }
}

/* The child is the node running this script, so the case does not depend on
   what a PATH lookup finds. */
const child = (...argv) => [process.execPath, '-e', argv.join('; ')];
const writesSummary = (text) =>
  child(`require('node:fs').appendFileSync(process.env.GITHUB_STEP_SUMMARY, '${text}')`);

expect('a passing step passes and its output is kept', child("console.log('all checks passed')"), {
  status: 0,
  includes: ['all checks passed'],
});

expect('a SKIPPED verdict fails the step', child("console.log('SKIPPED: no fixture staged')"), {
  status: 1,
  includes: ['reported a skip'],
});

expect('a Skipped: verdict on stderr fails the step', child("console.error('Skipped: no libraries')"), {
  status: 1,
  includes: ['reported a skip'],
});

expect('the headless report fails the step', child("console.log('  nothing was tested here.')"), {
  status: 1,
  includes: ['reported a skip'],
});

/* The hole this covers: the harness says nothing in its output and exits 0,
   writing the verdict only to the job summary. */
expect(
  'a verdict written only to the job summary fails the step',
  writesSummary('### Windows shutdown\\n\\n**Skipped: headless runner.** no desktop. Nothing was tested here.\\n'),
  { status: 1, includes: ['reported a skip', 'from the job summary'] },
);

/* The summary in a job is a running file: a skip an earlier step wrote is
   already in it, and this step must not be failed for someone else's words. */
expect(
  'summary text from an earlier step does not fail this one',
  writesSummary('ok: all checks passed\\n'),
  { status: 0, summaryBefore: '### Earlier step\\n\\n**Skipped: headless runner.** no desktop.\\n' },
);

expect('a command that never launched fails, not passes', ['bsp-ci-verify-no-such-command'], {
  status: 1,
  includes: ['never ran'],
});

/* Windows has no POSIX signal to report, so this case only exists where a
   child can actually end that way. */
if (process.platform !== 'win32') {
  expect('a step killed by a signal fails', child("process.kill(process.pid, 'SIGKILL')"), {
    status: 1,
    includes: ['killed by SIGKILL'],
  });
}

expect('the step\'s own failure keeps its exit code', child('process.exit(3)'), { status: 3 });
expect('a distinct failing code is not turned into 1', child('process.exit(130)'), { status: 130 });

fs.rmSync(tmp, { recursive: true, force: true });

if (failures.length) {
  console.error('ci-verify guard: the wrapper let a case through\n');
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(
  `ci-verify guard: all checks passed (${checks} cases: pass, skip verdicts in output and in the job summary, failed launch, signal, exit codes)`,
);
