/* =========================================================================
   verify-release-guard — the updater metadata guard's own contract
   -------------------------------------------------------------------------
   scripts/verify-release-updater-metadata.cjs decides whether a tag build may
   publish, so a false failure there blocks every release and a missed failure
   ships an app that can never update itself. This pins its verdicts against the
   shapes real builds write:

     - an NSIS latest.yml carries url and sha512 and NO size (this repository's
       v3.4.0 release), so a missing size must pass. It used to fail, which
       would have blocked every Windows tag;
     - latest-linux.yml lists the AppImage and the .deb, and only the .deb
       target writes app-update.yml into linux-unpacked, so an AppImage-only
       build must warn rather than fail.

   Fixtures are generated from package.json (version, product name, publish
   target), so a version bump cannot break them and nothing needs a prior
   build. The guard runs as a child process because its exit code is what the
   workflow reads.

   Usage: node scripts/verify-release-guard.cjs
   ========================================================================= */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const GUARD = path.join(__dirname, 'verify-release-updater-metadata.cjs');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const TAG = `v${VERSION}`;
const PRODUCT = pkg.build.productName;

const publish = (pkg.build.publish || []).find((entry) => entry && entry.provider === 'github');
if (!publish) throw new Error('package.json build.publish has no github target');
const FEED =
  `owner: ${publish.owner}\nrepo: ${publish.repo}\nprovider: github\n` +
  'updaterCacheDirName: bible-song-pro-studio-updater\n';

/* 88 characters, what electron-builder writes (base64 sha512). */
const SHA = crypto.createHash('sha512').update('bible song pro studio').digest('base64');

/* Any value works: the guard compares a declared size with the bytes on disk,
   never hashes them. */
const SIZE = 4096;

/* electron-builder's artifactName is "<productName>-<version>-<os>-<arch>.<ext>",
   with spaces on disk and spaces replaced by dashes in the metadata url. */
const onDisk = (suffix) => `${PRODUCT}-${VERSION}-${suffix}`;
const safeName = (suffix) => onDisk(suffix).replace(/ /g, '-');

/* entries are { suffix, size?, sha? }; leaving size out is how Windows looks. */
const metadata = (entries) =>
  `version: ${VERSION}\nfiles:\n` +
  entries
    .map((entry) => {
      const lines = [`  - url: ${safeName(entry.suffix)}`, `    sha512: ${entry.sha || SHA}`];
      if (entry.size != null) lines.push(`    size: ${entry.size}`);
      return lines.join('\n');
    })
    .join('\n') +
  `\npath: ${safeName(entries[0].suffix)}\nsha512: ${SHA}\n` +
  "releaseDate: '2026-12-03T00:00:00.000Z'\n";

/* The real per-platform file lists: the .deb target adds its own entry to
   latest-linux.yml, and macOS metadata lists the zip. */
const WIN = [{ suffix: 'win-x64.exe' }];
const LINUX = [
  { suffix: 'linux-x86_64.AppImage', size: SIZE },
  { suffix: 'linux-amd64.deb', size: SIZE },
];
const MAC = [{ suffix: 'mac-arm64.zip', size: SIZE }];

const sparse = (file, size) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  fs.ftruncateSync(fd, size);
  fs.closeSync(fd);
};

const text = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

