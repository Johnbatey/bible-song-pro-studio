/* =========================================================================
   verify-release-guard — the updater metadata guard's own contract
   -------------------------------------------------------------------------
   scripts/verify-release-updater-metadata.cjs decides whether a tag build may
   publish, so a false failure there blocks every release and a missed failure
   ships an app that can never update itself. This pins its verdicts against the
   shapes real builds write:

     - a Windows build should carry what a differential update needs: a size in
       latest.yml and a <installer>.blockmap. That only warns unless
       --require-blockmaps is passed, which release.yml and the dry-run's real NSIS
       build both do; two cases run each side of that flag, and another runs the
       guard against a copy with the option disabled to keep that branch honest;
     - latest-linux.yml lists the AppImage and the .deb, and only the .deb
       target writes app-update.yml into linux-unpacked, so an AppImage-only
       build must warn rather than fail;
     - the AppImage entry must carry the blockMapSize of the blockmap embedded in
       its tail: that number is where electron-updater's range request starts, so
       without it a Linux update downloads the whole AppImage. The .deb has no
       such thing, and a .deb-only feed must not be blamed for it;
     - macOS does write latest-mac.yml (the DMG target writes one, listing the
       .dmg), so its build output is checked like any other platform's, while the
       release must not carry that feed: both macOS jobs write the one filename;
     - a released feed must be the one the build wrote, which --built checks
       byte for byte;
     - the live check (scripts/verify-release-live.cjs, which release-live.yml
       runs when a release is published) must find /releases/latest naming the
       release with draft and prerelease false, and then hand that release to
       this guard with the record its build run kept: a publish that left
       --latest off, or one marked prerelease, leaves a finished release no
       installed copy is ever offered, and without that record neither DMG is
       verified at all — the macOS feed is gone by then, so the digest the build
       recorded is the only thing that can hold those bytes.

   The shapes themselves come from scripts/release-guard-fixtures.cjs, which the
   dry-run workflow's fixture writer uses as well: one place reads the version,
   product name, artifact naming, publish target and differential setting out of
   package.json. Nothing here needs a prior build, and a version bump cannot
   break the fixtures.

   The guard runs as a child process because its exit code is what the workflow
   reads.

   Usage: node scripts/verify-release-guard.cjs
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

/* One form for every path handed to the shim: bash takes forward slashes on
   Windows, and a path built with path.sep there does not survive the trip to
   the node helpers it names. */
const slashes = (value) => String(value).split(path.sep).join('/');

const {
  APPIMAGE,
  DIFFERENTIAL,
  ZEROS,
  sha256,
  sha512,
  windowsBlockmap,
  FEEDS,
  FEED,
  FILES,
  PUBLISH,
  RESOURCES,
  ROOT,
  SIZE,
  TAG,
  metadata,
  onDisk,
  produced,
  safeName,
  text,
  writeArtifacts,
} = require('./release-guard-fixtures.cjs');

const GUARD = path.join(__dirname, 'verify-release-updater-metadata.cjs');

/* --- fixtures ------------------------------------------------------------ */
const buildFixtures = (tmp) => {
  const win = path.join(tmp, 'win');
  text(path.join(win, FEEDS.win), metadata(FILES.win));
  text(path.join(win, RESOURCES.win, 'app-update.yml'), FEED);
  writeArtifacts(win, 'win');

  const linux = path.join(tmp, 'linux');
  text(path.join(linux, FEEDS.linux), metadata(FILES.linux));
  text(path.join(linux, RESOURCES.linux, 'app-update.yml'), FEED);
  writeArtifacts(linux, 'linux');

  /* A macOS build as electron-builder really produces it (checked against a
     dmg-only build): a packaged app and a feed listing the .dmg. */
  const mac = path.join(tmp, 'mac');
  text(path.join(mac, FEEDS.mac), metadata(FILES.mac));
  text(path.join(mac, RESOURCES.mac, 'app-update.yml'), FEED);
  writeArtifacts(mac, 'mac');

  const copy = (from, name) => {
    const to = path.join(tmp, name);
    fs.cpSync(from, to, { recursive: true });
    return to;
  };

  const winNoMetadata = copy(win, 'win-no-metadata');
  fs.rmSync(path.join(winNoMetadata, FEEDS.win));

  const winBadSize = copy(win, 'win-bad-size');
  text(path.join(winBadSize, FEEDS.win), metadata([{ suffix: 'win-x64.exe', size: SIZE - 1 }]));

  const winBadUrl = copy(win, 'win-bad-url');
  text(path.join(winBadUrl, FEEDS.win), metadata([{ suffix: 'win-arm64.exe', size: SIZE }]));

  /* The pre-differential shape: a feed with url and sha512 only, still describing
     the file it was built from. */
  const winNoSize = copy(win, 'win-no-size');
  text(path.join(winNoSize, FEEDS.win), metadata([{ ...FILES.win[0], size: undefined }]));

  const winNoBlockmap = copy(win, 'win-no-blockmap');
  for (const name of produced('win').filter((file) => file.endsWith('.blockmap'))) {
    fs.rmSync(path.join(winNoBlockmap, name));
  }

  /* A .blockmap that is present and valid gzip but describes one byte less than
     the installer: exactly what a stale or truncated upload looks like, and what
     an existence check alone would wave through. */
  const winBlockmapShort = copy(win, 'win-blockmap-short');
  fs.writeFileSync(
    path.join(winBlockmapShort, `${onDisk('win-x64.exe')}.blockmap`),
    windowsBlockmap(SIZE - 1),
  );

  const winNoFeed = copy(win, 'win-no-feed');
  fs.rmSync(path.join(winNoFeed, RESOURCES.win, 'app-update.yml'));

  const winWrongOwner = copy(win, 'win-wrong-owner');
  text(path.join(winWrongOwner, RESOURCES.win, 'app-update.yml'), FEED.replace(PUBLISH.owner, 'someone-else'));

  const winNoUnpacked = copy(win, 'win-no-unpacked');
  fs.rmSync(path.join(winNoUnpacked, 'win-unpacked'), { recursive: true });

  /* An AppImage-only Linux build. There is no .deb target, so nothing adds a
     .deb entry to the metadata and nothing writes app-update.yml into
     linux-unpacked — the AppImage carries its own copy inside its squashfs. */
  const linuxAppImageOnly = copy(linux, 'linux-appimage-only');
  text(path.join(linuxAppImageOnly, FEEDS.linux), metadata([FILES.linux[0]]));
  fs.rmSync(path.join(linuxAppImageOnly, onDisk(FILES.linux[1].suffix)));
  fs.rmSync(path.join(linuxAppImageOnly, RESOURCES.linux, 'app-update.yml'));

  const linuxBadSha = copy(linux, 'linux-bad-sha');
  text(
    path.join(linuxBadSha, FEEDS.linux),
    metadata([{ ...FILES.linux[0], sha: 'abc' }, FILES.linux[1]]),
  );

  /* An AppImage entry with no blockMapSize: the file lists, hashes and sizes
     correctly, so this is the one thing a differential update is missing. */
  const linuxNoBlockMapSize = copy(linux, 'linux-no-blockmapsize');
  text(
    path.join(linuxNoBlockMapSize, FEEDS.linux),
    metadata([{ ...FILES.linux[0], blockMapSize: undefined }, FILES.linux[1]]),
  );

  /* A blockMapSize that does not land on the embedded blockmap: the size is
     plausible and in range, so only reading the bytes it points at can tell that
     the four-byte trailer there is not the length it claims. */
  const linuxWrongBlockMapSize = copy(linux, 'linux-wrong-blockmapsize');
  text(
    path.join(linuxWrongBlockMapSize, FEEDS.linux),
    metadata([
      { ...FILES.linux[0], blockMapSize: FILES.linux[0].blockMapSize + 8 },
      FILES.linux[1],
    ]),
  );

  /* A feed listing only the .deb. Nothing here can diff in place, so the guard
     must fail for the missing AppImage and stay silent about a blockMapSize the
     .deb never has. */
  const linuxDebOnly = copy(linux, 'linux-deb-only');
  text(path.join(linuxDebOnly, FEEDS.linux), metadata([FILES.linux[1]]));
  fs.rmSync(path.join(linuxDebOnly, onDisk(FILES.linux[0].suffix)));

  /* A macOS feed naming the archive a re-added zip target would add: nothing the
     app downloads, so the feed is useless to it. */
  const macZipOnly = copy(mac, 'mac-zip-only');
  text(path.join(macZipOnly, FEEDS.mac), metadata([{ suffix: 'mac-arm64.zip', size: SIZE }]));

  /* The copies the build jobs keep for --built: one directory as the publish job
     receives it, one with a feed some other upload replaced. */
  /* What --dist leaves beside the feeds: the sha256 GitHub will report for each
     upload, which is how --remote checks an installer without downloading it. */
  /* One record per platform, as the build jobs write them, so the publish job's
     merged artifact directory holds both without one replacing the other. */
  const digestFiles = {
    'asset-digests-win.json': { [safeName('win-x64.exe')]: sha256(ZEROS) },
    'asset-digests-linux.json': {
      [safeName('linux-x86_64.AppImage')]: sha256(APPIMAGE.buffer),
      [safeName('linux-amd64.deb')]: sha256(ZEROS),
    },
    'asset-digests-mac.json': {
      [safeName('mac-arm64.dmg')]: sha256(ZEROS),
      [safeName('mac-x64.dmg')]: sha256(ZEROS),
    },
  };
  const writeDigests = (dir) => {
    for (const [name, record] of Object.entries(digestFiles)) {
      text(path.join(dir, name), `${JSON.stringify(record, null, 2)}\n`);
    }
  };

  const built = path.join(tmp, 'built');
  text(path.join(built, FEEDS.win), metadata(FILES.win));
  text(path.join(built, FEEDS.linux), metadata(FILES.linux));
  writeDigests(built);

  const builtChanged = path.join(tmp, 'built-changed');
  text(path.join(builtChanged, FEEDS.win), metadata(FILES.win));
  text(
    path.join(builtChanged, FEEDS.linux),
    metadata([{ ...FILES.linux[0], size: FILES.linux[0].size + 1 }, FILES.linux[1]]),
  );
  writeDigests(builtChanged);

  /* A build whose macOS jobs never uploaded a digest: nothing can vouch for the
     DMGs then, and at publish that has to be a failure rather than a shrug. */
  const builtNoDmg = path.join(tmp, 'built-no-dmg');
  text(path.join(builtNoDmg, FEEDS.win), metadata(FILES.win));
  text(path.join(builtNoDmg, FEEDS.linux), metadata(FILES.linux));
  writeDigests(builtNoDmg);
  fs.rmSync(path.join(builtNoDmg, 'asset-digests-mac.json'));

  const builtEmpty = path.join(tmp, 'built-empty');
  fs.mkdirSync(builtEmpty, { recursive: true });

  /* The guard reads package.json, so a copy of the repository pins the branch where
     nsis.differentialPackage is off: turning differential off must not start failing
     Windows tags over a size and a blockmap that are then not expected. */
  const repoCopy = (name, patchPkg) => {
    const dir = path.join(tmp, name);
    const copied = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    patchPkg(copied);
    text(path.join(dir, 'package.json'), `${JSON.stringify(copied, null, 2)}\n`);
    const guard = path.join(dir, 'scripts', 'verify-release-updater-metadata.cjs');
    text(guard, fs.readFileSync(GUARD, 'utf8'));
    return guard;
  };

  const offGuard = repoCopy('off-repo', (copied) => {
    copied.build.nsis = { ...(copied.build.nsis || {}), differentialPackage: false };
  });

  return {
    win,
    linux,
    mac,
    built,
    builtChanged,
    builtEmpty,
    builtNoDmg,
    offGuard,
    winNoMetadata,
    winBadSize,
    winBadUrl,
    winNoSize,
    winNoBlockmap,
    winBlockmapShort,
    winNoFeed,
    winWrongOwner,
    winNoUnpacked,
    linuxAppImageOnly,
    linuxBadSha,
    linuxNoBlockMapSize,
    linuxWrongBlockMapSize,
    linuxDebOnly,
    macZipOnly,
  };
};

