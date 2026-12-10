#!/usr/bin/env node
/* =========================================================================
   collect-release-artifacts — one flat directory for the publish guard
   -------------------------------------------------------------------------
   download-artifact@v4 gives every artifact its own directory, and the build
   jobs put the attempt they ran in at the end of the artifact's name, because
   artifact names are unique per run rather than per attempt: without it a full
   re-run of a tag is refused by upload-artifact@v4 for a name the first attempt
   already made.

   The publish guard still wants one directory, and it has to be the newest
   attempt's files. They are the ones the release's assets were built from, and
   a DMG digest from an attempt whose DMG a later upload replaced would fail
   against bytes that are fine. So this groups the downloaded artifacts by the
   name they share up to the trailing attempt, keeps the highest of each, and
   copies those files out; the attempt left behind is reported rather than
   silently dropped.

   A run that was never re-run has no attempt suffix on anything, and every
   artifact is then that artifact's only copy.

   Usage: node scripts/collect-release-artifacts.cjs <downloaded> <output>
   Exit code 1 means the publish job has nothing trustworthy to check.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ATTEMPT = /^(.*)-(\d+)$/;

function collect(from, to) {
  const source = path.resolve(from);
  const target = path.resolve(to);
  if (!fs.existsSync(source)) {
    throw new Error(`${from} does not exist, so nothing was downloaded`);
  }

  const directories = fs
    .readdirSync(source, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  if (!directories.length) {
    throw new Error(`${from} holds no artifact directories, so the builds uploaded nothing to collect`);
  }

  const newest = new Map();
  for (const artifact of directories) {
    const attempt = ATTEMPT.exec(artifact);
    const kind = attempt ? attempt[1] : artifact;
    const number = attempt ? Number(attempt[2]) : 0;
    const held = newest.get(kind);
    if (!held || number > held.number) newest.set(kind, { artifact, number });
  }

  fs.mkdirSync(target, { recursive: true });
  const written = new Map();
  const kept = new Set();
  for (const { artifact, number } of newest.values()) {
    const dir = path.join(source, artifact);
    const files = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
    if (!files.length) {
      throw new Error(`${artifact} is empty, so what it was meant to carry never reached the publish job`);
    }

    for (const file of files) {
      /* Two artifacts that disagree about what a file is called would leave
         whichever was copied last, which is the shape of bug this step exists
         to keep out of the guard. */
      const other = written.get(file);
      if (other) throw new Error(`${artifact} and ${other} both carry ${file}`);
      written.set(file, artifact);
      fs.copyFileSync(path.join(dir, file), path.join(target, file));
    }

    kept.add(artifact);
    console.log(`${artifact}${number ? ` (attempt ${number})` : ''}: ${files.join(', ')}`);
  }

  const ignored = directories.filter((artifact) => !kept.has(artifact));
  if (ignored.length) {
    console.log(`kept the newest attempt; ignored ${ignored.join(', ')}`);
  }

  return [...written.keys()];
}

function main(argv) {
  const [from, to] = argv;
  if (!from || !to) {
    console.error('usage: node scripts/collect-release-artifacts.cjs <downloaded> <output>');
    return 2;
  }
  try {
    collect(from, to);
  } catch (error) {
    console.error(`::error::${error.message}`);
    return 1;
  }
  return 0;
}

module.exports = { collect };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
