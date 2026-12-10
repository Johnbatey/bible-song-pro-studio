#!/usr/bin/env node
/* Release guard for the in-app updater.
 *
 * The app updates itself from electron-builder's metadata, not from the release
 * page: latest.yml and latest-linux.yml carry the filename and sha512 of the
 * installer electron-updater downloads, and app-update.yml inside the package is
 * what hasUpdateFeed() in main.cjs looks for before it offers a download at all.
 * When either is wrong the app does not crash — every installed copy silently
 * fails to update, discovered a week later. So a tag build checks the build
 * output after electron-builder, and checks the draft release again before it
 * becomes the feed.
 *
 * Two things are deliberately not failures, because real builds do not always
 * produce them:
 *   - a missing size. An NSIS build writes latest.yml without one (electron-
 *     updater treats it as optional: no size means no progress percentage and no
 *     differential download, not a failed update). Only a size that is present
 *     and wrong is a problem.
 *   - a missing app-update.yml under linux-unpacked. Only the .deb target writes
 *     that copy; the one an AppImage reads is inside its squashfs, out of reach
 *     here. Its absence warns; a copy naming the wrong repository still fails.
 *
 * Four things are failures on purpose:
 *   - a macOS update feed on the release. The macOS build does write
 *     latest-mac.yml — the DMG target writes one, listing the .dmg, without any
 *     zip target involved — and both macOS jobs write that same filename into
 *     one draft, each listing only its own arch, so the release would keep
 *     whichever finished last. Nothing reads it: canSelfInstall() in main.cjs is
 *     Windows and AppImage only, and macOS downloads the .dmg. The publish step
 *     deletes it and --remote fails if it is still there; --dist still validates
 *     what the build wrote.
 *   - a released feed that differs from the copy the build kept. --built is what
 *     catches an overwrite or a stale upload; see checkBuiltCopy().
 *   - an uploaded .dmg that does not match the digest its build recorded. The macOS
 *     feed is deleted at publish and nothing else names those files, so the build's
 *     digest is the only handle on them; --remote compares it with GitHub's.
 *   - an uploaded installer whose bytes do not hash to the sha512 its feed declares.
 *     That hash is what the app checks before it installs, so a replaced file is an
 *     update that downloads in full and is then refused as corrupt. GitHub's asset
 *     metadata carries no sha512, but it does carry a sha256 digest of the bytes it
 *     stores, so --dist hashes each build artifact once (it is on local disk) and
 *     records that sha256 beside the metadata. --remote then compares GitHub's digest
 *     with the recorded one and downloads nothing: equal sha256 means the upload is
 *     the file whose sha512 the feed declares. Without the record — --remote on its
 *     own — it falls back to downloading and hashing, which is the same guarantee at
 *     ~650 MB.
 *   - a Windows build or release without what a differential update needs, while
 *     nsis.differentialPackage is on: a size in latest.yml for the installer and a
 *     <installer>.blockmap beside/with it. electron-updater lays the block plan out
 *     from that size and diffs against the blockmap, so without either it silently
 *     falls back to fetching the whole ~250 MB installer, and nothing looks wrong.
 *     The blockmap is read rather than counted: it is gzipped JSON whose block
 *     sizes must add up to the installer, since one that is truncated, stale or
 *     for another build is worse than a missing one — it exists, so nothing
 *     complains until every Windows update is a full download again.
 *     --require-blockmaps makes that a failure; the release workflow passes it, so
 *     a tag cannot keep silently warning. Without the flag it warns, which is what
 *     the fixture rehearsal and local runs do.
 *   - a Linux release whose AppImage entry carries no blockMapSize. An AppImage has
 *     no .blockmap asset: the blockmap is embedded in the file itself, after the
 *     payload, followed by a four-byte big-endian length. electron-updater reads it
 *     with one range request for the last blockMapSize + 4 bytes of the new
 *     AppImage, and from the trailer of the installed one, so that number is the
 *     only way it finds the map. Without it the offset is NaN, the diff throws, and
 *     the updater quietly fetches the whole ~284 MB AppImage. Same flag, same
 *     warning without it. --dist also reads those bytes out of the built AppImage:
 *     a number that does not land on the trailer and does not inflate to a blockmap
 *     covering the payload is as useless as a missing one, and it is the only kind
 *     of wrong size that costs a real diff. --remote reads the same bytes out of the
 *     upload: GitHub serves asset ranges, so the tail comes back in one request of a
 *     few hundred KB and a corrupt or mismatched upload fails at publish time rather
 *     than on somebody's install.
 *
 * Naming: GitHub refuses some characters in asset names, so electron-builder
 * renames "Bible Song Pro Studio-3.5.2-win-x64.exe" to the dashed form for
 * both the upload and the url in the metadata
 * (computeSafeArtifactNameIfNeeded: "if space is the only problem, just replace
 * only space to dash"). The file on disk keeps its spaces, so a local url is
 * resolved against both names; on GitHub both sides are already the safe name.
 *
 * Usage:
 *   node scripts/verify-release-updater-metadata.cjs --tag v3.5.2
 *   node scripts/verify-release-updater-metadata.cjs --tag v3.5.2 --dist release --platform mac
 *   node scripts/verify-release-updater-metadata.cjs --tag v3.5.2 --remote
 *   node scripts/verify-release-updater-metadata.cjs --tag v3.5.2 --remote --built built-metadata
 *
 * Exit code 1 means this release is not publishable.
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/* One metadata file per platform, named by electron-builder, plus what
   electron-updater needs from it. macOS is the odd one: it does produce a feed,
   so --dist checks it like any other, but the feed must never reach the release
   (publishNever) — both macOS jobs write that one filename, each listing only its
   own arch, and nothing reads it. */
