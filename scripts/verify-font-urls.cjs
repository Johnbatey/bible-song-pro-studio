const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

/**
 * A font URL that starts with "/" is a font that never loads from the filesystem.
 *
 * The app is a file:// application. splash.html, display.html, remote.html and
 * the stylesheets under public/fonts are copied into dist byte for byte — Vite
 * never rewrites them — and Electron opens them off disk, where "/fonts/x.woff2"
 * is file:///fonts/x.woff2 and 404s. The face then falls back to whatever the
 * machine has installed, which is how two of these shipped: on the developer's
 * own machine, installed Inter looks close enough to bundled Inter.
 *
 * So the files that skip Vite must reach their faces relatively — against where
 * they land in dist, not where they sit in the source tree. A page at the root of
 * dist asks ./fonts/Face.woff2; a stylesheet inside dist/fonts asks ./Face.woff2,
 * because a stylesheet's URLs resolve against the stylesheet, not against the
 * page that linked it. The file list comes out of vite.config.ts, so a page added
 * to the copy plugin is covered without this list being remembered.
 */

const root = process.cwd();
const config = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
const rel = (file) => path.relative(root, file);

function listFrom(pattern, what) {
  const match = config.match(pattern);
  assert.ok(match, `vite.config.ts changed shape: could not find ${what}. Update this check with it.`);
  return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/* copy-html-assets: the pages it writes into dist as they stand, and the
   public/ directories it copies across. */
const pages = listFrom(/const files = (\[[^\]]*\])/, 'the copy-html-assets page list').map((name) => {
  const file = [path.join(root, name), path.join(root, 'public', name)].find((p) => fs.existsSync(p));
  assert.ok(file, `${name} is copied into dist but is neither at the root nor in public/`);
  return { file, shipped: name };
});

const copiedDirs = listFrom(/\[((?:'[^']+'[, ]*)+)\]\.forEach\(\(dir\)/, 'the asset directory list');

const stylesheets = [];
for (const dir of copiedDirs) {
  const base = path.join(root, 'public', dir);
  if (!fs.existsSync(base)) continue;
  (function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.css')) {
        const shipped = path.join(dir, path.relative(base, full)).split(path.sep).join('/');
        stylesheets.push({ file: full, shipped });
      }
    }
  })(base);
}

assert.ok(pages.length > 0, 'no pages copied into dist were found — this check would pass over nothing');
assert.ok(stylesheets.length > 0, 'no stylesheets copied into dist were found — this check would pass over nothing');

/* url(/fonts/…), href="/fonts/…", src='/fonts/…' and @import "/fonts/…". */
const ABSOLUTE = /(?:url\(\s*|(?:href|src)\s*=\s*|@import\s+)(['"]?)\/fonts\//;

/* Checked against both shapes, so a typo in the pattern cannot leave this file
   asserting nothing at all. */
assert.ok(
  ABSOLUTE.test("url('/fonts/InterVariable.woff2')") && ABSOLUTE.test('href="/fonts/brand-faces.css"'),
  'the root-absolute pattern stopped matching a root-absolute font URL',
);
const ABSOLUTE_ANY = new RegExp(ABSOLUTE.source, 'g');
const FACE_URL = /url\(\s*(['"]?)([^'")]+\.(?:woff2?|ttf|otf))\1\s*\)/g;

const absolute = [];
const relative = [];

for (const { file, shipped } of [...pages, ...stylesheets]) {
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
    if (line.match(ABSOLUTE_ANY)) absolute.push({ file, line: index + 1, text: line.trim().slice(0, 160) });
    for (const match of line.matchAll(FACE_URL)) relative.push({ file, shipped, target: match[2] });
  });
}

/* Where a URL points inside dist, and the source file that has to ship there.
   A target outside the copied directories is not this check's business. */
function shippedTarget({ shipped, target }) {
  const clean = target.split(/[?#]/)[0];
  return path.posix.normalize(path.posix.join(path.posix.dirname(shipped), clean));
}

function sourceFor(shippedPath) {
  const [head, ...rest] = shippedPath.split('/');
  return copiedDirs.includes(head) ? path.join(root, 'public', head, ...rest) : null;
}

const missing = [];
for (const ref of relative) {
  if (ref.target.startsWith('/')) continue; // reported as absolute above
  if (/^(?:data:|blob:|https?:)/.test(ref.target)) continue;
  const shippedPath = shippedTarget(ref);
  const source = sourceFor(shippedPath);
  if (!source || !fs.existsSync(source)) missing.push({ ...ref, shippedPath, source: source && rel(source) });
}

if (absolute.length > 0) {
  console.error('\nroot-absolute font URLs in files that are opened over file://:\n');
  for (const hit of absolute) console.error(`  ${rel(hit.file)}:${hit.line}\n    ${hit.text}`);
  console.error('\nThese resolve to file:///fonts/… and 404, so the face silently falls back.');
  console.error('Pages at the root of dist want ./fonts/Face.woff2; a stylesheet inside');
  console.error('dist/fonts wants ./Face.woff2 — it resolves against the stylesheet, not the page.\n');
}

if (missing.length > 0) {
  console.error('\nrelative font URLs that point at no shipped file:\n');
  for (const miss of missing) {
    console.error(`  ${rel(miss.file)}  ${miss.target}  →  dist/${miss.shippedPath}`
      + (miss.source ? `  (source ${miss.source})` : '  (not under a directory copied into dist)'));
  }
  console.error('');
}

assert.equal(absolute.length, 0, 'a file that skips Vite must ask for its faces relatively — see above');
assert.equal(missing.length, 0, 'a relative font URL must land on a file that ships — see above');

console.log(`Font URLs verified: ${pages.length + stylesheets.length} files copied into dist, `
  + 'none asking for /fonts/ absolutely and every relative face on disk.');
