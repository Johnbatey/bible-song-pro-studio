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

/* The size of the blockmap embedded in an AppImage. Real builds record a few
   hundred KB there; only the number's presence and shape matter to the guard. */
const BLOCKMAP_SIZE = 1024;

/* 88 characters of base64, the length electron-builder writes. */
const SHA = crypto.createHash('sha512').update(`${PRODUCT} ${VERSION} fixture`).digest('base64');

/* The feed each platform has, and the name macOS must not have. */
const FEEDS = { win: 'latest.yml', linux: 'latest-linux.yml', mac: 'latest-mac.yml' };

/* What each feed lists. An NSIS entry has no size — that is how real Windows
   builds look. The AppImage entry has a blockMapSize and the .deb entry cannot:
   the AppImage embeds its blockmap in the file, a .deb is downloaded whole. */
const FILES = {
  win: [{ suffix: 'win-x64.exe', size: SIZE }],
  linux: [
    { suffix: 'linux-x86_64.AppImage', size: SIZE, blockMapSize: BLOCKMAP_SIZE },
    { suffix: 'linux-amd64.deb', size: SIZE },
  ],
  mac: [{ suffix: 'mac-arm64.dmg', size: SIZE }],
};

const RESOURCES = {
  win: path.join('win-unpacked', 'resources'),
  linux: path.join('linux-unpacked', 'resources'),
  mac: path.join('mac-arm64', `${PRODUCT}.app`, 'Contents', 'Resources'),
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
const produced = (platform) => {
  const artifacts = FILES[platform].map((file) => onDisk(file.suffix));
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

module.exports = {
  ROOT,
  TAG,
  PUBLISH,
  SIZE,
  BLOCKMAP_SIZE,
  FEEDS,
  FILES,
  RESOURCES,
  FEED,
  DIFFERENTIAL,
  produced,
  onDisk,
  safeName,
  metadata,
  text,
  sparse,
};
