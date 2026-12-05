#!/usr/bin/env node
/* Live release check for the in-app updater.
 *
 * release.yml stops at a draft on purpose: publishing is a person's decision,
 * because /releases/latest is what every installed copy reads and a publish is
 * the one step a rerun cannot undo. That leaves the person's command —
 * `gh release edit "$TAG" --draft=false --latest` — as the only step in the
 * path with nothing on it, and two mistakes there are both silent:
 *
 *   - leaving --latest off. The release exists, its assets are complete, and
 *     /releases/latest keeps naming the version before it, so a finished,
 *     correct release is never offered to a single installed copy.
 *   - publishing it as a prerelease. GitHub leaves prereleases out of that same
 *     endpoint, so the result is identical: published, installable by hand, and
 *     invisible to the updater.
 *
 * Both look exactly like a healthy release in the UI and in the tag build's
 * log. So this asks the questions the draft cannot, once the release is
 * published (release-live.yml triggers on the release event):
 *
 *   1. does /releases/latest name this release, with draft and prerelease both
 *      false — the three fields main.cjs's fetchLatestRelease() and
 *      electron-updater's GitHub provider actually see?
 *   2. is that release one the guard calls publishable, read with --remote
 *      against the published release rather than a draft?
 *
 * The second question is the guard's own, so it is run as a child rather than
 * re-implemented: whatever release.yml holds a draft to, this holds the live
 * release to, and a rule that only held before the flip is reported here.
 *
 * --remote without --built is deliberate. A published release has no build
 * artifacts beside it to compare feeds with, so the guard falls back to reading
 * the uploads back and hashing each installer its feed names — about 460 MB and
 * a couple of minutes, once per release, which is the price of checking the
 * bytes an install would actually download. A --built record belongs to the
 * publish job that built them, not to whatever runs this later.
 *
 * Usage:
 *   node scripts/verify-release-live.cjs               # the version package.json names
 *   node scripts/verify-release-live.cjs --tag v3.5.0  # the tag a release event names
 *
 * Exit code 1 means installed copies are not being offered this release, or the
 * release they are offered is not one the guard can stand behind.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/* The guard is the rulebook for what is publishable; this only decides whether
   the release installed copies read is the one to hand it. */
const GUARD = path.join(__dirname, 'verify-release-updater-metadata.cjs');

const failures = [];
const fail = (message) => failures.push(message);
const note = (message) => console.log(`note  ${message}`);

/* Tags carry a leading `v`, package.json does not, and a release event's tag is
   whatever was pushed — so both sides are compared without it, exactly as the
   guard's own tag rule compares them. */
const stripTag = (value) => String(value ?? '').trim().replace(/^v/i, '');

