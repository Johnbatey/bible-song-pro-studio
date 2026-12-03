/* =========================================================================
   verify-release-guard — the updater metadata guard's own contract
   -------------------------------------------------------------------------
   scripts/verify-release-updater-metadata.cjs decides whether a tag build may
   publish, so a false failure there blocks every release and a missed failure
   ships an app that can never update itself. This pins its verdicts against
   metadata shapes taken from this repository's real published release:

     - an NSIS latest.yml writes NO size for the file (v3.4.0's), so a missing
       size must pass. It used to fail, which would have blocked every Windows
       tag;
     - latest-linux.yml lists the AppImage and the .deb, and only the .deb
       target writes app-update.yml into linux-unpacked — an AppImage-only
       build must warn, not fail.

   Every fixture is generated here from package.json (version, product name and
   publish target), so a version bump cannot break the test, and nothing needs
   a prior build. The guard runs as a child process because its exit code is
   what the workflow reads.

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
  `owner: ${publish.owner}\n` +
  `repo: ${publish.repo}\n` +
  'provider: github\n' +
  'updaterCacheDirName: bible-song-pro-studio-updater\n';

/* 88 characters, the length electron-builder writes (base64 sha512). */
const SHA = crypto.createHash('sha512').update('bible song pro studio').digest('base64');

/* electron-builder's artifactName is "<productName>-<version>-<os>-<arch>.<ext>",
   with spaces on disk and spaces replaced by dashes in the metadata url. */
const onDisk = (suffix) => `${PRODUCT}-${VERSION}-${suffix}`;
const safeName = (suffix) => onDisk(suffix).replace(/ /g, '-');

const SIZES = { exe: 123456, appimage: 284243161, deb: 164570006, zip: 987654 };

const filesYaml = (entries) =>
  entries
    .map((entry) => {
      const lines = [`  - url: ${safeName(entry.suffix)}`, `    sha512: ${entry.sha || SHA}`];
      if (entry.size != null) lines.push(`    size: ${entry.size}`);
      return lines.join('\n');
    })
    .join('\n');

/* Real shapes: Windows carries url + sha512 only; Linux and macOS carry sizes. */
const winMetadata = () =>
  `version: ${VERSION}\nfiles:\n${filesYaml([{ suffix: 'win-x64.exe' }])}\n` +
  `path: ${safeName('win-x64.exe')}\nsha512: ${SHA}\nreleaseDate: '2026-12-03T00:00:00.000Z'\n`;

const linuxMetadata = (withDeb = true) => {
  const entries = [{ suffix: 'linux-x86_64.AppImage', size: SIZES.appimage }];
  if (withDeb) entries.push({ suffix: 'linux-amd64.deb', size: SIZES.deb });
  return (
    `version: ${VERSION}\nfiles:\n${filesYaml(entries)}\n` +
    `path: ${safeName('linux-x86_64.AppImage')}\nsha512: ${SHA}\nreleaseDate: '2026-12-03T00:00:00.000Z'\n`
  );
};

