/* Shared fixtures for the updater metadata guard.
 *
 * scripts/verify-release-guard.cjs pins the guard's verdicts across fixture
 * shapes. scripts/make-release-guard-fixture.cjs writes one fixture build for
 * the dry-run workflow, which runs the guard's real command lines against it on
 * Windows and Linux. Both need the same facts about what electron-builder
 * writes, and those facts belong in package.json, not in a second copy:
 *
 *   - the artifact is "<productName>-<version>-<os>-<arch>.<ext>" on disk, and
 *     the same name with spaces replaced by dashes in the metadata url, because
 *     GitHub refuses spaces in asset names;
 *   - app-update.yml names build.publish's owner and repo;
 *   - latest.yml (NSIS) has no size, latest-linux.yml lists the AppImage and the
 *     .deb, and latest-mac.yml lists the .dmg — the DMG target writes that feed,
 *     zip target or not, and the release pipeline deletes it before publishing;
 *   - app-update.yml sits in win-unpacked/resources and linux-unpacked/resources,
 *     and inside the .app bundle on macOS.
 *
 * Dependency-free on purpose: this runs on every runner in the release matrix,
 * where a YAML library or a build would be an extra way to fail.
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const VERSION = pkg.version;
const TAG = `v${VERSION}`;
const PRODUCT = pkg.build.productName;

/* The guard reads owner/repo from here too, so the workflow never carries a
   second copy of the publish target. */
const PUBLISH = (pkg.build.publish || []).find((entry) => entry && entry.provider === 'github');
if (!PUBLISH) throw new Error('package.json build.publish has no github target');

/* Sizes only have to be plausible: the guard compares a declared size with the
   bytes on disk and never hashes or downloads them, and the fixture files are
   sparse, so a few KB proves exactly what a 280 MB AppImage would. */
const SIZE = 4096;

/* An AppImage as electron-builder writes one: the payload, then the raw-deflated
   blockmap, then four big-endian bytes repeating the blob's length. The guard
   reads the last blockMapSize + 4 bytes and inflates them, so the fixture has to
   carry the real tail rather than a number the guard would have to trust. */
const buildAppImage = (payloadSize = SIZE - 1024) => {
  const blockmap = {
    version: '2',
    files: [{ name: 'file', offset: 0, checksums: ['0'.repeat(24)], sizes: [payloadSize] }],
  };
  const blob = zlib.deflateRawSync(Buffer.from(JSON.stringify(blockmap)));
  const trailer = Buffer.alloc(4);
  trailer.writeUInt32BE(blob.length, 0);
  const buffer = Buffer.concat([Buffer.alloc(payloadSize), blob, trailer]);
  return { buffer, size: buffer.length, blockMapSize: blob.length };
};

const APPIMAGE = buildAppImage();

/* The Windows .exe.blockmap: the same blockmap JSON, gzipped, covering the whole
   installer. The guard gunzips it and checks the block sizes add up, so a sparse
   placeholder would fail every Windows fixture rather than stand in for one. */
const windowsBlockmap = (coveredSize = SIZE) =>
  zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        version: '2',
        files: [{ name: 'file', offset: 0, checksums: ['0'.repeat(24)], sizes: [coveredSize] }],
      }),
    ),
  );

const WINDOWS_BLOCKMAP = windowsBlockmap(SIZE);

/* 88 characters of base64, the length electron-builder writes. */
const SHA = crypto.createHash('sha512').update(`${PRODUCT} ${VERSION} fixture`).digest('base64');

const sha512 = (buffer) => crypto.createHash('sha512').update(buffer).digest('base64');

/* GitHub's asset digest format, which is what --remote compares against. */
const sha256 = (buffer) => `sha256:${crypto.createHash('sha256').update(buffer).digest('hex')}`;

/* What every sparse artifact holds, so a feed can declare the hash of the bytes an
   upload really has: --remote downloads each one and compares. */
const ZEROS = Buffer.alloc(SIZE);

/* The feed each platform has, and the name macOS must not have. */
const FEEDS = { win: 'latest.yml', linux: 'latest-linux.yml', mac: 'latest-mac.yml' };

/* macOS writes one latest-mac.yml per arch, listing only that arch's DMG, and both
   jobs use that one filename — which is why release.yml deletes the feed before it
   checks a release. The publish guard still wants a DMG for each arch, so a fixture
   has to be writable for a chosen one; arm64 is what the other callers get. */