/* --- fake GitHub, so the --remote path is exercised without a release ----- */
const buildFakeGh = (tmp) => {
  const assets = path.join(tmp, 'remote/assets');
  text(path.join(assets, '1.yml'), metadata(FILES.win));
  text(path.join(assets, '2.yml'), metadata(FILES.linux));
  /* The same Linux feed with the AppImage's blockMapSize dropped. */
  text(
    path.join(assets, '3.yml'),
    metadata([{ ...FILES.linux[0], blockMapSize: undefined }, FILES.linux[1]]),
  );
  /* And the same feed with a blockMapSize that points eight bytes short of the
     upload's real trailer, which only reading the asset can expose. */
  text(
    path.join(assets, '4.yml'),
    metadata([
      { ...FILES.linux[0], blockMapSize: FILES.linux[0].blockMapSize + 8 },
      FILES.linux[1],
    ]),
  );
  /* The uploaded artifacts the guard reads: the AppImage (by range) and the two
     Windows blockmaps, one of which describes an installer one byte shorter. */
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(assets, 'appimage.bin'), APPIMAGE.buffer);
  fs.writeFileSync(path.join(assets, 'win.blockmap'), windowsBlockmap(SIZE));
  fs.writeFileSync(path.join(assets, 'win-bad.blockmap'), windowsBlockmap(SIZE - 1));
  /* The artifacts --remote hashes: the exe and the .deb are the sparse bytes the
     feeds declare a sha512 for, the AppImage is the one with the embedded map. */
  fs.writeFileSync(path.join(assets, 'win.exe'), ZEROS);
  fs.writeFileSync(path.join(assets, 'deb.bin'), ZEROS);
  /* The two Mac downloads as GitHub would serve them, for the case where GitHub
     reports no digest of its own and the guard has to hash the upload: 30 and 31
     are the bytes the build recorded, 32 the x64 DMG with one byte changed. */
  fs.writeFileSync(path.join(assets, 'mac-arm64.dmg'), ZEROS);
  fs.writeFileSync(path.join(assets, 'mac-x64.dmg'), ZEROS);
  const swappedDmg = Buffer.alloc(ZEROS.length);
  swappedDmg[0] = 1;
  fs.writeFileSync(path.join(assets, 'mac-x64-swapped.dmg'), swappedDmg);
  /* A Windows feed whose sha512 is well formed and simply wrong for the upload. */
  text(
    path.join(assets, '5.yml'),
    metadata([{ ...FILES.win[0], sha: sha512(Buffer.from('some other build')) }]),
  );

  /* What a good tag has uploaded: the two feeds, every artifact they name, the
     Windows blockmap, and the two Mac DMGs the app downloads itself. */
  const released = [
    { name: FEEDS.win, id: 1 },
    { name: FEEDS.linux, id: 2 },
    /* 77 is the AppImage, the one asset --remote reads bytes from; every other
       artifact only needs a name and a size for the guard to compare. */
    /* ids the shim serves real bytes for: 20 the exe, 22 the .deb, 77 the AppImage. */
    ...[...FILES.win, ...FILES.linux].map((file, index) => ({
      name: safeName(file.suffix),
      size: file.size,
      id: file.suffix.endsWith('.AppImage') ? 77 : 20 + index,
      digest: sha256(file.suffix.endsWith('.AppImage') ? APPIMAGE.buffer : ZEROS),
    })),
    ...(DIFFERENTIAL
      ? [{ name: `${safeName('win-x64.exe')}.blockmap`, size: SIZE, id: 78, digest: sha256(windowsBlockmap(SIZE)) }]
      : []),
    { name: safeName('mac-arm64.dmg'), size: SIZE, id: 30, digest: sha256(ZEROS) },
    { name: safeName('mac-x64.dmg'), size: SIZE, id: 31, digest: sha256(ZEROS) },
  ];

  const release = (list) =>
    JSON.stringify({ tag_name: TAG, body: '## What changed\n- things', prerelease: false, assets: list });

  text(path.join(tmp, 'remote/good.json'), release(released));
  text(
    path.join(tmp, 'remote/with-mac-feed.json'),
    release([...released, { name: FEEDS.mac, id: 3 }]),
  );
  /* A tag build leaves a draft, and /releases/tags answers only for a
     published release, so the same two releases are also served the way the
     guard reads a draft: through the list endpoint, one with the feed the
     publish job drops and one still carrying it. */
  const listed = (releaseJson) => JSON.stringify([JSON.parse(releaseJson)]);
  text(path.join(tmp, 'remote/list-draft.json'), listed(release(released)));
  text(
    path.join(tmp, 'remote/list-with-mac-feed.json'),
    listed(release([...released, { name: FEEDS.mac, id: 3 }])),
  );
  text(path.join(tmp, 'remote/list-empty.json'), '[]');
  text(
    path.join(tmp, 'remote/missing-installer.json'),
    release(released.filter((asset) => asset.name !== safeName('win-x64.exe'))),
  );
  text(
    path.join(tmp, 'remote/missing-blockmap.json'),
    release(released.filter((asset) => !asset.name.endsWith('.blockmap'))),
  );
  /* The blockmap is there, but the upload is the one covering one byte less. */
  text(
    path.join(tmp, 'remote/win-blockmap-short.json'),
    release(
      released.map((asset) => (asset.name.endsWith('.blockmap') ? { ...asset, id: 79 } : asset)),
    ),
  );
  /* Same assets, but the Linux feed the app downloads is the one without a
     blockMapSize. */
  text(
    path.join(tmp, 'remote/linux-no-blocksize.json'),
    release(released.map((asset) => (asset.name === FEEDS.linux ? { ...asset, id: 3 } : asset))),
  );
  text(
    path.join(tmp, 'remote/linux-wrong-blocksize.json'),
    release(released.map((asset) => (asset.name === FEEDS.linux ? { ...asset, id: 4 } : asset))),
  );
  /* The release an installer was swapped on: same names and sizes, other bytes and
     a feed still carrying the sha512 of the build it replaced. */
  text(
    path.join(tmp, 'remote/win-wrong-sha.json'),
    release(released.map((asset) => (asset.name === FEEDS.win ? { ...asset, id: 5 } : asset))),
  );
  /* The release after somebody replaced the exe: same name and size, and GitHub's
     digest for the bytes it now stores no longer the one the build recorded. */
  /* The release with a Mac download swapped for another file. */
  text(
    path.join(tmp, 'remote/mac-replaced.json'),
    release(
      released.map((asset) =>
        asset.name === safeName('mac-arm64.dmg')
          ? { ...asset, digest: sha256(Buffer.from('some other build')) }
          : asset,
      ),
    ),
  );
  /* GitHub reports no digest of its own for the Mac downloads (the field is
     nullable). The build's record still holds them to their bytes, so they have
     to be hashed from the upload rather than declared unverifiable — and the
     same release with x64's bytes swapped has to be caught by that hash. */
  text(
    path.join(tmp, 'remote/mac-no-digest.json'),
    release(
      released.map((asset) => (asset.name.endsWith('.dmg') ? { ...asset, digest: null } : asset)),
    ),
  );
  text(
    path.join(tmp, 'remote/mac-no-digest-swapped.json'),
    release(
      released.map((asset) =>
        asset.name === safeName('mac-x64.dmg') ? { ...asset, id: 32, digest: null } : asset,
      ),
    ),
  );
  text(
    path.join(tmp, 'remote/win-replaced.json'),
    release(
      released.map((asset) =>
        asset.name === safeName('win-x64.exe')
          ? { ...asset, digest: sha256(Buffer.from('some other build')) }
          : asset,
      ),
    ),
  );

  /* The tag build's artifacts, for the live check's record: the same feeds and
     digest records the publish job collects, so the release it is set against is
     one that passes. Run 2 is the newer one and kept nothing, which is what a
     re-run cancelled after the run that built the assets looks like. */
  const download = path.join(tmp, 'remote/download');
  text(path.join(download, 'updater-metadata-win-2', FEEDS.win), metadata(FILES.win));
  text(
    path.join(download, 'updater-metadata-win-2', 'asset-digests-win.json'),
    JSON.stringify({ [safeName('win-x64.exe')]: sha256(ZEROS) }, null, 2) + '\n',
  );
  text(path.join(download, 'updater-metadata-linux-2', FEEDS.linux), metadata(FILES.linux));
  text(
    path.join(download, 'updater-metadata-linux-2', 'asset-digests-linux.json'),
    JSON.stringify({
      [safeName('linux-x86_64.AppImage')]: sha256(APPIMAGE.buffer),
      [safeName('linux-amd64.deb')]: sha256(ZEROS),
    }, null, 2) + '\n',
  );
  text(
    path.join(download, 'updater-digests-mac-2', 'asset-digests-mac.json'),
    JSON.stringify({
      [safeName('mac-arm64.dmg')]: sha256(ZEROS),
      [safeName('mac-x64.dmg')]: sha256(ZEROS),
    }, null, 2) + '\n',
  );

  /* The same record under the attempt-suffixed names release.yml uploads. Both
     attempts are in the run and only the newer one describes the release: the older
     one's feed names a size the release does not serve, and its digests are another
     build's, so keeping the wrong attempt is a red either way. A green case is
     therefore what says the newest attempt is the one read. */
  const downloadAttempts = path.join(tmp, 'remote/download-attempts');
  for (const attempt of [1, 2]) {
    const stale = attempt === 1;
    text(
      path.join(downloadAttempts, `updater-metadata-win-${attempt}`, FEEDS.win),
      stale ? metadata([{ ...FILES.win[0], size: SIZE + 1 }]) : metadata(FILES.win),
    );
    text(
      path.join(downloadAttempts, `updater-metadata-win-${attempt}`, 'asset-digests-win.json'),
      JSON.stringify(
        { [safeName('win-x64.exe')]: stale ? sha256(Buffer.from('an older build')) : sha256(ZEROS) },
        null,
        2,
      ) + '\n',
    );
    text(
      path.join(downloadAttempts, `updater-metadata-linux-${attempt}`, FEEDS.linux),
      stale
        ? metadata([{ ...FILES.linux[0], size: FILES.linux[0].size + 1 }, FILES.linux[1]])
        : metadata(FILES.linux),
    );
    text(
      path.join(downloadAttempts, `updater-metadata-linux-${attempt}`, 'asset-digests-linux.json'),
      JSON.stringify(
        stale
          ? {
              [safeName('linux-x86_64.AppImage')]: sha256(Buffer.from('an older build')),
              [safeName('linux-amd64.deb')]: sha256(Buffer.from('an older build')),
            }
          : {
              [safeName('linux-x86_64.AppImage')]: sha256(APPIMAGE.buffer),
              [safeName('linux-amd64.deb')]: sha256(ZEROS),
            },
        null,
        2,
      ) + '\n',
    );
    for (const arch of ['arm64', 'x64']) {
      text(
        path.join(downloadAttempts, `updater-digests-mac-${arch}-${attempt}`, `asset-digests-mac-${arch}.json`),
        JSON.stringify(
          {
            [safeName(`mac-${arch}.dmg`)]: stale ? sha256(Buffer.from('an older build')) : sha256(ZEROS),
          },
          null,
          2,
        ) + '\n',
      );
    }
  }

  const tagRunsAttempts = path.join(tmp, 'remote/tag-runs-attempts');
  text(path.join(tagRunsAttempts, 'runs.json'), JSON.stringify({ workflow_runs: [{ id: 1 }] }));
  text(
    path.join(tagRunsAttempts, 'run-1.json'),
    JSON.stringify({
      artifacts: [
        { name: 'updater-metadata-win-1', expired: false },
        { name: 'updater-metadata-win-2', expired: false },
        { name: 'updater-metadata-linux-1', expired: false },
        { name: 'updater-metadata-linux-2', expired: false },
        { name: 'updater-digests-mac-arm64-1', expired: false },
        { name: 'updater-digests-mac-arm64-2', expired: false },
        { name: 'updater-digests-mac-x64-1', expired: false },
        { name: 'updater-digests-mac-x64-2', expired: false },
      ],
    }),
  );

  const tagRuns = path.join(tmp, 'remote/tag-runs');
  text(path.join(tagRuns, 'runs.json'), JSON.stringify({ workflow_runs: [{ id: 2 }, { id: 1 }] }));
  text(path.join(tagRuns, 'run-2.json'), JSON.stringify({ artifacts: [] }));
  text(
    path.join(tagRuns, 'run-1.json'),
    JSON.stringify({
      artifacts: [
        { name: 'updater-metadata-win-2', expired: false },
        { name: 'updater-metadata-linux-2', expired: false },
        { name: 'updater-digests-mac-2', expired: false },
      ],
    }),
  );

  /* A tag whose runs kept nothing: a release built somewhere else, or a record past
     its retention. Nothing can vouch for the DMGs then, which is what the live
     check has to say rather than note. */
  const noRecord = path.join(tmp, 'remote/no-record');
  text(path.join(noRecord, 'runs.json'), JSON.stringify({ workflow_runs: [{ id: 1 }] }));
  text(path.join(noRecord, 'run-1.json'), JSON.stringify({ artifacts: [] }));

  text(
    path.join(tmp, 'bin/gh'),
    [
      '#!/bin/bash',
      'args="$*"',
      'case "$args" in',
      /* The draft job's two calls: whether a release for the tag exists and what
         state it is in, then the create a first push of the tag makes. The
         state is what the step decides on, so the case supplies it. */
      '  release\\ view*)',
      '    case "${BSP_RELEASE_STATE:-absent}" in',
      '      absent) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;',
      '      draft) state=true ;;',
      '      published) state=false ;;',
      '      *) echo "fake gh: unknown BSP_RELEASE_STATE $BSP_RELEASE_STATE" >&2; exit 1 ;;',
      '    esac',
      '    if printf "%s" "$args" | grep -q -- "--jq"; then echo "$state"; else echo "Bible Song Pro Studio $TAG"; fi',
      '    ;;',
      '  release\\ create*)',
      '    printf "%s\\n" "$args" >> "$BSP_CREATE_LOG"',
      '    echo "https://github.com/Johnbatey/bible-song-pro-studio/releases/tag/$TAG"',
      '    ;;',
      /* The drop step in release.yml speaks REST — .full_name, the release list
         filtered by --jq, that release's asset list, and a delete by the
         numeric asset id — and a delete that carries a node id is what GitHub
         404s on, so a non-numeric id is a 404 here too. These two arms come
         before the asset-id arms below, which would otherwise take a delete or
         an asset list for a byte read. */
      '  *DELETE*releases/assets/*)',
      '    id=$(printf "%s" "$args" | sed -n "s#.*releases/assets/\\([0-9][0-9]*\\).*#\\1#p")',
      '    if [ -z "$id" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi',
      /* A delete GitHub refuses, which the step has to survive with a warning
         rather than failing the tag build. */
      '    if [ -n "${BSP_DROP_DELETE_FAILS:-}" ]; then echo "gh: Server Error (HTTP 500)" >&2; exit 1; fi',
      '    node "$BSP_SHIM_HELPERS/drop-asset.js" "$BSP_DROP_ASSETS" "$id"',
      '    ;;',
      '  *releases/*/assets*)',
      '    node "$BSP_SHIM_HELPERS/asset-id.js" "$BSP_DROP_ASSETS"',
      '    ;;',
      /* The AppImage, sliced to whatever range the guard asked for. asset id 77
         keeps it clear of the 1/2/3 ids the feeds use. */
      '  *releases/assets/77*)',
      `    file="${assets}/appimage.bin"`,
      "    range=$(printf '%s' \"$args\" | sed -n 's/.*Range: bytes=\\([0-9][0-9]*\\)-\\([0-9][0-9]*\\).*/\\1 \\2/p')",
      '    if [ -n "$range" ]; then',
      '      start=${range% *}; end=${range#* }',
      '      tail -c +$((start + 1)) "$file" | head -c $((end - start + 1))',
      '    else',
      '      cat "$file"',
      '    fi',
      '    ;;',
      `  *releases/assets/20*) cat "${assets}/win.exe" ;;`,
      `  *releases/assets/22*) cat "${assets}/deb.bin" ;;`,
      `  *releases/assets/78*) cat "${assets}/win.blockmap" ;;`,
      `  *releases/assets/79*) cat "${assets}/win-bad.blockmap" ;;`,
      /* Served whole, for the case where GitHub reports no digest and the guard
         hashes the upload instead. These come before the 3* arm below, which
         would otherwise read 30 and 31 as the Linux feed. */
      `  *releases/assets/30*) cat "${assets}/mac-arm64.dmg" ;;`,
      `  *releases/assets/31*) cat "${assets}/mac-x64.dmg" ;;`,
      `  *releases/assets/32*) cat "${assets}/mac-x64-swapped.dmg" ;;`,
      `  *releases/assets/1*) cat "${assets}/1.yml" ;;`,
      `  *releases/assets/5*) cat "${assets}/5.yml" ;;`,
      `  *releases/assets/2*) cat "${assets}/2.yml" ;;`,
      `  *releases/assets/3*) cat "${assets}/3.yml" ;;`,
      `  *releases/assets/4*) cat "${assets}/4.yml" ;;`,
      /* The rest of what gh is asked for here. The drop step in release.yml
         speaks REST — .full_name, the release list filtered by --jq, that
         release's asset list, and a delete by the numeric asset id — and the
         guard reads a draft from the same list. A delete that carries a node
         id is what GitHub 404s on, so a non-numeric id is a 404 here too. */
      /* Patterns cannot carry a space, so the slug gh fills in for
         {owner}/{repo} is what names the .full_name call; the delete and the
         asset list are matched above, before the asset-id arms. */
      '  *repos/{owner}/{repo}*) echo "Johnbatey/bible-song-pro-studio" ;;',
      /* The list endpoint, the only one that answers for a draft, and a tag
         lookup that can 404 the way GitHub's does for one: the guard's
         fallback is then exercised rather than assumed. */
      '  *releases?per_page*)',
      '    if printf "%s" "$args" | grep -q -- "--jq"; then',
      '      node "$BSP_SHIM_HELPERS/tag-id.js" "$BSP_RELEASE_LIST_JSON" "$TAG"',
      '    elif [ -n "${BSP_RELEASE_LIST_JSON:-}" ]; then',
      '      cat "$BSP_RELEASE_LIST_JSON"',
      '    else',
      '      echo "[]"',
      '    fi',
      '    ;;',
      /* The endpoint the live check reads, and the one every installed copy
         polls: a 404 here is a release nobody has published yet, which the
         check has to say rather than treat as an unreadable tag. */
      /* The live check's record lookup: the runs of release.yml for the tag, then
         that run's artifacts, then the download into a directory the collector
         reads. The download writes into the directory it is given, because that is
         all the check asks of it. */
      '  *actions/workflows/release.yml/runs*)',
      '    cat "$BSP_TAG_RUNS_JSON"',
      '    ;;',
      '  *actions/runs/*/artifacts*)',
      '    id=$(printf "%s" "$args" | sed -n "s#.*/actions/runs/\\([0-9][0-9]*\\)/artifacts.*#\\1#p")',
      '    cat "$BSP_TAG_RUN_ARTIFACTS/run-$id.json"',
      '    ;;',
      '  *download*)',
      '    dir=$(printf "%s" "$args" | sed -n "s#.*--dir \\([^ ]*\\).*#\\1#p")',
      '    mkdir -p "$dir"',
      '    cp -R "$BSP_TAG_DOWNLOAD/." "$dir/"',
      '    ;;',
      '  *releases/latest*)',
      '    if [ -n "${BSP_RELEASE_LATEST_MISSING:-}" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi',
      '    cat "$BSP_RELEASE_LATEST_JSON"',
      '    ;;',
      '  *releases/tags/*)',
      '    if [ -n "${BSP_RELEASE_TAGS_MISSING:-}" ]; then',
      '      echo "gh: Not Found (HTTP 404)" >&2',
      '      exit 1',
      '    fi',
      '    cat "$BSP_RELEASE_JSON"',
      '    ;;',
      '  *) echo "fake gh: unexpected arguments: $args" >&2; exit 1 ;;',
      'esac',
      '',
    ].join('\n'),
  );
  fs.chmodSync(path.join(tmp, 'bin/gh'), 0o755);

  /* What those calls ask gh for, done in node so the shim does not have to
     implement jq: the one release the tag names, the feed on it, and the delete
     that takes that asset off it. Named through BSP_SHIM_HELPERS rather than
     the shim's own directory, so the path is one bash and node both accept on
     Windows. */
  const helper = (name, lines) => text(path.join(tmp, 'bin', name), `${lines.join('\n')}\n`);
  helper('tag-id.js', [
    "const fs = require('node:fs');",
    "const list = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
    'const release = list.find((entry) => entry.tag_name === process.argv[3]);',
    'if (release) console.log(release.id);',
  ]);
  helper('asset-id.js', [
    "const fs = require('node:fs');",
    "const assets = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
    "const feed = assets.find((asset) => asset.name === 'latest-mac.yml');",
    'if (feed) console.log(feed.id);',
  ]);
  helper('drop-asset.js', [
    "const fs = require('node:fs');",
    'const [file, id] = process.argv.slice(2);',
    "const assets = JSON.parse(fs.readFileSync(file, 'utf8'));",
    'fs.writeFileSync(file, JSON.stringify(assets.filter((asset) => asset.id !== Number(id))));',
  ]);

  return {
    good: path.join(tmp, 'remote/good.json'),
    withMacFeed: path.join(tmp, 'remote/with-mac-feed.json'),
    missingInstaller: path.join(tmp, 'remote/missing-installer.json'),
    missingBlockmap: path.join(tmp, 'remote/missing-blockmap.json'),
    winBlockmapShort: path.join(tmp, 'remote/win-blockmap-short.json'),
    linuxNoBlockMapSize: path.join(tmp, 'remote/linux-no-blocksize.json'),
    linuxWrongBlockMapSize: path.join(tmp, 'remote/linux-wrong-blocksize.json'),
    winWrongSha: path.join(tmp, 'remote/win-wrong-sha.json'),
    winReplaced: path.join(tmp, 'remote/win-replaced.json'),
    macReplaced: path.join(tmp, 'remote/mac-replaced.json'),
    macNoDigest: path.join(tmp, 'remote/mac-no-digest.json'),
    macNoDigestSwapped: path.join(tmp, 'remote/mac-no-digest-swapped.json'),
    download: slashes(download),
    downloadAttempts: slashes(downloadAttempts),
    tagRuns: slashes(tagRuns),
    tagRunsAttempts: slashes(tagRunsAttempts),
    noRecord: slashes(noRecord),
    listDraft: path.join(tmp, 'remote/list-draft.json'),
    listWithMacFeed: path.join(tmp, 'remote/list-with-mac-feed.json'),
    listEmpty: path.join(tmp, 'remote/list-empty.json'),
    /* bash takes forward slashes on every platform, including the Windows
       runners the dry run uses. */
    shim: slashes(path.join(tmp, 'bin/gh')),
    helpers: slashes(path.join(tmp, 'bin')),
    bin: path.join(tmp, 'bin'),
  };
};