const macMetadata = () =>
  `version: ${VERSION}\nfiles:\n${filesYaml([{ suffix: 'mac-arm64.zip', size: SIZES.zip }])}\n` +
  `path: ${safeName('mac-arm64.zip')}\nsha512: ${SHA}\nreleaseDate: '2026-12-03T00:00:00.000Z'\n`;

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
  text(path.join(win, 'latest.yml'), winMetadata());
  text(path.join(win, 'win-unpacked/resources/app-update.yml'), FEED);
  sparse(path.join(win, onDisk('win-x64.exe')), SIZES.exe);

  const linux = path.join(tmp, 'linux');
  text(path.join(linux, 'latest-linux.yml'), linuxMetadata());
  text(path.join(linux, 'linux-unpacked/resources/app-update.yml'), FEED);
  sparse(path.join(linux, onDisk('linux-x86_64.AppImage')), SIZES.appimage);
  sparse(path.join(linux, onDisk('linux-amd64.deb')), SIZES.deb);

  const mac = path.join(tmp, 'mac');
  text(path.join(mac, 'latest-mac.yml'), macMetadata());
  text(path.join(mac, `mac-arm64/${PRODUCT}.app/Contents/Resources/app-update.yml`), FEED);
  sparse(path.join(mac, onDisk('mac-arm64.zip')), SIZES.zip);

  const copy = (from, name) => {
    const to = path.join(tmp, name);
    fs.cpSync(from, to, { recursive: true });
    return to;
  };

  /* A build whose latest.yml is absent, one whose claimed size is wrong, one
     naming an installer it did not produce, and two whose app-update.yml is
     missing or points at another repository. */
  const winNoMetadata = copy(win, 'win-no-metadata');
  fs.rmSync(path.join(winNoMetadata, 'latest.yml'));

  const winBadSize = copy(win, 'win-bad-size');
  text(path.join(winBadSize, 'latest.yml'), winMetadata().replace(`sha512: ${SHA}\npath:`, `sha512: ${SHA}\n    size: 99\npath:`));

  const winBadUrl = copy(win, 'win-bad-url');
  text(path.join(winBadUrl, 'latest.yml'), winMetadata().replace('win-x64.exe', 'win-arm64.exe'));

  const winNoFeed = copy(win, 'win-no-feed');
  fs.rmSync(path.join(winNoFeed, 'win-unpacked/resources/app-update.yml'));

  const winWrongOwner = copy(win, 'win-wrong-owner');
  text(path.join(winWrongOwner, 'win-unpacked/resources/app-update.yml'), FEED.replace(publish.owner, 'someone-else'));

  const winNoUnpacked = copy(win, 'win-no-unpacked');
  fs.rmSync(path.join(winNoUnpacked, 'win-unpacked'), { recursive: true });

  /* An AppImage-only Linux build: no .deb entry in the metadata, and no
     app-update.yml under linux-unpacked, because only the .deb target writes
     that copy. The AppImage carries its own, inside its squashfs. */
  const linuxAppImageOnly = copy(linux, 'linux-appimage-only');
  text(path.join(linuxAppImageOnly, 'latest-linux.yml'), linuxMetadata(false));
  fs.rmSync(path.join(linuxAppImageOnly, 'linux-unpacked'), { recursive: true });
  fs.rmSync(path.join(linuxAppImageOnly, onDisk('linux-amd64.deb')));

  const linuxNoFeed = copy(linux, 'linux-no-feed');
  fs.rmSync(path.join(linuxNoFeed, 'linux-unpacked/resources/app-update.yml'));

  const linuxBadSha = copy(linux, 'linux-bad-sha');
  text(path.join(linuxBadSha, 'latest-linux.yml'), linuxMetadata().replace(`sha512: ${SHA}\n    size: ${SIZES.appimage}`, `sha512: abc\n    size: ${SIZES.appimage}`));

  return { win, linux, mac, winNoMetadata, winBadSize, winBadUrl, winNoFeed, winWrongOwner, winNoUnpacked, linuxAppImageOnly, linuxNoFeed, linuxBadSha };
};

/* --- fake GitHub, so the --remote path is exercised without a release ----- */
const buildFakeGh = (tmp, fixtures) => {
  const assets = path.join(tmp, 'remote/assets');
  text(path.join(assets, '1.yml'), winMetadata());
  text(path.join(assets, '2.yml'), linuxMetadata());
  text(path.join(assets, '3.yml'), macMetadata());

  const released = [
    { name: 'latest.yml', id: 1, size: 512 },
    { name: 'latest-linux.yml', id: 2, size: 640 },
    { name: 'latest-mac.yml', id: 3, size: 480 },
    { name: safeName('win-x64.exe'), size: SIZES.exe },
    { name: safeName('linux-x86_64.AppImage'), size: SIZES.appimage },
    { name: safeName('linux-amd64.deb'), size: SIZES.deb },
    { name: safeName('mac-arm64.zip'), size: SIZES.zip },
    { name: safeName('mac-arm64.dmg'), size: 4096 },
    { name: safeName('mac-x64.dmg'), size: 4096 },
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
    linux: fixtures.linux,
  };
};

