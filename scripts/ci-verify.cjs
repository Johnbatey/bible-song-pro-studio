#!/usr/bin/env node
/* =========================================================================
   ci-verify — a step that did not run is not a pass
   -------------------------------------------------------------------------
   Several checks in this repository know how to stand down: the window
   checks report a headless runner, the BibleShow check has no libraries,
   verify-deck-read once had no deck to read. Each printed a skip and exited
   0, which a runner nobody is watching reads exactly like the check passing.

   Every verify step in .github/workflows/verify.yml runs through this
   wrapper. It streams the step's output unchanged, keeps the step's exit
   code, and fails the job when the step reported that it skipped — in its
   output, or only in the job summary it appended to, which is where
   scripts/headless-desktop.cjs puts the skip it reports to CI. On CI a
   skip verdict means the job is missing something the check needs — the
   committed deck fixture, the display the window step supplies — and that
   has to be red rather than quiet. A skip stays honest on a machine where
   the check genuinely cannot apply, so local runs keep calling the scripts
   directly.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const { spawn } = require('node:child_process');

/* The shapes a skip verdict takes here. scripts/headless-desktop.cjs reports
   through a warning annotation and "nothing was tested here", the harnesses
   that stand down print a SKIPPED or Skipped: line, and the BibleShow check
   words it as "check skipped". A new skip path should be one of these so this
   guard sees it. */
const VERDICTS = [
  /^::warning::Headless runner/m,
  /needs an interactive desktop, and this machine has none/,
  /nothing was tested here/i,
  /^\s*(?:\*\*)?SKIPPED\b/m,
  /^\s*(?:\*\*)?Skipped:/mi,
  /check skipped/i,
];

const command = process.argv.slice(2);
if (!command.length) {
  console.error('usage: node scripts/ci-verify.cjs <command> [args...]');
  process.exit(2);
}

/* A step can stand down by writing its verdict only to the job summary, so that
   file is read before and after the step: only what this step added counts.
   Content an earlier step in the job wrote is already there and is not this
   step's verdict. */
const summaryPath = process.env.GITHUB_STEP_SUMMARY || '';
const readSummary = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (_) {
    return null;
  }
};
const summaryBefore = summaryPath ? readSummary(summaryPath) : null;

const child = spawn(command[0], command.slice(1), { stdio: ['inherit', 'pipe', 'pipe'] });

/* A command that never started is a broken step, not a passing one. The error
   is remembered because the close that follows carries no exit code of its own
   — on some platforms a null one — and must not be allowed to clear this. */
let launchError = null;

/* Everything the step prints still reaches the job log; a copy is kept to
   read the verdict from once the step exits. */
let seen = '';
const relay = (stream) => (chunk) => {
  seen += chunk.toString();
  stream.write(chunk);
};
child.stdout.on('data', relay(process.stdout));
child.stderr.on('data', relay(process.stderr));

child.on('error', (err) => {
  launchError = err;
  console.error(`ci-verify: could not run ${command.join(' ')}: ${err.message}`);
  process.exitCode = 1;
});

child.on('close', (code, signal) => {
  if (launchError) {
    console.error(`ci-verify: ${command.join(' ')} never ran, so nothing was verified.`);
    process.exitCode = 1;
    return;
  }
  if (signal) {
    console.error(`ci-verify: ${command.join(' ')} was killed by ${signal}`);
    process.exitCode = 1;
    return;
  }
  if (code !== 0) {
    /* The step's own failure, reported by the step itself. Only a real exit code
       is passed on: a close without one (null, or a spawn failure's -2) is an
       abnormal end, and handing null to exitCode would read as success. */
    process.exitCode = typeof code === 'number' && code > 0 ? code : 1;
    return;
  }

  const isVerdict = (line) => VERDICTS.some((pattern) => pattern.test(line.trim()));
  const summaryAfter = summaryPath ? readSummary(summaryPath) : null;
  let added = '';
  if (summaryAfter !== null) {
    added =
      summaryBefore !== null && summaryAfter.startsWith(summaryBefore)
        ? summaryAfter.slice(summaryBefore.length)
        : summaryAfter;
  }
  const verdicts = [
    ...seen.split('\n').filter(isVerdict).map((line) => line.trim()),
    ...added.split('\n').filter(isVerdict).map((line) => `${line.trim()}  (from the job summary)`),
  ];
  if (!verdicts.length) {
    process.exitCode = 0;
    return;
  }

  console.error('');
  console.error(`::error::${command.join(' ')} reported a skip, so nothing was verified.`);
  for (const line of verdicts.slice(0, 5)) console.error('  ' + line);
  console.error('  A check wired into this job has to run here: supply what it needs');
  console.error('  (a committed fixture, the display from the window step) or take it');
  console.error('  out of the job. Skipping quietly is what this guard exists to catch.');
  process.exitCode = 1;
});