/* The run: block of one step in release.yml, read as it is written there rather
   than copied: a step that is renamed or dropped is a failure here, and the
   shell this pins is the shell a tag will run. */
function workflowStepScript(workflowPath, stepName) {
  const lines = fs.readFileSync(workflowPath, 'utf8').split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
  if (start < 0) throw new Error(`no step named "${stepName}" in ${workflowPath}`);

  const runIndex = lines.findIndex(
    (line, index) => index > start && /^\s+run: \|\s*$/.test(line),
  );
  if (runIndex < 0) throw new Error(`the step "${stepName}" has no run: | block`);

  const runIndent = lines[runIndex].match(/^\s*/)[0].length;
  const body = [];
  for (let index = runIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) {
      body.push('');
      continue;
    }
    if (line.match(/^\s*/)[0].length <= runIndent) break;
    body.push(line);
  }

  const coded = body.filter((line) => line.trim());
  if (!coded.length) throw new Error(`the step "${stepName}" has an empty run: | block`);
  const blockIndent = Math.min(...coded.map((line) => line.match(/^\s*/)[0].length));
  return `${body.map((line) => line.slice(blockIndent)).join('\n')}\n`;
}

/* --- cases --------------------------------------------------------------- */
function runCase(testCase, remote) {
  const env = { ...process.env };
  if (remote) {
    env.PATH = `${remote.bin}${path.delimiter}${process.env.PATH}`;
    /* The guard spawns the shim through bash rather than looking up `gh`, and
       the shim names the helpers by a path both bash and node accept, so the
       same cases run on Windows as on the Mac and the Linux runner. */
    env.BSP_GH_SHIM = remote.shim;
    env.BSP_SHIM_HELPERS = remote.helpers;
  }
  if (remote && testCase.release) env.BSP_RELEASE_JSON = slashes(testCase.release);
  /* A draft is served by the list endpoint only, and a case says which of the
     two lookups answers rather than the shim guessing from the tag. */
  if (remote && testCase.list) env.BSP_RELEASE_LIST_JSON = slashes(testCase.list);
  if (remote && testCase.tagsMissing) env.BSP_RELEASE_TAGS_MISSING = '1';
  const guard = testCase.guard || GUARD;
  const result = spawnSync(process.execPath, [guard, ...testCase.args], { encoding: 'utf8', env });
  const complaints = `${result.stdout || ''}${result.stderr || ''}`
    .split('\n')
    .filter((line) => /^FAIL /.test(line))
    .map((line) => line.trim());

  /* Some cases only make sense with the right complaint: a .deb-only feed fails
     because no AppImage is listed, and the point is that it does not also blame
     the .deb for a blockMapSize it could never have. */
  const mentions = (pattern) => complaints.some((line) => pattern.test(line));
  const asExpected =
    (testCase.expect == null || mentions(testCase.expect)) &&
    (testCase.reject == null || !mentions(testCase.reject));

  return {
    passed:
      result.status === testCase.exit &&
      (testCase.exit !== 0 || complaints.length === 0) &&
      asExpected,
    detail: !asExpected
      ? `complaints did not match (want ${testCase.expect ?? 'anything'}, not ${testCase.reject ?? 'nothing'}): ` +
        (complaints.join(' | ') || '(none)')
      : complaints.length
        ? complaints.join('\n        ')
        : `exit ${result.status}, want ${testCase.exit}`,
  };
}

