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
 * The record it holds the release to is the one the tag build kept — the digests
 * --dist recorded for each upload and the feeds the build jobs uploaded — read
 * from that run's artifacts rather than from the release being checked. It is
 * the only reference that can say a .dmg is the file the build wrote: the macOS
 * feed is deleted at publish, and a digest GitHub reports for its own copy says
 * nothing about where that copy came from. So it is fetched here through the
 * same collector the publish job uses and handed to the guard with --built;
 * without it the guard can only note that both DMGs are present, which is not a
 * check of them at all. A release whose build kept no record therefore fails
 * here rather than passing quietly, and --built supplies one by hand when it
 * lives somewhere this cannot find.
 *
 * Having the record also makes the check cheaper than the alternative: the guard
 * compares GitHub's own digest of each upload with the recorded one instead of
 * downloading ~460 MB to hash it.
 *
 * Usage:
 *   node scripts/verify-release-live.cjs               # the version package.json names
 *   node scripts/verify-release-live.cjs --tag v3.5.1  # the tag a release event names
 *   node scripts/verify-release-live.cjs --built built-metadata   # a record by hand
 *
 * Exit code 1 means installed copies are not being offered this release, or the
 * release they are offered is not one the guard can stand behind.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/* The guard is the rulebook for what is publishable; this only decides whether
   the release installed copies read is the one to hand it. */
const GUARD = path.join(__dirname, 'verify-release-updater-metadata.cjs');

/* The publish job's own collector, so the newest-attempt rule is applied the same
   way to the record this reads. */
const COLLECTOR = path.join(__dirname, 'collect-release-artifacts.cjs');

const failures = [];
const fail = (message) => failures.push(message);
const note = (message) => console.log(`note  ${message}`);

/* Tags carry a leading `v`, package.json does not, and a release event's tag is
   whatever was pushed — so both sides are compared without it, exactly as the
   guard's own tag rule compares them. */
const stripTag = (value) => String(value ?? '').trim().replace(/^v/i, '');

function parseArgs(argv) {
  const options = { tag: null, built: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--tag') options.tag = argv[(i += 1)] ?? null;
    else if (arg === '--built') options.built = argv[(i += 1)] ?? null;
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

function gh(args, options = {}) {
  const command = GH_SHIM ? 'bash' : 'gh';
  const argv = GH_SHIM ? [GH_SHIM, ...args] : args;
  return execFileSync(command, argv, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
}

const ghApi = (args, options) => gh(['api', ...args], options);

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

/* The newest run of release.yml for the tag that still holds an updater-*
   artifact. It is chosen by what it kept rather than by being newest because a
   tag really does have several runs — a cancelled one after a failed one, and
   the cancelled one can hold nothing at all — and the record is what matters
   here, not the conclusion of the run that made it. */
function buildRecordRun(slug, tag) {
  let runs;
  try {
    runs = JSON.parse(
      ghApi([
        `repos/${slug}/actions/workflows/release.yml/runs?branch=${encodeURIComponent(tag)}&per_page=20`,
      ]),
    );
  } catch (error) {
    fail(`the runs of release.yml for ${tag} could not be read (${firstLine(error)})`);
    return null;
  }

  const list = Array.isArray(runs.workflow_runs) ? runs.workflow_runs : [];
  for (const run of list) {
    let artifacts;
    try {
      artifacts = JSON.parse(ghApi([`repos/${slug}/actions/runs/${run.id}/artifacts?per_page=100`]));
    } catch (error) {
      fail(`the artifacts of run ${run.id} could not be read (${firstLine(error)})`);
      return null;
    }
    const kept = (Array.isArray(artifacts.artifacts) ? artifacts.artifacts : []).filter(
      (artifact) => String(artifact.name || '').startsWith('updater-') && !artifact.expired,
    );
    if (kept.length) return { id: run.id, artifacts: kept };
  }
  return null;
}

/* The build's record, downloaded the way the publish job downloads it and
   collected by the same script, so the attempt rule cannot differ between the two
   places it is applied. Returns the directory to hand the guard, which the caller
   removes. */
function fetchRecord(slug, tag) {
  const run = buildRecordRun(slug, tag);
  if (!run) {
    if (!failures.length) {
      fail(
        `no run of release.yml kept a feed and digest record for ${tag}, so nothing holds the .dmg ` +
          'files an install downloads to the bytes the build wrote. Pass --built <dir> with a record ' +
          'obtained another way.',
      );
    }
    return null;
  }

  note(`the record is run ${run.id}'s ${run.artifacts.length} updater-* artifact(s)`);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-live-check-'));
  try {
    const downloaded = path.join(scratch, 'built-artifacts');
    gh(['run', 'download', String(run.id), '--pattern', 'updater-*', '--dir', downloaded]);

    const record = path.join(scratch, 'built-metadata');
    const collected = spawnSync(process.execPath, [COLLECTOR, downloaded, record], { encoding: 'utf8' });
    if (collected.status !== 0) {
      const detail = `${collected.stderr || ''}${collected.stdout || ''}`.trim().split(/\r?\n/)[0];
      fail(`the artifacts run ${run.id} kept could not be collected (${detail || `exit ${collected.status}`})`);
      return null;
    }
    return { dir: record, scratch };
  } catch (error) {
    fs.rmSync(scratch, { recursive: true, force: true });
    fail(`the artifacts run ${run.id} kept could not be downloaded (${firstLine(error)})`);
    return null;
  }
}

/* The guard's verdict on the release as it is served, printed straight into the
   job log: its failures are more specific than anything this could restate. */
function runGuard(wanted, record) {
  note(`reading ${wanted} back through the guard (--remote --built --require-blockmaps)`);
  const result = spawnSync(
    process.execPath,
    [GUARD, '--tag', wanted, '--remote', '--built', record, '--require-blockmaps'],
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
        'Usage: node scripts/verify-release-live.cjs [--tag vX.Y.Z] [--built <dir>]',
        '',
        '  --tag    the release to check; defaults to the version package.json names',
        '  --built  a directory of the latest*.yml copies and asset digest records the',
        '           build kept; defaults to the ones that build run still holds',
        '',
        'Fails unless /releases/latest names that release with draft and prerelease both',
        'false, and the guard accepts it with --remote --built --require-blockmaps.',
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

  let scratch = null;
  try {
    /* A record given by hand wins; otherwise it comes from the build's own run,
       because the DMGs have nothing else to be held to once the macOS feed is
       gone. */
    let record = options.built ? path.resolve(process.cwd(), options.built) : null;
    if (!record) {
      const fetched = fetchRecord(`${target.owner}/${target.repo}`, wanted);
      if (!fetched) return report();
      record = fetched.dir;
      scratch = fetched.scratch;
    }

    runGuard(wanted, record);
    return report();
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
}

process.exitCode = main(process.argv.slice(2));