const macFixture = (arch) => ({
  files: [{ suffix: `mac-${arch}.dmg`, size: SIZE, sha: sha512(ZEROS) }],
  resources: path.join(`mac-${arch}`, `${PRODUCT}.app`, 'Contents', 'Resources'),
});

/* What each feed lists. An NSIS entry has no size — that is how real Windows
   builds look. The AppImage entry has a blockMapSize and the .deb entry cannot:
   the AppImage embeds its blockmap in the file, a .deb is downloaded whole. */
const FILES = {
  win: [{ suffix: 'win-x64.exe', size: SIZE, sha: sha512(ZEROS) }],
  linux: [
    {
      suffix: 'linux-x86_64.AppImage',
      size: APPIMAGE.size,
      blockMapSize: APPIMAGE.blockMapSize,
      sha: sha512(APPIMAGE.buffer),
    },
    { suffix: 'linux-amd64.deb', size: SIZE, sha: sha512(ZEROS) },
  ],
  mac: macFixture('arm64').files,
};

const RESOURCES = {
  win: path.join('win-unpacked', 'resources'),
  linux: path.join('linux-unpacked', 'resources'),
  mac: macFixture('arm64').resources,
};

const FEED =
  `provider: github\nowner: ${PUBLISH.owner}\nrepo: ${PUBLISH.repo}\n` +
  'updaterCacheDirName: bible-song-pro-studio-updater\n';

/* nsis.differentialPackage makes the NSIS target write <installer>.blockmap beside
   the installer and a size into latest.yml (NsisTarget.createBlockmap); both are
   what electron-updater diffs against. */
const DIFFERENTIAL = pkg.build?.nsis?.differentialPackage !== false;

/* Every file a platform's build leaves behind: the artifacts its feed lists, and
   on Windows the blockmaps that go with them. Linux gets no .blockmap: an
   AppImage carries its own inside the file (ArchiveTarget appends it, a .deb has
   none), which is why the feed records a size instead of naming an asset. */
const produced = (platform, files = FILES[platform]) => {
  const artifacts = files.map((file) => onDisk(file.suffix));
  if (platform !== 'win' || !DIFFERENTIAL) return artifacts;
  return [...artifacts, ...artifacts.map((name) => `${name}.blockmap`)];
};

const onDisk = (suffix) => `${PRODUCT}-${VERSION}-${suffix}`;
const safeName = (suffix) => onDisk(suffix).replace(/ /g, '-');

/* entries are { suffix, size?, blockMapSize?, sha? }; leaving size out is how
   Windows looks, and leaving blockMapSize off an AppImage is how a build that
   never embedded a blockmap looks. */
const metadata = (entries) =>
  `version: ${VERSION}\nfiles:\n` +
  entries
    .map((entry) => {
      const lines = [`  - url: ${safeName(entry.suffix)}`, `    sha512: ${entry.sha || SHA}`];
      if (entry.size != null) lines.push(`    size: ${entry.size}`);
      if (entry.blockMapSize != null) lines.push(`    blockMapSize: ${entry.blockMapSize}`);
      return lines.join('\n');
    })
    .join('\n') +
  `\npath: ${safeName(entries[0].suffix)}\nsha512: ${SHA}\n` +
  "releaseDate: '2026-12-03T00:00:00.000Z'\n";

const text = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

const sparse = (file, size) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  fs.ftruncateSync(fd, size);
  fs.closeSync(fd);
};

/* Writes the artifacts a platform's feed lists. Everything is sparse except the
   AppImage, which gets its embedded blockmap and length trailer so the guard can
   read the bytes its blockMapSize points at. */
const writeArtifacts = (dir, platform, files = FILES[platform]) => {
  for (const name of produced(platform, files)) {
    if (name.endsWith('.AppImage')) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), APPIMAGE.buffer);
    } else if (name.endsWith('.blockmap')) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), WINDOWS_BLOCKMAP);
    } else {
      sparse(path.join(dir, name), SIZE);
    }
  }
};

module.exports = {
  ROOT,
  TAG,
  PUBLISH,
  SIZE,
  APPIMAGE,
  ZEROS,
  sha256,
  sha512,
  windowsBlockmap,
  FEEDS,
  FILES,
  RESOURCES,
  macFixture,
  FEED,
  DIFFERENTIAL,
  produced,
  onDisk,
  safeName,
  metadata,
  text,
  sparse,
  writeArtifacts,
};