/* The workflow's own shell rather than a copy of it: the drop step's run: block
   is lifted out of release.yml and run against the fake gh, where the tag
   endpoint 404s the way it does for a draft. The delete has to reach the REST
   asset id, because the node id gh prints for a draft is what 404s, and the
   state the shim keeps is what says the feed is gone. */
function runDropStep(tmp, remote) {
  const statePath = path.join(tmp, 'remote/drop-assets.json');
  const listPath = path.join(tmp, 'remote/drop-releases.json');
  text(listPath, JSON.stringify([{ id: 468519228, tag_name: TAG }]));
  const writeAssets = (assets) => text(statePath, JSON.stringify(assets));

  const script = workflowStepScript(
    path.join(ROOT, '.github', 'workflows', 'release.yml'),
    'Drop the macOS feed nothing reads',
  );
  /* The step runs `gh` by name, so the extensionless shim has to be on PATH.
     Windows resolves it too: the runner's bash runs the file from its shebang,
     where a `.cmd` wrapper would not be found by that bash at all. */
  const env = {
    ...process.env,
    PATH: `${remote.bin}${path.delimiter}${process.env.PATH}`,
    TAG,
    BSP_SHIM_HELPERS: remote.helpers,
    BSP_RELEASE_LIST_JSON: slashes(listPath),
    BSP_DROP_ASSETS: slashes(statePath),
  };
  const run = () => spawnSync('bash', ['-c', script], { encoding: 'utf8', env });
  const output = (result) => `${result.stdout || ''}${result.stderr || ''}`.trim();
  const problems = [];

  writeAssets([{ id: 3, name: FEEDS.mac, size: 375 }]);
  const first = run();
  const leftAfterFirst = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const second = run();
  const leftAfterSecond = JSON.parse(fs.readFileSync(statePath, 'utf8'));

  if (first.status !== 0) {
    problems.push(`the first run exited ${first.status}: ${output(first)}`);
  } else if (!/Deleted latest-mac\.yml \(3\) from /.test(first.stdout || '')) {
    problems.push(`the first run did not report the delete: ${output(first)}`);
  }
  if (leftAfterFirst.some((asset) => asset.name === FEEDS.mac)) {
    problems.push('the feed is still on the release after the step ran');
  }
  if (second.status !== 0) {
    problems.push(`the second run exited ${second.status}: ${output(second)}`);
  } else if (!/No latest-mac\.yml/.test(second.stdout || '')) {
    problems.push(`the second run did not say there was nothing to drop: ${output(second)}`);
  }
  if (leftAfterSecond.length) {
    problems.push('the second run left an asset on the release');
  }
  const results = [
    {
      name: 'the Drop the macOS feed step deletes the feed through its REST lookup',
      passed: problems.length === 0,
      detail: problems.join(' | '),
    },
  ];

  /* The delete is the one call the step tolerates failing: GitHub can answer
     with an error, and the step warns instead of failing the tag build. The
     feed is still on the release afterwards, which is what the guard then
     reports, so the warning is the whole of the step's answer. */
  writeAssets([{ id: 3, name: FEEDS.mac, size: 375 }]);
  const refused = spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { ...env, BSP_DROP_DELETE_FAILS: '1' },
  });
  const leftAfterRefusal = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const refusal = [];
  if (refused.status !== 0) {
    refusal.push(`the run exited ${refused.status}: ${output(refused)}`);
  }
  if (!/::warning::could not delete latest-mac\.yml \(3\)/.test(refused.stdout || '')) {
    refusal.push(`the run did not warn: ${output(refused)}`);
  }
  if (!leftAfterRefusal.some((asset) => asset.name === FEEDS.mac)) {
    refusal.push('the feed left the release even though the delete was refused');
  }
  results.push({
    name: 'the Drop the macOS feed step warns when the delete is refused',
    passed: refusal.length === 0,
    detail: refusal.join(' | '),
  });

  return results;
}