/* --- cases --------------------------------------------------------------- */
function runCase(testCase, fakeGh) {
  const env = { ...process.env };
  if (fakeGh && testCase.release) {
    env.PATH = `${fakeGh.bin}${path.delimiter}${process.env.PATH}`;
    env.BSP_RELEASE_JSON = testCase.release;
  }
  const result = spawnSync(process.execPath, [GUARD, ...testCase.args], { encoding: 'utf8', env });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  const complaints = output
    .split('\n')
    .filter((line) => /^FAIL /.test(line))
    .map((line) => line.trim());

  return {
    passed:
      result.status === testCase.exit &&
      (testCase.exit !== 0 || complaints.length === 0),
    detail: complaints.length ? complaints.join('\n        ') : `exit ${result.status}, want ${testCase.exit}`,
  };
}

function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-release-guard-'));
  try {
    const fixtures = buildFixtures(tmp);
    const fakeGh = process.platform === 'win32' ? null : buildFakeGh(tmp, fixtures);

    const cases = [
      { name: 'macOS build output with its zip and feed', args: ['--tag', TAG, '--dist', fixtures.mac, '--platform', 'mac'], exit: 0 },
      /* The regression this script exists for: an NSIS latest.yml has no size. */
      { name: 'Windows metadata without a size (NSIS)', args: ['--tag', TAG, '--dist', fixtures.win, '--platform', 'win'], exit: 0 },
      { name: 'Windows build without latest.yml', args: ['--tag', TAG, '--dist', fixtures.winNoMetadata, '--platform', 'win'], exit: 1 },
      { name: 'Windows size that disagrees with the file', args: ['--tag', TAG, '--dist', fixtures.winBadSize, '--platform', 'win'], exit: 1 },
      { name: 'Windows metadata naming an installer that was not built', args: ['--tag', TAG, '--dist', fixtures.winBadUrl, '--platform', 'win'], exit: 1 },
      { name: 'Windows app-update.yml naming another repository', args: ['--tag', TAG, '--dist', fixtures.winWrongOwner, '--platform', 'win'], exit: 1 },
      { name: 'Windows build without app-update.yml', args: ['--tag', TAG, '--dist', fixtures.winNoFeed, '--platform', 'win'], exit: 1 },
      { name: 'Windows build with no unpacked app to read', args: ['--tag', TAG, '--dist', fixtures.winNoUnpacked, '--platform', 'win'], exit: 1 },
      { name: 'Linux metadata listing AppImage and .deb', args: ['--tag', TAG, '--dist', fixtures.linux, '--platform', 'linux'], exit: 0 },
      { name: 'Linux AppImage-only build, no unpacked feed', args: ['--tag', TAG, '--dist', fixtures.linuxAppImageOnly, '--platform', 'linux'], exit: 0 },
      { name: 'Linux build whose unpacked copy lost app-update.yml', args: ['--tag', TAG, '--dist', fixtures.linuxNoFeed, '--platform', 'linux'], exit: 0 },
      { name: 'Linux metadata with an unusable sha512', args: ['--tag', TAG, '--dist', fixtures.linuxBadSha, '--platform', 'linux'], exit: 1 },
      { name: 'tag that disagrees with package.json', args: ['--tag', 'v0.0.1', '--dist', fixtures.win, '--platform', 'win'], exit: 1 },
    ];

    if (fakeGh) {
      cases.push(
        { name: 'remote release consistent with its metadata', args: ['--tag', TAG, '--remote'], exit: 0, release: fakeGh.good },
        { name: 'remote release missing latest-mac.yml', args: ['--tag', TAG, '--remote'], exit: 1, release: fakeGh.noMacMetadata },
        { name: 'remote release missing the installer its metadata names', args: ['--tag', TAG, '--remote'], exit: 1, release: fakeGh.missingInstaller },
      );
    } else {
      console.log('note  remote cases skipped: the fake gh shim is a POSIX script');
    }

    const failures = [];
    for (const testCase of cases) {
      const { passed, detail } = runCase(testCase, fakeGh);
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
