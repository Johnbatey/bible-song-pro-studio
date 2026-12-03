#!/usr/bin/env node
/* Writes a build output that looks like a finished electron-builder run for one
 * platform, so the release guard's --dist step can be rehearsed on a Windows or
 * Linux runner before a tag runs it for real. The shapes — metadata, artifact
 * names, app-update.yml, sparse files — come from
 * scripts/release-guard-fixtures.cjs, the same module the guard's own test uses,
 * so artifact naming and the publish target are read from package.json once.
 *
 * Usage: node scripts/make-release-guard-fixture.cjs <dir> win|linux|mac
 */
'use strict';

const path = require('node:path');

const {
  FILES,
  FEED,
  METADATA,
  RESOURCES,
  ROOT,
  SIZE,
  metadata,
  onDisk,
  sparse,
  text,
} = require('./release-guard-fixtures.cjs');

const [dir, platform] = process.argv.slice(2);
if (!dir || !FILES[platform]) {
  console.error(`usage: node scripts/make-release-guard-fixture.cjs <dir> ${Object.keys(FILES).join('|')}`);
  process.exit(1);
}

const out = path.resolve(ROOT, dir);
text(path.join(out, METADATA[platform]), metadata(FILES[platform]));
text(path.join(out, RESOURCES[platform], 'app-update.yml'), FEED);
for (const file of FILES[platform]) sparse(path.join(out, onDisk(file.suffix)), SIZE);

console.log(
  `Fixture for ${platform} in ${path.relative(ROOT, out) || '.'}: ` +
    `${METADATA[platform]}, ${FILES[platform].length} artifact(s), ${RESOURCES[platform]}`,
);