/* The draft job's own shell, lifted from release.yml the same way: a tag whose
   release is already published has to stop the run before a single build job
   starts, because those upload with --publish always and GitHub replaces an
   asset of the same name — the installers people are downloading. A tag that is
   still a draft is the one case that may attach, and a tag with no release at
   all creates the draft the builds upload into. */
function runDraftStep(tmp, remote) {
  const createLog = path.join(tmp, 'remote/created-releases.log');
  const script = workflowStepScript(
    path.join(ROOT, '.github', 'workflows', 'release.yml'),
    'Create the draft release',
  );
  const run = (state) => {
    text(createLog, '');
    const result = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${remote.bin}${path.delimiter}${process.env.PATH}`,
        TAG,
        BSP_RELEASE_STATE: state,
        BSP_CREATE_LOG: slashes(createLog),
      },
    });
    return {
      status: result.status,
      output: `${result.stdout || ''}${result.stderr || ''}`.trim(),
      created: fs.readFileSync(createLog, 'utf8').trim(),
    };
  };

  const results = [];
  const add = (name, problems) => results.push({ name, passed: problems.length === 0, detail: problems.join(' | ') });

  const absent = run('absent');
  const createdDraft = [];
  if (absent.status !== 0) {
    createdDraft.push(`the run exited ${absent.status}: ${absent.output}`);
  }
  if (!/release create v[0-9.]+ --draft/.test(absent.created)) {
    createdDraft.push(`no draft was created: ${absent.created || '(no gh release create call)'}`);
  }
  if (!/--notes-file RELEASE_NOTES_v[0-9.]+\.md/.test(absent.created)) {
    createdDraft.push(`the notes the app shows in its update dialog were not passed: ${absent.created}`);
  }
  add('the draft step creates a draft for a tag with no release', createdDraft);

  const draft = run('draft');
  const attaching = [];
  if (draft.status !== 0) {
    attaching.push(`the run exited ${draft.status}: ${draft.output}`);
  }
  if (!/is a draft — the build jobs will attach to it/.test(draft.output)) {
    attaching.push(`the step did not say it attaches to the draft: ${draft.output}`);
  }
  if (draft.created) {
    attaching.push(`the step created a second release: ${draft.created}`);
  }
  add('the draft step attaches to a release that is still a draft', attaching);

  const published = run('published');
  const refused = [];
  if (published.status === 0) {
    refused.push('the step succeeded against a published release, so the build jobs would have overwritten it');
  }
  if (!/::error::v[0-9.]+ is already published/.test(published.output)) {
    refused.push(`the step did not report the refusal as an error: ${published.output}`);
  }
  if (/attach to it/.test(published.output)) {
    refused.push(`the step still said it would attach: ${published.output}`);
  }
  if (published.created) {
    refused.push(`the step tried to create a release: ${published.created}`);
  }
  add('the draft step refuses a tag whose release is already published', refused);

  return results;
}

/* The publish job's collection step, for the case it exists for: a full re-run of
   a tag leaves two of every artifact, named apart by the attempt that uploaded
   them, and the guard has to read the newest. An older attempt's DMG digest does
   not describe the DMG the later attempt uploaded, and a re-run of the publish
   job alone leaves only the attempt that did build. */
function runCollectStep(tmp) {
  const script = path.join(ROOT, 'scripts', 'collect-release-artifacts.cjs');
  const results = [];
  const add = (name, problems) => results.push({ name, passed: problems.length === 0, detail: problems.join(' | ') });

  const downloaded = (artifacts) => {
    const dir = fs.mkdtempSync(path.join(tmp, 'collect-'));
    for (const [artifact, files] of Object.entries(artifacts)) {
      for (const [file, body] of Object.entries(files)) text(path.join(dir, artifact, file), body);
    }
    const out = `${dir}-collected`;
    const result = spawnSync('node', [script, dir, out], { encoding: 'utf8' });
    const read = (file) => {
      const at = path.join(out, file);
      return fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : null;
    };
    return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}`, read };
  };

  const rerun = downloaded({
    'updater-metadata-win-1': { 'latest.yml': 'attempt one\n', 'asset-digests-win.json': '{"one":true}\n' },
    'updater-metadata-win-2': { 'latest.yml': 'attempt two\n', 'asset-digests-win.json': '{"two":true}\n' },
    'updater-metadata-linux-2': { 'latest-linux.yml': 'linux\n' },
    'updater-digests-mac-arm64-2': { 'asset-digests-mac-arm64.json': '{}\n' },
    'updater-digests-mac-x64-2': { 'asset-digests-mac-x64.json': '{}\n' },
  });
  const newest = [];
  if (rerun.status !== 0) newest.push(`exited ${rerun.status}: ${rerun.output}`);
  if (rerun.read('latest.yml') !== 'attempt two\n') {
    newest.push(`latest.yml is ${JSON.stringify(rerun.read('latest.yml'))}, not the second attempt's`);
  }
  if (rerun.read('asset-digests-win.json') !== '{"two":true}\n') {
    newest.push(`the Windows digests are ${JSON.stringify(rerun.read('asset-digests-win.json'))}, not the second attempt's`);
  }
  if (rerun.read('latest-linux.yml') == null || rerun.read('asset-digests-mac-x64.json') == null) {
    newest.push(`an artifact only the second attempt has is missing: ${rerun.output}`);
  }
  if (!/ignored updater-metadata-win-1/.test(rerun.output)) {
    newest.push(`the attempt left behind was not reported: ${rerun.output}`);
  }
  add('the collection keeps the newest attempt of each artifact after a full re-run', newest);

  const alone = downloaded({
    'updater-metadata-win-1': { 'latest.yml': 'only attempt\n' },
    'updater-metadata-linux-1': { 'latest-linux.yml': 'linux\n' },
  });
  const single = [];
  if (alone.status !== 0) single.push(`exited ${alone.status}: ${alone.output}`);
  if (alone.read('latest.yml') !== 'only attempt\n') {
    single.push(`latest.yml is ${JSON.stringify(alone.read('latest.yml'))}, not the only attempt's`);
  }
  add('the collection takes the only attempt when the publish job is re-run on its own', single);

  const clash = downloaded({
    'updater-metadata-win-1': { 'latest.yml': 'feed\n' },
    'updater-digests-mac-1': { 'latest.yml': 'not a feed\n' },
  });
  const collision = [];
  if (clash.status === 0) collision.push('two artifacts carrying one filename were accepted, so one would have silently won');
  if (!/both carry latest\.yml/.test(clash.output)) collision.push(`the collision was not reported: ${clash.output}`);
  add('the collection refuses two artifacts carrying one filename', collision);

  return results;
}