/* What --dist leaves beside the feeds so --remote can check the uploads without
   downloading them: the sha256 GitHub will report for each asset it stores. One
   file per platform, because the publish job merges every build job's artifact
   into one directory and a shared filename would overwrite the last one. */
const DIGEST_FILE = 'asset-digests';

const PLATFORMS = {
  win: { metadata: 'latest.yml', installer: '.exe' },
  linux: { metadata: 'latest-linux.yml', installer: '.appimage' },
  mac: { metadata: 'latest-mac.yml', installer: '.dmg', publishNever: true },
};

/* The NSIS target writes <installer>.blockmap and a size into latest.yml only when
   nsis.differentialPackage is not false (NsisTarget.createBlockmap). Both are what
   electron-updater needs to download blocks instead of the whole installer, so
   they are required exactly when that option is on — turning it off must not turn
   the guard against the plain shape it used to accept. */
const DIFFERENTIAL = pkg.build?.nsis?.differentialPackage !== false;

/* Whether an NSIS build writes <installer>.blockmap and a size into latest.yml, and
   whether an AppImage's embedded blockmap is recorded as a blockMapSize, can only be
   measured, not assumed, so --require-blockmaps is what decides whether a missing one
   fails. release.yml passes it, so a tag build enforces the rule rather than warning
   forever; release-guard-dryrun.yml builds an NSIS installer and an AppImage and
   passes it too, which is how each rule is proven on a runner before a tag leans on
   it. Without the flag — the fixture rehearsal, local runs — a missing one warns. */
const differentialComplaint = (required) => (message) =>
  required ? fail(message) : warn(`${message} (pass --require-blockmaps to make this a failure)`);

const failures = [];
const warnings = [];
const notes = [];

const fail = (message) => failures.push(message);
const warn = (message) => warnings.push(message);
const note = (message) => notes.push(message);

