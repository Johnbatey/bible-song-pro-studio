#!/usr/bin/env node
/* Writes a build output that looks like a finished electron-builder run for one
 * platform, so the release guard's --dist step can be rehearsed on a Windows or
 * Linux runner before a tag runs it for real. The shapes — metadata, artifact
 * names, app-update.yml, sparse files — come from
 * scripts/release-guard-fixtures.cjs, the same module the guard's own test uses,
 * so artifact naming and the publish target are read from package.json once.
 *
 * macOS is included because its DMG target writes a latest-mac.yml too, so
 * --dist mac has a real shape to check. Windows gets the .blockmap files that
 * nsis.differentialPackage makes the build write.
 *
 * Usage: node scripts/make-release-guard-fixture.cjs <dir> win|linux|mac
 */
'use strict';

const path = require('node:path');

const {
  FEEDS,
  FILES,
  FEED,
  RESOURCES,
  ROOT,
  SIZE,
  metadata,
  produced,
  sparse,
  text,
} = require('./release-guard-fixtures.cjs');

const [dir, platform] = process.argv.slice(2);
if (!dir || !FILES[platform]) {
  console.error('usage: node scripts/make-release-guard-fixture.cjs <dir> win|linux|mac');
  process.exit(1);
}

const out = path.resolve(ROOT, dir);
text(path.join(out, FEEDS[platform]), metadata(FILES[platform]));
text(path.join(out, RESOURCES[platform], 'app-update.yml'), FEED);
for (const name of produced(platform)) sparse(path.join(out, name), SIZE);

console.log(
  `Fixture for ${platform} in ${path.relative(ROOT, out) || '.'}: ` +
    `${FEEDS[platform]}, ${produced(platform).length} artifact(s), ${RESOURCES[platform]}`,
);