/* The live check, run as a child the way release-live.yml runs it: the three
   fields /releases/latest answers with, then the guard it hands the release to.
   The case it exists for is a publish that left --latest off — the release is
   complete and correct, and /releases/latest still names the version before it,
   so no installed copy is ever offered it and nothing else in the path says so.
   Whether the tag agrees with package.json stays the guard's rule, which is why
   one case below expects the guard's wording rather than a second copy of it. */
function runLiveCases(tmp, remote) {
  const live = path.join(ROOT, 'scripts', 'verify-release-live.cjs');
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  /* The release a forgotten --latest leaves named: one version back, so the tag
     it names instead is a plausible release rather than a made-up string. */
  const [major, minor] = version.split('.').map(Number);
  const previous = `v${major}.${Math.max(0, minor - 1)}.0`;
  if (previous === TAG) {
    throw new Error(`the live check's fixture needs a version before ${version}, and ${previous} is not one`);
  }

  const results = [];
  const add = (name, problems) => results.push({ name, passed: problems.length === 0, detail: problems.join(' | ') });

  const latest = (name, release) => {
    const file = path.join(tmp, `remote/${name}.json`);
    text(file, JSON.stringify(release));
    return slashes(file);
  };

  const run = ({ tag, named, missing, release, built, runs, download } = {}) => {
    const archive = runs || remote.tagRuns;
    const env = {
      ...process.env,
      BSP_GH_SHIM: remote.shim,
      BSP_SHIM_HELPERS: remote.helpers,
      BSP_RELEASE_JSON: slashes(release || remote.good),
      BSP_TAG_RUNS_JSON: slashes(path.join(archive, 'runs.json')),
      BSP_TAG_RUN_ARTIFACTS: slashes(archive),
      BSP_TAG_DOWNLOAD: download || remote.download,
    };
    if (named) env.BSP_RELEASE_LATEST_JSON = named;
    if (missing) env.BSP_RELEASE_LATEST_MISSING = '1';
    const argv = [live];
    if (tag) argv.push('--tag', tag);
    if (built) argv.push('--built', built);
    const result = spawnSync(process.execPath, argv, { encoding: 'utf8', env });
    return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
  };

  /* The release event names no tag here, so this is also the case that pins the
     default: with nothing given, the version package.json names is checked. The
     record comes from the newer run that kept nothing, so it also pins the choice
     of run by what it holds rather than by recency — the shape a cancelled re-run
     after the run that built the assets really has. */
  const visibleTag = latest('latest-visible', { tag_name: TAG, draft: false, prerelease: false });
  const visible = run({ named: visibleTag });
  const passing = [];
  if (visible.status !== 0) passing.push(`exited ${visible.status}: ${visible.output}`);
  if (!/Release live check: ok/.test(visible.output)) passing.push(`the check did not pass: ${visible.output}`);
  if (!visible.output.includes(`/releases/latest names ${TAG}`)) {
    passing.push(`it did not report the release /releases/latest names: ${visible.output}`);
  }
  if (!/Updater metadata guard: ok/.test(visible.output)) {
    passing.push(`the guard was not run against the release the endpoint names: ${visible.output}`);
  }
  if (!visible.output.includes("the record is run 1's 3 updater-* artifact(s)")) {
    passing.push(`the record was not taken from the run that kept one: ${visible.output}`);
  }
  /* What this check exists for on the Mac side: a DMG has no feed once the macOS
     one is deleted, so the record is the only thing that can hold the bytes an
     install downloads to the bytes the build wrote. */
  for (const arch of ['mac-arm64', 'mac-x64']) {
    if (!visible.output.includes(`${arch}.dmg on ${TAG} matches the digest this build recorded`)) {
      passing.push(`the ${arch} DMG was not held to the build's record: ${visible.output}`);
    }
  }
  if (/has no recorded digest to compare/.test(visible.output)) {
    passing.push(`a DMG was left unverified: ${visible.output}`);
  }
  add('the live check passes a release /releases/latest names and verifies both DMGs', passing);

  const byHand = run({ named: visibleTag, built: slashes(path.join(tmp, 'built')) });
  const hand = [];
  if (byHand.status !== 0) hand.push(`exited ${byHand.status}: ${byHand.output}`);
  if (/the record is run/.test(byHand.output)) {
    hand.push(`it looked a record up although --built named one: ${byHand.output}`);
  }
  if (!byHand.output.includes(`mac-arm64.dmg on ${TAG} matches the digest this build recorded`)) {
    hand.push(`the DMGs were not held to the record it was given: ${byHand.output}`);
  }
  add('the live check takes a record by hand when --built names one', hand);

  const recordless = run({ tag: TAG, named: visibleTag, runs: remote.noRecord });
  const noRecord = [];
  if (recordless.status === 0) noRecord.push('a release no build record can vouch for passed');
  if (!/kept a feed and digest record/.test(recordless.output)) {
    noRecord.push(`the missing record was not reported: ${recordless.output}`);
  }
  if (/Updater metadata guard/.test(recordless.output)) {
    noRecord.push(`the guard ran without a record, so both DMGs went unchecked: ${recordless.output}`);
  }
  add('the live check fails a release whose build kept no record', noRecord);

  /* The record as release.yml really uploads it after a re-run: every artifact
     carries the attempt on the end, and only the newest describes what was
     published. This is the collector's rule reached through the live check rather
     than through the publish job, so it is the path that would rot unnoticed if
     the live check ever picked its own files. */
  const rerun = run({
    named: visibleTag,
    runs: remote.tagRunsAttempts,
    download: remote.downloadAttempts,
  });
  const newestAttempt = [];
  if (rerun.status !== 0) newestAttempt.push(`exited ${rerun.status}: ${rerun.output}`);
  if (!rerun.output.includes("the record is run 1's 8 updater-* artifact(s)")) {
    newestAttempt.push(`the record was not taken from the run that kept one: ${rerun.output}`);
  }
  for (const arch of ['mac-arm64', 'mac-x64']) {
    if (!rerun.output.includes(`${arch}.dmg on ${TAG} matches the digest this build recorded`)) {
      newestAttempt.push(`the ${arch} DMG was not held to the newest attempt's digest: ${rerun.output}`);
    }
  }
  if (/is not the .* this build wrote|hashes to /.test(rerun.output)) {
    newestAttempt.push(`an older attempt's record was read: ${rerun.output}`);
  }
  add('the live check keeps the newest attempt when the artifacts carry one', newestAttempt);

  const invisible = run({
    tag: TAG,
    named: latest('latest-previous', { tag_name: previous, draft: false, prerelease: false }),
  });
  const missed = [];
  if (invisible.status === 0) missed.push('a release /releases/latest does not name was accepted');
  if (!invisible.output.includes(`/releases/latest names ${previous}, not ${TAG}`)) {
    missed.push(`the tag it names instead was not reported: ${invisible.output}`);
  }
  if (!/gh release edit .* --latest/.test(invisible.output)) {
    missed.push(`the command that puts it on that endpoint was not named: ${invisible.output}`);
  }
  if (!/skipped the release guard/.test(invisible.output) || /Updater metadata guard/.test(invisible.output)) {
    missed.push(`the guard ran on a release no install is offered: ${invisible.output}`);
  }
  add('the live check fails a release a publish left off --latest', missed);

  const prerelease = run({
    tag: TAG,
    named: latest('latest-prerelease', { tag_name: TAG, draft: false, prerelease: true }),
  });
  const marked = [];
  if (prerelease.status === 0) marked.push('a prerelease was accepted as what installed copies are offered');
  if (!/marked prerelease/.test(prerelease.output)) marked.push(`the prerelease was not reported: ${prerelease.output}`);
  add('the live check fails a release published as a prerelease', marked);

  const draft = run({
    tag: TAG,
    named: latest('latest-draft', { tag_name: TAG, draft: true, prerelease: false }),
  });
  const asDraft = [];
  if (draft.status === 0) asDraft.push('a draft was accepted as /releases/latest');
  if (!/draft=true/.test(draft.output)) asDraft.push(`the draft was not reported: ${draft.output}`);
  add('the live check fails when /releases/latest answers with a draft', asDraft);

  const nothing = run({ missing: true });
  const unreadable = [];
  if (nothing.status === 0) unreadable.push('an unreadable /releases/latest passed');
  if (!/could not be read/.test(nothing.output)) unreadable.push(`the 404 was not reported: ${nothing.output}`);
  add('the live check fails when /releases/latest answers 404', unreadable);

  /* A release that is visible and still one release.yml would have refused: the
     guard's own complaint has to be what comes out, or the live check is a
     second opinion instead of the same rule applied after the flip. */
  const refused = run({
    named: visibleTag,
    release: remote.withMacFeed,
    built: slashes(path.join(tmp, 'built')),
  });
  const propagated = [];
  if (refused.status === 0) propagated.push('a release the guard refuses was called publishable');
  if (!refused.output.includes('still carries a latest-mac.yml')) {
    propagated.push(`the guard's complaint did not come through: ${refused.output}`);
  }
  if (!refused.output.includes('does not pass the guard')) {
    propagated.push(`the refusal was not summarized: ${refused.output}`);
  }
  add('the live check reports the guard refusing the release it is offered', propagated);

  const drifted = run({
    tag: 'v0.0.1',
    named: latest('latest-drift', { tag_name: 'v0.0.1', draft: false, prerelease: false }),
    built: slashes(path.join(tmp, 'built')),
  });
  const drift = [];
  if (drifted.status === 0) drift.push('a tag that disagrees with package.json passed');
  if (!/does not match package\.json/.test(drifted.output)) {
    drift.push(`the guard did not report the drift: ${drifted.output}`);
  }
  add('the live check leaves tag-versus-package.json to the guard', drift);

  return results;
}