function parseArgs(argv) {
  const options = {
    tag: null,
    dist: null,
    platform: null,
    remote: false,
    built: null,
    requireBlockmaps: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--remote') options.remote = true;
    else if (arg === '--require-blockmaps') options.requireBlockmaps = true;
    else if (arg === '--built') options.built = argv[(i += 1)] ?? null;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--tag') options.tag = argv[(i += 1)] ?? null;
    else if (arg === '--dist') options.dist = argv[(i += 1)] ?? null;
    else if (arg === '--platform') options.platform = argv[(i += 1)] ?? null;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

/* The publish target in package.json is the source of truth for owner/repo; the
   workflow must not carry a second copy of them. */
function publishTarget() {
  const publish = Array.isArray(pkg.build?.publish) ? pkg.build.publish : [];
  const github = publish.find((entry) => entry && entry.provider === 'github');
  return github ? { provider: 'github', owner: github.owner, repo: github.repo } : null;
}

function decodeName(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/* electron-builder emits a small, fixed YAML shape: top-level scalars, then a
   `files:` list of url/sha512/size. Parsing that by hand keeps this guard free
   of a YAML dependency on every platform in the matrix. */
function parseUpdateMetadata(text) {
  const metadata = { files: [] };
  let current = null;
  let inFiles = false;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0 && !line.startsWith('-')) {
      const separator = line.indexOf(':');
      if (separator < 0) continue;
      const key = line.slice(0, separator).trim();
      const value = unquote(line.slice(separator + 1).trim());
      inFiles = key === 'files';
      current = null;
      if (!inFiles) metadata[key] = value;
      continue;
    }

    if (!inFiles) continue;

    if (line.startsWith('- ')) {
      current = {};
      metadata.files.push(current);
      assignEntry(current, line.slice(2).trim());
      continue;
    }

    if (current) assignEntry(current, line);
  }
  return metadata;
}

function assignEntry(entry, line) {
  const separator = line.indexOf(':');
  if (separator < 0) return;
  entry[line.slice(0, separator).trim()] = unquote(line.slice(separator + 1).trim());
}

function unquote(value) {
  if (value.length > 1 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  return value;
}

function checkVersion(tag) {
  if (!tag) {
    warn('no --tag given, so the tag was not compared with package.json');
    return;
  }
  const fromTag = String(tag).trim().replace(/^v/i, '');
  if (fromTag !== pkg.version) {
    fail(
      `tag ${tag} does not match package.json version ${pkg.version}. ` +
        'electron-builder would write metadata saying ' +
        `${pkg.version} while GitHub reports ${tag}, and the app compares those ` +
        'two — it would keep offering the same update and never stop.',
    );
  }
}

/* Files in the build output, reachable by their real name and by the safe name
   electron-builder uploads them under. */
function artifactIndex(distDir) {
  const index = new Map();
  for (const entry of fs.readdirSync(distDir)) {
    const full = path.join(distDir, entry);
    let stats;
    try {
      stats = fs.statSync(full);
    } catch {
      continue;
    }
    if (stats.isDirectory()) continue;
    index.set(entry.toLowerCase(), full);
    const safe = entry.replace(/ /g, '-').toLowerCase();
    if (!index.has(safe)) index.set(safe, full);
  }
  return index;
}

/* Every place in the build output that holds a packaged app's Resources
   directory: win-unpacked/, linux-unpacked/, mac-arm64/*.app, mac/*.app. */
function findUnpackedResources(distDir) {
  const found = [];
  for (const entry of fs.readdirSync(distDir)) {
    const full = path.join(distDir, entry);
    let stats;
    try {
      stats = fs.statSync(full);
    } catch {
      continue;
    }
    if (!stats.isDirectory()) continue;

    if (entry.endsWith('unpacked')) {
      const resources = path.join(full, 'resources');
      if (fs.existsSync(resources)) found.push(resources);
      continue;
    }

    if (!entry.startsWith('mac')) continue;
    for (const inner of fs.readdirSync(full)) {
      if (!inner.endsWith('.app')) continue;
      const resources = path.join(full, inner, 'Contents', 'Resources');
      if (fs.existsSync(resources)) found.push(resources);
    }
  }
  return found;
}

/* app-update.yml is read from resourcesPath at check time, so a package without
   it reports "update available" and can never download one. */
function checkPackagedFeed(distDir, platform) {
  const expected = publishTarget();
  if (!expected) {
    warn('package.json build.publish has no github target, so app-update.yml cannot be checked');
    return;
  }

  const resourcesDirs = findUnpackedResources(distDir);
  if (!resourcesDirs.length) {
    const message = `no unpacked app was found in ${distDir}, so app-update.yml could not be checked`;
    if (platform === 'linux') note(`${message} (only the .deb target writes that copy)`);
    else fail(message);
    return;
  }

  for (const resources of resourcesDirs) {
    const feedPath = path.join(resources, 'app-update.yml');
    const where = path.relative(distDir, feedPath) || feedPath;
    if (!fs.existsSync(feedPath)) {
      if (platform === 'linux') {
        warn(
          `${where} is missing; only the .deb target writes that copy, so this is ` +
            'expected when the AppImage is the only Linux target',
        );
      } else {
        fail(
          `${where} is missing, so hasUpdateFeed() is false in this build: the app ` +
            'would show the update and then download nothing.',
        );
      }
      continue;
    }

    const text = fs.readFileSync(feedPath, 'utf8');
    const read = (key) => {
      const match = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(text);
      return (match?.[1] || '').trim().replace(/^['"]|['"]$/g, '');
    };
    for (const key of ['provider', 'owner', 'repo']) {
      if (read(key) !== expected[key]) {
        fail(
          `${where} says ${key} ${read(key) || '(none)'} instead of ${expected[key]} ` +
            '— updates would go to the wrong repository',
        );
      }
    }
  }
}

/* electron-updater's FileWithEmbeddedBlockMapDifferentialDownloader makes one
   range request for the last blockMapSize + 4 bytes of the new AppImage: the
   raw-deflated blockmap, then four big-endian bytes that repeat its length. The
   guard reads the same bytes the updater would, so a size that points at the tail
   of the payload instead is caught here rather than on an install. Returns what
   is wrong, or null when the declared size lands exactly on a real blockmap. */
function embeddedBlockmapProblem(file, blockMapSize) {
  const span = blockMapSize + 4;
  const fileSize = fs.statSync(file).size;
  if (span > fileSize) {
    return `the AppImage is ${fileSize} bytes, so the last ${span} of it cannot be a blockmap`;
  }

  const buffer = Buffer.alloc(span);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, span, fileSize - span);
  } finally {
    fs.closeSync(fd);
  }

  return blockmapTailProblem(buffer, fileSize, blockMapSize);
}

/* The same judgement on bytes from anywhere: the build output on this runner, or
   the upload itself, where --remote fetches them with one range request. */
function blockmapTailProblem(buffer, fileSize, blockMapSize) {
  const span = blockMapSize + 4;
  const trailer = buffer.readUInt32BE(span - 4);
  if (trailer !== blockMapSize) {
    return (
      `the four-byte length before it says ${trailer}, so the blockmap starts at ` +
      `${fileSize - (trailer + 4)}, not ${fileSize - span}`
    );
  }

  let blockmap;
  try {
    blockmap = JSON.parse(zlib.inflateRawSync(buffer.subarray(0, span - 4)).toString());
  } catch (error) {
    return `those bytes are not a deflated blockmap (${error.message})`;
  }

  return blockmapCoverageProblem(blockmap, fileSize - span, 'payload before it');
}

/* Both targets write the same blockmap JSON — one file, a size and a checksum per
   block — and the block sizes must add up to the artifact the map describes. A
   blockmap for a different or older build still looks fine by every other measure,
   so this is the only check that catches it. */
function blockmapCoverageProblem(blockmap, expectedSize, what) {
  const entry = Array.isArray(blockmap?.files) ? blockmap.files[0] : null;
  if (!entry || !Array.isArray(entry.sizes) || !entry.sizes.length) {
    return 'it does not hold a blockmap with a file and its block sizes';
  }
  if (!Array.isArray(entry.checksums) || entry.checksums.length !== entry.sizes.length) {
    return (
      `it lists ${entry.sizes.length} block size(s) and ` +
      `${Array.isArray(entry.checksums) ? entry.checksums.length : 0} checksum(s)`
    );
  }

  const covered = entry.sizes.reduce((total, size) => total + size, 0);
  if (covered !== expectedSize) {
    return `its blockmap covers ${covered} bytes but the ${what} is ${expectedSize}`;
  }
  return null;
}

/* A Windows .exe.blockmap is that JSON, gzipped, covering the whole installer:
   electron-updater gunzips it and asks for the blocks that changed. */
function windowsBlockmapProblem(data, installerSize) {
  let blockmap;
  try {
    blockmap = JSON.parse(zlib.gunzipSync(data).toString());
  } catch (error) {
    return `it is not a gzipped blockmap (${error.message})`;
  }
  return blockmapCoverageProblem(blockmap, installerSize, 'installer');
}

/* The uploaded AppImage, read the way the updater reads it and the way --dist
   reads the build output: GitHub serves byte ranges on release assets, so the last
   blockMapSize + 4 bytes come back in one small request even from a draft. Returns
   what is wrong, or null when the upload's tail is the blockmap its size claims. */
function uploadedBlockmapProblem(slug, asset, fileSize, blockMapSize) {
  const span = blockMapSize + 4;
  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    return 'GitHub does not report its size, so the blockmap cannot be located';
  }
  if (span > fileSize) {
    return `the upload is ${fileSize} bytes, so the last ${span} of it cannot be a blockmap`;
  }

  const start = fileSize - span;
  let buffer;
  try {
    /* A generous cap only in case a host ignores the range: better a clear failure
       than a check that tries to pull a quarter of a gigabyte through execFileSync. */
    buffer = ghApi(
      [
        '-H',
        'Accept: application/octet-stream',
        '-H',
        `Range: bytes=${start}-${fileSize - 1}`,
        `repos/${slug}/releases/assets/${asset.id}`,
      ],
      { encoding: 'buffer', maxBuffer: span + 8 * 1024 * 1024 },
    );
  } catch (error) {
    return `GitHub did not return bytes ${start}-${fileSize - 1} of it (${firstLine(error)})`;
  }

  if (buffer.length !== span) {
    return `GitHub returned ${buffer.length} bytes for that range instead of ${span}`;
  }
  return blockmapTailProblem(buffer, fileSize, blockMapSize);
}

/* Both hashes this guard needs, in one read: sha512 base64 exactly as
   electron-builder writes it into the feeds and the app compares it, and the
   sha256 GitHub reports as an asset's digest. Chunked, so a 284 MB AppImage never
   sits in memory. */
function hashFile(file) {
  const sha512 = crypto.createHash('sha512');
  const sha256 = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let read;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      const chunk = buffer.subarray(0, read);
      sha512.update(chunk);
      sha256.update(chunk);
    }
  } finally {
    fs.closeSync(fd);
  }
  return { sha512: sha512.digest('base64'), sha256: `sha256:${sha256.digest('hex')}` };
}