/* --- fixtures ------------------------------------------------------------ */
const buildFixtures = (tmp) => {
  const win = path.join(tmp, 'win');
  text(path.join(win, 'latest.yml'), metadata(WIN));
  text(path.join(win, 'win-unpacked/resources/app-update.yml'), FEED);
  sparse(path.join(win, onDisk('win-x64.exe')), SIZE);

  const linux = path.join(tmp, 'linux');
  text(path.join(linux, 'latest-linux.yml'), metadata(LINUX));
  text(path.join(linux, 'linux-unpacked/resources/app-update.yml'), FEED);
  sparse(path.join(linux, onDisk('linux-x86_64.AppImage')), SIZE);
  sparse(path.join(linux, onDisk('linux-amd64.deb')), SIZE);

  const mac = path.join(tmp, 'mac');
  text(path.join(mac, 'latest-mac.yml'), metadata(MAC));
  text(path.join(mac, `mac-arm64/${PRODUCT}.app/Contents/Resources/app-update.yml`), FEED);
  sparse(path.join(mac, onDisk('mac-arm64.zip')), SIZE);

  const copy = (from, name) => {
    const to = path.join(tmp, name);
    fs.cpSync(from, to, { recursive: true });
    return to;
  };

  const winNoMetadata = copy(win, 'win-no-metadata');
  fs.rmSync(path.join(winNoMetadata, 'latest.yml'));

  const winBadSize = copy(win, 'win-bad-size');
  text(path.join(winBadSize, 'latest.yml'), metadata([{ suffix: 'win-x64.exe', size: SIZE - 1 }]));

  const winBadUrl = copy(win, 'win-bad-url');
  text(path.join(winBadUrl, 'latest.yml'), metadata([{ suffix: 'win-arm64.exe' }]));

  const winNoFeed = copy(win, 'win-no-feed');
  fs.rmSync(path.join(winNoFeed, 'win-unpacked/resources/app-update.yml'));

  const winWrongOwner = copy(win, 'win-wrong-owner');
  text(path.join(winWrongOwner, 'win-unpacked/resources/app-update.yml'), FEED.replace(publish.owner, 'someone-else'));

  const winNoUnpacked = copy(win, 'win-no-unpacked');
  fs.rmSync(path.join(winNoUnpacked, 'win-unpacked'), { recursive: true });

  /* An AppImage-only Linux build. There is no .deb target, so nothing adds a
     .deb entry to the metadata and nothing writes app-update.yml into
     linux-unpacked — the AppImage carries its own copy inside its squashfs. */
  const linuxAppImageOnly = copy(linux, 'linux-appimage-only');
  text(path.join(linuxAppImageOnly, 'latest-linux.yml'), metadata([LINUX[0]]));
  fs.rmSync(path.join(linuxAppImageOnly, onDisk('linux-amd64.deb')));
  fs.rmSync(path.join(linuxAppImageOnly, 'linux-unpacked/resources/app-update.yml'));

  const linuxBadSha = copy(linux, 'linux-bad-sha');
  text(path.join(linuxBadSha, 'latest-linux.yml'), metadata([{ ...LINUX[0], sha: 'abc' }, LINUX[1]]));

  return { win, linux, mac, winNoMetadata, winBadSize, winBadUrl, winNoFeed, winWrongOwner, winNoUnpacked, linuxAppImageOnly, linuxBadSha };
};

/* --- fake GitHub, so the --remote path is exercised without a release ----- */
const buildFakeGh = (tmp) => {
  const assets = path.join(tmp, 'remote/assets');
  text(path.join(assets, '1.yml'), metadata(WIN));
  text(path.join(assets, '2.yml'), metadata(LINUX));
  text(path.join(assets, '3.yml'), metadata(MAC));

  const released = [
    { name: 'latest.yml', id: 1 },
    { name: 'latest-linux.yml', id: 2 },
    { name: 'latest-mac.yml', id: 3 },
    { name: safeName('win-x64.exe'), size: SIZE },
    { name: safeName('linux-x86_64.AppImage'), size: SIZE },
    { name: safeName('linux-amd64.deb'), size: SIZE },
    { name: safeName('mac-arm64.zip'), size: SIZE },
    { name: safeName('mac-arm64.dmg'), size: SIZE },
    { name: safeName('mac-x64.dmg'), size: SIZE },
  ];

  const release = (list) =>
    JSON.stringify({ tag_name: TAG, body: '## What changed\n- things', prerelease: false, assets: list });

  text(path.join(tmp, 'remote/good.json'), release(released));
  text(
    path.join(tmp, 'remote/no-mac-metadata.json'),
    release(released.filter((asset) => asset.name !== 'latest-mac.yml')),
  );
  text(
    path.join(tmp, 'remote/missing-installer.json'),
    release(released.filter((asset) => asset.name !== safeName('win-x64.exe'))),
  );

  text(
    path.join(tmp, 'bin/gh'),
    [
      '#!/bin/bash',
      'args="$*"',
      'case "$args" in',
      `  *releases/assets/1*) cat "${assets}/1.yml" ;;`,
      `  *releases/assets/2*) cat "${assets}/2.yml" ;;`,
      `  *releases/assets/3*) cat "${assets}/3.yml" ;;`,
      `  *releases/tags/*) cat "\${BSP_RELEASE_JSON}" ;;`,
      '  *) echo "fake gh: unexpected arguments: $args" >&2; exit 1 ;;',
      'esac',
      '',
    ].join('\n'),
  );
  fs.chmodSync(path.join(tmp, 'bin/gh'), 0o755);

  return {
    good: path.join(tmp, 'remote/good.json'),
    noMacMetadata: path.join(tmp, 'remote/no-mac-metadata.json'),
    missingInstaller: path.join(tmp, 'remote/missing-installer.json'),
    bin: path.join(tmp, 'bin'),
  };
};