function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-release-guard-'));
  try {
    const fixtures = buildFixtures(tmp);
    /* Built on every platform: the guard reaches it through bash, so Windows
       runs the same remote and drop cases as the Mac and the Linux runner. */
    const remote = buildFakeGh(tmp);
    const dist = (dir, platform) => ['--tag', TAG, '--dist', dir, '--platform', platform];

    const cases = [
      { name: 'macOS build output with its dmg feed', args: dist(fixtures.mac, 'mac'), exit: 0 },
      { name: 'macOS feed naming no .dmg', args: dist(fixtures.macZipOnly, 'mac'), exit: 1 },
      { name: 'Windows build with its size and blockmap', args: dist(fixtures.win, 'win'), exit: 0 },
      /* The flag decides this, and release.yml passes it; without it the same
         build only warns, which is what lets a fixture or a local run look at it. */
      { name: 'Windows feed without a size warns without the flag', args: dist(fixtures.winNoSize, 'win'), exit: 0 },
      { name: 'Windows build without its .blockmap warns without the flag', args: dist(fixtures.winNoBlockmap, 'win'), exit: 0 },
      { name: 'Windows feed without a size fails with --require-blockmaps', args: [...dist(fixtures.winNoSize, 'win'), '--require-blockmaps'], exit: 1 },
      { name: 'Windows build without its .blockmap fails with --require-blockmaps', args: [...dist(fixtures.winNoBlockmap, 'win'), '--require-blockmaps'], exit: 1 },
      { name: 'Windows blockmap that does not cover the installer warns without the flag', args: dist(fixtures.winBlockmapShort, 'win'), exit: 0 },
      { name: 'Windows blockmap that does not cover the installer fails with --require-blockmaps', args: [...dist(fixtures.winBlockmapShort, 'win'), '--require-blockmaps'], exit: 1, expect: /covers 4095 bytes but the installer is 4096/ },
      /* With differential off the old shape is what is expected. */
      {
        name: 'Windows feed without a size, differential off',
        guard: fixtures.offGuard,
        args: dist(fixtures.winNoSize, 'win'),
        exit: 0,
      },
      { name: 'Windows build without latest.yml', args: dist(fixtures.winNoMetadata, 'win'), exit: 1 },
      { name: 'Windows size that disagrees with the file', args: dist(fixtures.winBadSize, 'win'), exit: 1 },
      { name: 'Windows metadata naming an installer that was not built', args: dist(fixtures.winBadUrl, 'win'), exit: 1 },
      { name: 'Windows app-update.yml naming another repository', args: dist(fixtures.winWrongOwner, 'win'), exit: 1 },
      { name: 'Windows build without app-update.yml', args: dist(fixtures.winNoFeed, 'win'), exit: 1 },
      { name: 'Windows build with no unpacked app to read', args: dist(fixtures.winNoUnpacked, 'win'), exit: 1 },
      { name: 'Linux metadata listing AppImage and .deb', args: dist(fixtures.linux, 'linux'), exit: 0 },
      { name: 'Linux AppImage-only build, no unpacked feed', args: dist(fixtures.linuxAppImageOnly, 'linux'), exit: 0 },
      { name: 'Linux metadata with an unusable sha512', args: dist(fixtures.linuxBadSha, 'linux'), exit: 1 },
      { name: 'Linux AppImage whose embedded blockmap reads back passes with --require-blockmaps', args: [...dist(fixtures.linux, 'linux'), '--require-blockmaps'], exit: 0 },
      { name: 'Linux AppImage without a blockMapSize warns without the flag', args: dist(fixtures.linuxNoBlockMapSize, 'linux'), exit: 0 },
      { name: 'Linux AppImage without a blockMapSize fails with --require-blockmaps', args: [...dist(fixtures.linuxNoBlockMapSize, 'linux'), '--require-blockmaps'], exit: 1, expect: /blockMapSize/ },
      { name: 'Linux AppImage whose blockMapSize misses the trailer warns without the flag', args: dist(fixtures.linuxWrongBlockMapSize, 'linux'), exit: 0 },
      { name: 'Linux AppImage whose blockMapSize misses the trailer fails with --require-blockmaps', args: [...dist(fixtures.linuxWrongBlockMapSize, 'linux'), '--require-blockmaps'], exit: 1, expect: /four-byte length before it says/ },
      { name: 'Linux feed listing only the .deb fails for the AppImage, not the .deb', args: [...dist(fixtures.linuxDebOnly, 'linux'), '--require-blockmaps'], exit: 1, expect: /lists no \.appimage/, reject: /blockMapSize/ },
      { name: 'tag that disagrees with package.json', args: ['--tag', 'v0.0.1', '--dist', fixtures.win, '--platform', 'win'], exit: 1 },
    ];

    cases.push(
        { name: 'remote release consistent with its metadata', args: ['--tag', TAG, '--remote'], exit: 0, release: remote.good },
        { name: 'remote release carrying a macOS feed', args: ['--tag', TAG, '--remote'], exit: 1, release: remote.withMacFeed },
        { name: 'remote release missing the installer its metadata names', args: ['--tag', TAG, '--remote'], exit: 1, release: remote.missingInstaller },
        { name: 'remote release missing the installer blockmap warns without the flag', args: ['--tag', TAG, '--remote'], exit: 0, release: remote.missingBlockmap },
        { name: 'remote release missing the installer blockmap fails with --require-blockmaps', args: ['--tag', TAG, '--remote', '--require-blockmaps'], exit: 1, release: remote.missingBlockmap },
        { name: 'remote upload whose bytes do not match the declared sha512', args: ['--tag', TAG, '--remote'], exit: 1, expect: /hashes to .* but its feed declares/, release: remote.winWrongSha },
        { name: 'remote installer replaced after the build fails against the recorded digest', args: ['--tag', TAG, '--remote', '--built', fixtures.built], exit: 1, expect: /is not the file this build wrote/, release: remote.winReplaced },
        { name: 'remote .dmg replaced after the build fails against the recorded digest', args: ['--tag', TAG, '--remote', '--built', fixtures.built], exit: 1, expect: /is not the file this build wrote/, release: remote.macReplaced },
        /* A null digest on GitHub is not the build's fault, and the DMG is still
           checkable, so it is downloaded and hashed instead of failing. */
        { name: 'remote .dmg GitHub reports no digest for is hashed from the upload', args: ['--tag', TAG, '--remote', '--built', fixtures.built], exit: 0, release: remote.macNoDigest },
        { name: 'remote .dmg with no digest on GitHub whose upload was swapped fails', args: ['--tag', TAG, '--remote', '--built', fixtures.built], exit: 1, expect: /is not the file this build wrote/, release: remote.macNoDigestSwapped },
        { name: 'build with no .dmg digest fails at publish', args: ['--tag', TAG, '--remote', '--built', fixtures.builtNoDmg], exit: 1, expect: /has no digest in the build's record/, release: remote.good },
        { name: 'remote blockmap that does not cover the installer warns without the flag', args: ['--tag', TAG, '--remote'], exit: 0, release: remote.winBlockmapShort },
        { name: 'remote blockmap that does not cover the installer fails with --require-blockmaps', args: ['--tag', TAG, '--remote', '--require-blockmaps'], exit: 1, expect: /covers 4095 bytes but the installer is 4096/, release: remote.winBlockmapShort },
        { name: 'remote Linux feed without a blockMapSize warns without the flag', args: ['--tag', TAG, '--remote'], exit: 0, release: remote.linuxNoBlockMapSize },
        { name: 'remote Linux feed without a blockMapSize fails with --require-blockmaps', args: ['--tag', TAG, '--remote', '--require-blockmaps'], exit: 1, expect: /blockMapSize/, release: remote.linuxNoBlockMapSize },
        { name: 'remote Linux feed whose blockMapSize misses the upload trailer warns without the flag', args: ['--tag', TAG, '--remote'], exit: 0, release: remote.linuxWrongBlockMapSize },
        { name: 'remote Linux feed whose blockMapSize misses the upload trailer fails with --require-blockmaps', args: ['--tag', TAG, '--remote', '--require-blockmaps'], exit: 1, expect: /four-byte length before it says/, release: remote.linuxWrongBlockMapSize },
        { name: 'released feeds match the copies the build kept', args: ['--tag', TAG, '--remote', '--built', fixtures.built], exit: 0, release: remote.good },
        { name: 'released feed replaced by another upload', args: ['--tag', TAG, '--remote', '--built', fixtures.builtChanged], exit: 1, release: remote.good },
        { name: '--built directory with no feeds in it', args: ['--tag', TAG, '--remote', '--built', fixtures.builtEmpty], exit: 1, release: remote.good },
        /* The draft a tag build leaves is not served by /releases/tags at all,
           so these three cases are the new lookup: read from the release list
           it passes, and the feed the publish job drops is read from that same
           list, so a run where the drop did not happen has to go red. */
        { name: 'draft the tag endpoint cannot serve is read from the release list', args: ['--tag', TAG, '--remote'], exit: 0, tagsMissing: true, list: remote.listDraft },
        { name: 'draft read from the release list that still carries the macOS feed', args: ['--tag', TAG, '--remote'], exit: 1, expect: /still carries a latest-mac\.yml/, tagsMissing: true, list: remote.listWithMacFeed },
        { name: 'draft neither the tag endpoint nor the release list serves', args: ['--tag', TAG, '--remote'], exit: 1, expect: /could not read release/, tagsMissing: true, list: remote.listEmpty },
    );

    const results = cases.map((testCase) => ({ name: testCase.name, ...runCase(testCase, remote) }));
    results.push(...runDropStep(tmp, remote));
    results.push(...runDraftStep(tmp, remote));
    results.push(...runCollectStep(tmp));
    results.push(...runLiveCases(tmp, remote));

    const failures = [];
    for (const result of results) {
      console.log(`${result.passed ? 'ok  ' : 'FAIL'}  ${result.name}`);
      if (!result.passed) failures.push(`${result.name}\n        ${result.detail}`);
    }

    if (failures.length) {
      throw new Error(`Release guard verdict drift:\n    ${failures.join('\n    ')}`);
    }

    console.log(
      `\nRelease guard verified: ${results.length} cases — a missing Windows blockmap or size, or an ` +
        'AppImage without a blockMapSize or with one that misses the trailer of the build or of ' +
        'the upload, or a Windows blockmap that does not cover its installer, fails with ' +
        '--require-blockmaps and warns without it, ' +
        'nothing is expected while differential is off, a .deb is never asked for one, and a ' +
        'macOS feed, a released feed that differs from the build, an upload whose bytes do not ' +
        'hash to its feed or to the digest the build recorded, a .dmg with no digest in that ' +
        'record, a .dmg GitHub reports no digest of its own for (hashed from the upload, so only ' +
        'swapped bytes fail), missing feeds, bad sha512, unknown installers, a wrong owner and version ' +
        'drift fail; a draft read from the release list passes, while one that still carries ' +
        'the macOS feed, or that neither lookup serves, fails; and the drop step in release.yml ' +
        'deletes that feed through its REST lookup, then finds nothing to drop, and warns ' +
        'rather than failing when the delete is refused; and the draft step creates a draft for a ' +
        'new tag, attaches to one that is still a draft, and refuses a tag whose release is already ' +
        'published, so re-pushing a tag cannot overwrite live installers; and the publish job\'s ' +
        'collection keeps the newest attempt of each artifact, so a full re-run is read from the ' +
        'attempt that built the assets on the draft, while refusing two artifacts that would ' +
        'overwrite one another on a filename; and the live check refuses a release /releases/latest ' +
        'does not name (a publish that left --latest off), one marked prerelease or draft, and one ' +
        'the endpoint cannot answer for, while handing a visible release to the guard with the record ' +
        'its build run kept — both DMGs verified against it, from the newer run that kept nothing or ' +
        'from --built, and a release whose build kept no record failing rather than noting the DMGs ' +
        "unverified; and the newest attempt is the one read when a run kept several, so a re-run's " +
        "suffixed artifacts are collected the way the publish job collects them, and the guard's " +
        'refusal is passed on while tag-versus-package.json stays its rule.',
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