function parseArgs(argv) {
  const options = { tag: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--tag') options.tag = argv[(i += 1)] ?? null;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

/* The publish target in package.json is the source of truth for owner/repo; a
   workflow must not carry a second copy of them. */
function publishTarget() {
  const publish = Array.isArray(pkg.build?.publish) ? pkg.build.publish : [];
  const github = publish.find((entry) => entry && entry.provider === 'github');
  return github ? { provider: 'github', owner: github.owner, repo: github.repo } : null;
}

/* The same fake-gh indirection the guard uses: BSP_GH_SHIM names a script to run
   through bash, which is how the harness reaches a shim on Windows too. */
const GH_SHIM = process.env.BSP_GH_SHIM || '';

function ghApi(args) {
  const command = GH_SHIM ? 'bash' : 'gh';
  const argv = GH_SHIM ? [GH_SHIM, 'api', ...args] : ['api', ...args];
  return execFileSync(command, argv, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function firstLine(error) {
  const text = String(error?.stderr || error?.message || error).trim();
  return text.split(/\r?\n/)[0] || 'unknown error';
}

/* /releases/latest is the endpoint itself: GitHub answers it with the newest
   published release that is not a prerelease, which is why a prerelease or a
   missed --latest both read as "the release before this one" from here. */
function readLatest(slug) {
  try {
    return JSON.parse(ghApi([`repos/${slug}/releases/latest`]));
  } catch (error) {
    fail(
      `/releases/latest could not be read (${firstLine(error)}), so no installed copy has a ` +
        'published release to be offered',
    );
    return null;
  }
}

function checkLatest(release, wanted) {
  const named = String(release.tag_name || '').trim();

  if (release.draft) {
    fail(
      `/releases/latest answers ${named || '(no tag)'} with draft=true. Only a published release ` +
        'is served there, so this is not a state an install can be offered.',
    );
  }

  /* A prerelease is skipped by that endpoint by design, which is what makes an
     accidental one indistinguishable from a forgotten publish. */
  if (release.prerelease) {
    fail(
      `/releases/latest answers ${named || '(no tag)'}, but that release is marked prerelease. ` +
        'GitHub leaves prereleases out of that endpoint, so no installed copy will ever be offered ' +
        'it — publish it again without the prerelease flag.',
    );
  }

  if (stripTag(named) !== stripTag(wanted)) {
    fail(
      `/releases/latest names ${named || '(no tag)'}, not ${wanted}. Installed copies check that ` +
        `endpoint, so ${wanted} is published but invisible to every one of them. ` +
        `Publish it as latest: gh release edit ${wanted} --latest`,
    );
    return;
  }

  note(`/releases/latest names ${named} (draft=false, prerelease=false)`);
}

/* The guard's verdict on the release as it is served, printed straight into the
   job log: its failures are more specific than anything this could restate. */
function runGuard(wanted) {
  note(`reading ${wanted} back through the guard (--remote --require-blockmaps), which hashes each installer`);
  const result = spawnSync(
    process.execPath,
    [GUARD, '--tag', wanted, '--remote', '--require-blockmaps'],
    { stdio: 'inherit', env: process.env },
  );

  if (result.error) {
    fail(`the guard could not be run against ${wanted} (${firstLine(result.error)})`);
    return;
  }
  if (result.status !== 0) {
    fail(
      `the release ${wanted} does not pass the guard (above), so what /releases/latest serves is not ` +
        'the release the publish path verified',
    );
  }
}

function report() {
  for (const message of failures) console.error(`FAIL  ${message}`);

  if (failures.length) {
    console.error(
      `\nRelease live check: ${failures.length} problem(s) — installed copies are not offered this ` +
        'release as it stands.',
    );
    return 1;
  }
  console.log('\nRelease live check: ok.');
  return 0;
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`Release live check: ${error.message}`);
    return 1;
  }

  if (options.help) {
    console.log(
      [
        'Usage: node scripts/verify-release-live.cjs [--tag vX.Y.Z]',
        '',
        '  --tag  the release to check; defaults to the version package.json names',
        '',
        'Fails unless /releases/latest names that release with draft and prerelease both',
        'false, and the guard accepts the release with --remote --require-blockmaps.',
      ].join('\n'),
    );
    return 0;
  }

  const target = publishTarget();
  if (!target) {
    fail('package.json build.publish has no github target, so the live release cannot be looked up');
    return report();
  }

  /* Defaulting to package.json is what makes this work off a release event's
     tag as well as on its own: the tree checked out there is the tag's. */
  const wanted = options.tag ? String(options.tag).trim() : `v${pkg.version}`;
  const latest = readLatest(`${target.owner}/${target.repo}`);
  if (latest) checkLatest(latest, wanted);

  if (failures.length) {
    /* Nothing is downloaded when the release is invisible: which bytes it serves
       is not the question until an install can reach them at all. */
    console.error(
      `\nskipped the release guard: /releases/latest does not serve ${wanted}, so what its uploads ` +
        'hash to is not the question yet.',
    );
    return report();
  }

  runGuard(wanted);
  return report();
}

process.exitCode = main(process.argv.slice(2));