/* The digests the build jobs recorded, merged across platforms, or null when
   --remote is used on its own. */
function readDigestRecord(dir) {
  const root = path.resolve(ROOT, dir);
  if (!fs.existsSync(root)) return null;
  const merged = {};
  for (const name of fs.readdirSync(root)) {
    if (!/^asset-digests.*\.json$/.test(name)) continue;
    try {
      Object.assign(merged, JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')));
    } catch {
      /* A malformed record is the same as none: the download path still checks. */
    }
  }
  return Object.keys(merged).length ? merged : null;
}

/* An upload streamed straight to disk through gh api — no buffer large enough to
   matter — so a hash of the bytes GitHub actually stored can be read off it. The
   caller removes the directory it returns, whatever happens. */
function fetchUpload(slug, asset) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-guard-asset-'));
  const file = path.join(dir, 'asset');
  let result;
  const fd = fs.openSync(file, 'w');
  try {
    /* The same command ghApi uses: a fake gh here is reached through bash
       too, or this stream would go to the real gh and refuse to run. */
    const { command, argv } = ghCommand([
      'api',
      '-H',
      'Accept: application/octet-stream',
      `repos/${slug}/releases/assets/${asset.id}`,
    ]);
    result = spawnSync(command, argv, {
      stdio: ['ignore', fd, 'pipe'],
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
  } finally {
    fs.closeSync(fd);
  }

  if (result.error) return { dir, problem: `could not be downloaded to hash it (${firstLine(result.error)})` };
  if (result.status !== 0) {
    return { dir, problem: `could not be downloaded to hash it (${firstLine(result.stderr)})` };
  }
  return { dir, file };
}

/* The upload's bytes against the feed's sha512. */
function uploadedSha512Problem(slug, asset, declared) {
  const { dir, file, problem } = fetchUpload(slug, asset);
  try {
    if (problem) return problem;
    const actual = hashFile(file).sha512;
    if (actual === declared) return null;
    return `hashes to ${actual} but its feed declares ${declared}`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* The same for the one asset GitHub may report no digest of its own for: the
   field is nullable, and a .dmg has no feed to fall back on, so the bytes are
   hashed against the sha256 the build recorded rather than the DMG going out
   unverified. */
function uploadedSha256Problem(slug, asset, recorded) {
  const { dir, file, problem } = fetchUpload(slug, asset);
  try {
    if (problem) return problem;
    const actual = hashFile(file).sha256;
    if (actual === recorded) return null;
    return `hashes to ${actual} but the build recorded ${recorded}`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* The uploaded .exe.blockmap, read whole: a few hundred KB, and the only way to
   know it belongs to the installer next to it. */
function uploadedWindowsBlockmapProblem(slug, asset, installerSize) {
  if (!Number.isFinite(installerSize) || installerSize <= 0) {
    return 'GitHub does not report the installer size, so its blockmap cannot be checked';
  }

  let data;
  try {
    data = ghApi(
      ['-H', 'Accept: application/octet-stream', `repos/${slug}/releases/assets/${asset.id}`],
      { encoding: 'buffer' },
    );
  } catch (error) {
    return `GitHub could not return it (${firstLine(error)})`;
  }
  return windowsBlockmapProblem(data, installerSize);
}

function checkDist(distDir, platform, requireBlockmaps) {
  const complain = differentialComplaint(requireBlockmaps);
  const spec = PLATFORMS[platform];
  if (!spec) {
    fail(`--platform ${platform} is not one of ${Object.keys(PLATFORMS).join(', ')}`);
    return;
  }
  if (!fs.existsSync(distDir)) {
    fail(`the build output directory ${distDir} does not exist, so nothing was packaged`);
    return;
  }

  const metadataPath = path.join(distDir, spec.metadata);
  if (!fs.existsSync(metadataPath)) {
    fail(
      `${spec.metadata} was not produced in ${distDir}. electron-updater has no feed ` +
        `to read for ${platform}, so the app would offer an update it cannot fetch.`,
    );
    return;
  }

  const metadata = parseUpdateMetadata(fs.readFileSync(metadataPath, 'utf8'));
  if (metadata.version !== pkg.version) {
    fail(`${spec.metadata} says version ${metadata.version || '(none)'} but package.json says ${pkg.version}`);
  }
  if (!metadata.files.length) {
    fail(`${spec.metadata} lists no files, so an update would have nothing to download`);
  }

  const index = artifactIndex(distDir);
  const listed = [];
  /* What --remote compares GitHub's asset digests with, so the publish job does not
     have to download ~650 MB to ask the same question. */
  const digests = new Map();
  for (const entry of metadata.files) {
    if (!entry.url) {
      fail(`${spec.metadata} has a files entry with no url`);
      continue;
    }
    const name = decodeName(entry.url);
    listed.push(name.toLowerCase());

    if (!entry.sha512 || entry.sha512.length < 80) {
      fail(`${spec.metadata} has no usable sha512 for ${name}, so the download could not be verified`);
    }

    const artifact = index.get(name.toLowerCase());
    if (!artifact) {
      fail(`${spec.metadata} points at ${name}, which this build did not produce`);
      continue;
    }

    if (DIFFERENTIAL && platform === 'win') {
      if (!(Number(entry.size) > 0)) {
        complain(
          `${spec.metadata} has no size for ${name}, and nsis.differentialPackage is on: ` +
            'electron-updater lays the block download out from that size, so every update would ' +
            'fetch the whole installer.',
        );
      }
      const blockmapFile = index.get(`${name.toLowerCase()}.blockmap`);
      if (!blockmapFile) {
        complain(
          `${name} has no .blockmap beside it. nsis.differentialPackage is on, so this build ` +
            'should have written one; without it every update fetches the whole installer.',
        );
      } else {
        const problem = windowsBlockmapProblem(
          fs.readFileSync(blockmapFile),
          fs.statSync(artifact).size,
        );
        if (problem) {
          complain(
            `the .blockmap beside ${name} does not describe it: ${problem}. electron-updater ` +
              'diffs against that map, so every Windows update would fetch the whole installer.',
          );
        }
      }
    }

    /* AppImage differential is the opposite shape: the blockmap travels inside the
       file (raw deflate, then a four-byte length), and latest-linux.yml records only
       its size. electron-updater's FileWithEmbeddedBlockMapDifferentialDownloader
       starts its range request at size - (blockMapSize + 4), which is the whole
       reason the feed needs that number at all. The .deb has no blockmap and never
       gets one, so this only applies to the AppImage entry. */
    if (platform === 'linux' && name.toLowerCase().endsWith('.appimage')) {
      const blockMapSize = Number(entry.blockMapSize);
      if (!(blockMapSize > 0)) {
        complain(
          `${spec.metadata} has no blockMapSize for ${name}, so electron-updater cannot find ` +
            'the blockmap embedded in the AppImage and every Linux update downloads the whole ' +
            'AppImage instead of the changed blocks.',
        );
      } else {
        const problem = embeddedBlockmapProblem(artifact, blockMapSize);
        if (problem) {
          complain(
            `${name} declares blockMapSize ${blockMapSize}, but ${problem}: electron-updater ` +
              'reads its blockmap from exactly those bytes, so every Linux update downloads the ' +
              'whole AppImage instead of the changed blocks.',
          );
        }
      }
    }

    const declared = Number(entry.size);
    const actual = fs.statSync(artifact).size;
    if (Number.isFinite(declared) && declared > 0 && declared !== actual) {
      fail(`${name} is ${actual} bytes on disk but ${spec.metadata} says ${declared}`);
    }

    /* The feed's sha512 against the file it was written for, and the sha256 that
       pins those same bytes for --remote. One read of a local file, no network. */
    if (entry.sha512 && entry.sha512.length >= 80) {
      const hashes = hashFile(artifact);
      if (hashes.sha512 !== entry.sha512) {
        fail(
          `${name} hashes to ${hashes.sha512} but ${spec.metadata} says ${entry.sha512}, so the ` +
            'feed does not describe this file',
        );
      }
      digests.set(decodeName(entry.url), hashes.sha256);
    }
  }

  if (digests.size) {
    const file = path.join(distDir, `${DIGEST_FILE}-${platform}.json`);
    fs.writeFileSync(file, `${JSON.stringify(Object.fromEntries(digests), null, 2)}\n`);
    note(`${file} records ${digests.size} asset digest(s) for --remote`);
  }

  if (spec.installer && !listed.some((name) => name.endsWith(spec.installer))) {
    fail(
      `${spec.metadata} lists no ${spec.installer} for ${platform}, so those ` +
        'installs have nothing to download',
    );
  }

  checkPackagedFeed(distDir, platform);
}

/* The command and the arguments for one gh call. The harness runs this against
   a fake gh, and on Windows a fake gh cannot be a command called `gh`: an
   extensionless script is not an executable there, and the name resolves to the
   real gh.exe. BSP_GH_SHIM names the script instead, spawned through bash,
   which both a Windows runner and a Mac have; unset, gh itself is spawned. */
const GH_SHIM = process.env.BSP_GH_SHIM || '';

function ghCommand(args) {
  return GH_SHIM
    ? { command: 'bash', argv: [GH_SHIM, ...args] }
    : { command: 'gh', argv: args };
}

function ghApi(args, options = {}) {
  const { command, argv } = ghCommand(['api', ...args]);
  return execFileSync(command, argv, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function firstLine(error) {
  const text = String(error?.stderr || error?.message || error).trim();
  return text.split(/\r?\n/)[0] || 'unknown error';
}

/* The draft release is what the app's /releases/latest check will resolve to, so
   the guard reads the release itself rather than trusting the build logs. */
function checkRemote(tag, requireBlockmaps, digestRecord) {
  const complain = differentialComplaint(requireBlockmaps);
  /* Feed text as GitHub serves it, keyed by asset name, so --built can compare
     it with the copy the build wrote. */
  const served = new Map();
  const target = publishTarget();
  if (!target) {
    fail('package.json build.publish has no github target, so the release cannot be looked up');
    return served;
  }
  if (!tag) {
    fail('--remote needs --tag, because the release is looked up by tag');
    return served;
  }

  const slug = `${target.owner}/${target.repo}`;
  let release;
  try {
    release = JSON.parse(
      ghApi([`repos/${slug}/releases/tags/${tag}`], { stdio: ['ignore', 'pipe', 'pipe'] }),
    );
  } catch (error) {
    /* /releases/tags answers only for a published release, and a draft is
       exactly what a tag build leaves behind, so the tag endpoint 404s on the
       one release this guard reads. The list endpoint includes drafts, so the
       same tag is looked for there before anything is called unreadable. */
    try {
      const list = JSON.parse(ghApi([`repos/${slug}/releases?per_page=100`]));
      release = (Array.isArray(list) ? list : []).find((entry) => entry.tag_name === tag);
      if (!release) throw error;
    } catch (fallbackError) {
      fail(`could not read release ${tag} from ${slug}: ${firstLine(fallbackError)}`);
      return served;
    }
  }

  if (release.tag_name !== tag) {
    fail(`GitHub reports the release for ${tag} under tag ${release.tag_name}`);
  }
  if (!String(release.body || '').trim()) {
    fail('the release body is empty, and that body is the notes the update dialog shows');
  }
  if (release.prerelease) {
    warn('the release is marked prerelease, so /releases/latest skips it and no install will see it');
  }

  const assets = new Map((release.assets || []).map((asset) => [String(asset.name), asset]));
  const assetNames = [...assets.keys()].map((name) => name.toLowerCase());

  for (const [platform, spec] of Object.entries(PLATFORMS)) {
    const asset = assets.get(spec.metadata);
    if (spec.publishNever) {
      if (asset) {
        fail(
          `${tag} still carries a ${spec.metadata}. Both macOS jobs write that one filename, ` +
            "each listing only its own arch, so the release keeps whichever finished last; " +
            'nothing reads it, and the publish step removes it.',
        );
      }
      continue;
    }
    if (!asset) {
      fail(`${tag} has no ${spec.metadata}, so ${platform} installs have no update feed`);
      continue;
    }

    let text;
    let metadata;
    try {
      text = ghApi(['-H', 'Accept: application/octet-stream', `repos/${slug}/releases/assets/${asset.id}`]);
      metadata = parseUpdateMetadata(text);
    } catch (error) {
      fail(`${spec.metadata} on ${tag} could not be read: ${firstLine(error)}`);
      continue;
    }

    if (metadata.version !== pkg.version) {
      fail(`${spec.metadata} on ${tag} says version ${metadata.version || '(none)'} but package.json says ${pkg.version}`);
    }
    if (!metadata.files.length) {
      fail(`${spec.metadata} on ${tag} lists no files`);
    }
    served.set(spec.metadata, text);

    const listed = [];
    for (const entry of metadata.files) {
      if (!entry.url) {
        fail(`${spec.metadata} on ${tag} has a files entry with no url`);
        continue;
      }
      const wanted = decodeName(entry.url);
      listed.push(wanted.toLowerCase());

      const uploaded = assets.get(wanted);
      if (!uploaded) {
        fail(
          `${spec.metadata} points at "${wanted}", which is not an asset on ${tag}: ` +
            'electron-updater would build a url that 404s on every install.',
        );
        continue;
      }

      const declared = Number(entry.size);
      if (Number.isFinite(declared) && declared > 0 && uploaded.size !== declared) {
        fail(`${wanted} is ${uploaded.size} bytes on GitHub but ${spec.metadata} says ${declared}, so the upload is incomplete`);
      }

      /* The app verifies this hash before installing, so a file replaced on the
         release is an update that downloads and is then refused. GitHub stores a
         sha256 of what it uploaded; the build job recorded the sha256 of the file
         whose sha512 it put in the feed, so equal digests settle it without moving
         the bytes. No record (a bare --remote) falls back to downloading. */
      if (entry.sha512 && entry.sha512.length >= 80) {
        const recorded = digestRecord ? digestRecord[wanted] : null;
        const stored = String(uploaded.digest || '');
        if (recorded && stored) {
          if (recorded !== stored) {
            fail(
              `${wanted} on ${tag} is not the file this build wrote: GitHub stores ${stored} but ` +
                `the build recorded ${recorded}. An install would download it, fail the sha512 ` +
                'check and refuse the update.',
            );
          } else {
            note(`${wanted} on ${tag} matches the digest this build recorded, so it was not downloaded`);
          }
        } else {
          const problem = uploadedSha512Problem(slug, uploaded, entry.sha512);
          if (problem) {
            fail(
              `${wanted} on ${tag} ${problem}. An install would download it, fail the ` +
                'sha512 check and refuse the update.',
            );
          }
        }
      }

      if (DIFFERENTIAL && platform === 'win') {
        if (!(Number(entry.size) > 0)) {
          complain(
            `${spec.metadata} on ${tag} says no size for ${wanted}, so electron-updater cannot ` +
              'lay out a differential download and every install fetches the whole installer.',
          );
        }
        const blockmapAsset = assets.get(`${wanted}.blockmap`);
        if (!blockmapAsset) {
          complain(
            `${wanted} has no .blockmap on ${tag}, so electron-updater cannot diff against the ` +
              'installed version and every Windows update downloads the whole installer.',
          );
        } else {
          const problem = uploadedWindowsBlockmapProblem(slug, blockmapAsset, Number(uploaded.size));
          if (problem) {
            complain(
              `${wanted}.blockmap on ${tag} does not describe it: ${problem}. electron-updater ` +
                'diffs against that map, so every Windows update would download the whole ' +
                'installer.',
            );
          }
        }
      }

      /* The AppImage carries its blockmap inside the file, so the release needs no
         asset for it — only the size in the feed that says where it starts. Whether
         that number is right is a question about the uploaded bytes, so read them:
         GitHub serves asset ranges, and a tail that does not match is exactly the
         corrupt upload nothing else on the release would reveal. */
      if (platform === 'linux' && wanted.toLowerCase().endsWith('.appimage')) {
        const blockMapSize = Number(entry.blockMapSize);
        if (!(blockMapSize > 0)) {
          complain(
            `${spec.metadata} on ${tag} says no blockMapSize for ${wanted}, so electron-updater ` +
              'cannot find the blockmap embedded in the AppImage and every Linux update ' +
              'downloads the whole AppImage.',
          );
        } else {
          const problem = uploadedBlockmapProblem(slug, uploaded, Number(uploaded.size), blockMapSize);
          if (problem) {
            complain(
              `${wanted} on ${tag} declares blockMapSize ${blockMapSize}, but ${problem}: ` +
                'electron-updater reads its blockmap from exactly those bytes, so every Linux ' +
                'update downloads the whole AppImage instead of the changed blocks.',
            );
          }
        }
      }
    }

    if (spec.installer && !listed.some((name) => name.endsWith(spec.installer))) {
      fail(`${spec.metadata} on ${tag} lists no ${spec.installer} for ${platform}`);
    }
  }

  /* Downloads the app performs itself when it cannot update in place: a .deb
     install, and every Mac (a .dmg per architecture — pickInstallerAsset()
     matches "-arm64." / "-x64." in the name, so a missing one is a missing
     download rather than a fallback). Windows is already covered by the .exe
     in latest.yml. */
  if (!assetNames.some((name) => name.endsWith('.deb'))) {
    fail(`${tag} has no .deb, so a Linux install that cannot update in place has nothing to download`);
  }
  /* The DMGs are the one download with no feed to hold them to: macOS reads
     latest-mac.yml never, and the publish step deletes it. So the build records
     their sha256 next to the feeds and this compares it with GitHub's digest, which
     is the only thing that can say the DMG an install downloads is the one built. */
  const byName = new Map([...assets.values()].map((asset) => [String(asset.name).toLowerCase(), asset]));
  for (const arch of ['arm64', 'x64']) {
    const dmg = assetNames.find((name) => name.endsWith('.dmg') && name.includes(`-${arch}.`));
    if (!dmg) {
      fail(`${tag} has no ${arch} .dmg, so those Macs find no download`);
      continue;
    }
    const problem = dmgDigestProblem(slug, byName.get(dmg), tag, digestRecord);
    if (problem) fail(problem);
  }

  return served;
}

/* A .dmg against the digest its build recorded. With a record in hand a mismatch
   is fatal — that is a replaced download nobody would otherwise catch — and a DMG
   missing from the record is fatal too, because then nothing verifies it. Without
   a record (a bare --remote, e.g. against a release that predates this) there is
   nothing to compare against, and saying so is better than a false pass. */
function dmgDigestProblem(slug, asset, tag, digestRecord) {
  const name = String(asset?.name || '');
  const stored = String(asset?.digest || '');
  const recorded = digestRecord ? digestRecord[name] : null;

  if (recorded && stored) {
    if (recorded === stored) {
      note(`${name} on ${tag} matches the digest this build recorded`);
      return null;
    }
    return (
      `${name} on ${tag} is not the file this build wrote: GitHub stores ${stored} but the ` +
      `build recorded ${recorded}. A Mac install would download it and mount it.`
    );
  }

  if (digestRecord) {
    if (!recorded) {
      return (
        `${name} on ${tag} has no digest in the build's record, so nothing verifies the DMG ` +
        'a Mac downloads.'
      );
    }

    /* GitHub reported no digest of its own for this asset — the field is
       nullable — so the upload is hashed instead of the DMG being called
       unverified: the record still holds it to the bytes this build wrote. */
    const problem = uploadedSha256Problem(slug, asset, recorded);
    if (!problem) {
      note(
        `${name} on ${tag} has no digest of its own on GitHub, so it was downloaded and ` +
        'its bytes are the ones the build recorded',
      );
      return null;
    }
    return (
      `${name} on ${tag} is not the file this build wrote: ${problem}. ` +
      'A Mac install would download it and mount it.'
    );
  }

  note(`${name} on ${tag} has no recorded digest to compare, so it was not verified`);
  return null;
}

/* --remote asks whether the release is publishable; this asks whether the feed
   GitHub serves is the feed this build wrote. An upload over the same filename
   leaves a release that looks complete while serving another build's file
   list, so each kept copy has to match the served asset byte for byte. */
function checkBuiltCopy(builtOption, tag, served) {
  const dir = path.resolve(ROOT, builtOption);
  const names = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((name) => /^latest.*\.ya?ml$/i.test(name))
    : [];
  if (!names.length) {
    fail(`--built ${builtOption} holds no latest*.yml, so the released feeds were not compared with the build`);
    return;
  }

  for (const name of names) {
    const published = served.get(name);
    if (published == null) {
      fail(`${name} was built, but ${tag} does not serve a readable ${name} to compare it with`);
      continue;
    }
    const built = fs.readFileSync(path.join(dir, name), 'utf8').trim().split(/\r?\n/);
    const live = published.trim().split(/\r?\n/);
    const at = built.findIndex((line, index) => line !== live[index]);
    if (at < 0 && built.length === live.length) continue;

    const line = (at < 0 ? Math.min(built.length, live.length) : at) + 1;
    fail(
      `${name} on ${tag} is not the ${name} this build wrote (line ${line}: ` +
        `built "${built[line - 1] ?? '(missing)'}" vs served "${live[line - 1] ?? '(missing)'}"), ` +
        'so whatever an install downloads was not verified against this build.',
    );
  }
}

function report() {
  for (const message of notes) console.log(`note  ${message}`);
  for (const message of warnings) console.log(`warn  ${message}`);
  for (const message of failures) console.error(`FAIL  ${message}`);

  if (failures.length) {
    console.error(`\nUpdater metadata guard: ${failures.length} problem(s) — this release is not publishable.`);
    return 1;
  }
  console.log(`\nUpdater metadata guard: ok${warnings.length ? ` (${warnings.length} warning(s))` : ''}.`);
  return 0;
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`Updater metadata guard: ${error.message}`);
    return 1;
  }

  if (options.help) {
    console.log(
      [
        'Usage: node scripts/verify-release-updater-metadata.cjs --tag vX.Y.Z [--dist <dir> --platform <win|linux|mac>] [--remote]',
        '',
        '  --tag       the release tag being built; compared with package.json version',
        '  --dist      build output directory to check after electron-builder',
        '  --platform  which platform metadata that directory should contain',
        '  --remote    check the uploaded release instead of a local directory',
        '  --built     directory of the latest*.yml copies the build jobs kept, plus the',
        '              asset digests they recorded; each feed must match what --remote',
        '              serves, and the digests let --remote check uploads without',
        '              downloading them',
        '  --require-blockmaps  fail, not warn, when a Windows build or release lacks the',
        '              installer size or its .blockmap, or an AppImage entry lacks the',
        '              blockMapSize of the blockmap embedded in it',
      ].join('\n'),
    );
    return 0;
  }

  checkVersion(options.tag);
  if (options.dist) checkDist(path.resolve(ROOT, options.dist), options.platform, options.requireBlockmaps);
  const served = options.remote
    ? checkRemote(options.tag, options.requireBlockmaps, options.built ? readDigestRecord(options.built) : null)
    : null;
  if (options.built) {
    if (!served) fail('--built compares the released feeds with the build, so it needs --remote');
    else checkBuiltCopy(options.built, options.tag, served);
  }

  return report();
}

process.exitCode = main(process.argv.slice(2));