/* --- cases --------------------------------------------------------------- */
function runCase(testCase, remote) {
  const env = { ...process.env };
  if (remote && testCase.release) {
    env.PATH = `${remote.bin}${path.delimiter}${process.env.PATH}`;
    env.BSP_RELEASE_JSON = testCase.release;
  }
  const result = spawnSync(process.execPath, [GUARD, ...testCase.args], { encoding: 'utf8', env });
  const complaints = `${result.stdout || ''}${result.stderr || ''}`
    .split('\n')
    .filter((line) => /^FAIL /.test(line))
    .map((line) => line.trim());

  return {
    passed: result.status === testCase.exit && (testCase.exit !== 0 || complaints.length === 0),
    detail: complaints.length ? complaints.join('\n        ') : `exit ${result.status}, want ${testCase.exit}`,
  };
}

function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-release-guard-'));
  try {
    const fixtures = buildFixtures(tmp);
    const remote = process.platform === 'win32' ? null : buildFakeGh(tmp);
    const dist = (dir, platform) => ['--tag', TAG, '--dist', dir, '--platform', platform];

    const cases = [
      { name: 'macOS build output with its zip and feed', args: dist(fixtures.mac, 'mac'), exit: 0 },
      /* The regression this script exists for: an NSIS latest.yml has no size. */
      { name: 'Windows metadata without a size (NSIS)', args: dist(fixtures.win, 'win'), exit: 0 },
      { name: 'Windows build without latest.yml', args: dist(fixtures.winNoMetadata, 'win'), exit: 1 },
      { name: 'Windows size that disagrees with the file', args: dist(fixtures.winBadSize, 'win'), exit: 1 },
      { name: 'Windows metadata naming an installer that was not built', args: dist(fixtures.winBadUrl, 'win'), exit: 1 },
      { name: 'Windows app-update.yml naming another repository', args: dist(fixtures.winWrongOwner, 'win'), exit: 1 },
      { name: 'Windows build without app-update.yml', args: dist(fixtures.winNoFeed, 'win'), exit: 1 },
      { name: 'Windows build with no unpacked app to read', args: dist(fixtures.winNoUnpacked, 'win'), exit: 1 },
      { name: 'Linux metadata listing AppImage and .deb', args: dist(fixtures.linux, 'linux'), exit: 0 },
      { name: 'Linux AppImage-only build, no unpacked feed', args: dist(fixtures.linuxAppImageOnly, 'linux'), exit: 0 },
      { name: 'Linux metadata with an unusable sha512', args: dist(fixtures.linuxBadSha, 'linux'), exit: 1 },
      { name: 'tag that disagrees with package.json', args: ['--tag', 'v0.0.1', '--dist', fixtures.win, '--platform', 'win'], exit: 1 },
    ];

    if (remote) {
      cases.push(
        { name: 'remote release consistent with its metadata', args: ['--tag', TAG, '--remote'], exit: 0, release: remote.good },
        { name: 'remote release missing latest-mac.yml', args: ['--tag', TAG, '--remote'], exit: 1, release: remote.noMacMetadata },
        { name: 'remote release missing the installer its metadata names', args: ['--tag', TAG, '--remote'], exit: 1, release: remote.missingInstaller },
      );
    } else {
      console.log('note  remote cases skipped: the fake gh shim is a POSIX script');
    }

    const failures = [];
    for (const testCase of cases) {
      const { passed, detail } = runCase(testCase, remote);
      console.log(`${passed ? 'ok  ' : 'FAIL'}  ${testCase.name}`);
      if (!passed) failures.push(`${testCase.name}\n        ${detail}`);
    }

    if (failures.length) {
      throw new Error(`Release guard verdict drift:\n    ${failures.join('\n    ')}`);
    }

    console.log(
      `\nRelease guard verified: ${cases.length} cases — a Windows metadata file without a size passes, ` +
        'and missing feeds, bad sha512, unknown installers, a wrong owner and version drift fail.',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error.message || error);
  process.exitCode = 1;
}
