const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

/**
 * A font URL that starts with "/" is a font that never loads from the filesystem.
 *
 * The app is a file:// application. splash.html, display.html, remote.html and
 * the stylesheets under public/fonts are copied into dist byte for byte — Vite
 * never rewrites them — and Electron opens them off disk. There "/fonts/x.woff2"
 * is not a path in the app, it is a path at the root of the boot volume:
 * file:///fonts/x.woff2. The request 404s and the surface quietly sets itself
 * in whatever the machine has installed, which is the one thing a brand face
 * exists to prevent. Two of these survived unnoticed because installed Inter
 * looks close enough to bundled Inter on the developer's own machine.
 *
 * So: the files that skip Vite must reach their faces relatively. A page at the
 * root of dist asks for ./fonts/Face.woff2; a stylesheet inside dist/fonts asks
 * for ./Face.woff2, because a stylesheet's URLs resolve against the stylesheet
 * and not against the document that linked it. Both directions are checked here
 * — no root-absolute font URL, and every relative one lands on a file that is
 * really shipped.
 *
 * The list of files to check is read out of vite.config.ts rather than written
 * here, so a page added to the copy plugin is covered without anyone
 * remembering this script exists.
 */

const root = process.cwd();
const read = (file) => fs.readFileSync(file, 'utf8');
const rel = (file) => path.relative(root, file);

const config = read(path.join(root, 'vite.config.ts'));

function listFrom(pattern, what) {
  const match = config.match(pattern);
  assert.ok(match, `vite.config.ts changed shape: could not find ${what}. Update this check with it.`);
  return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/* copy-html-assets: the pages it writes into dist as they stand. */
const rawPages = listFrom(/const files = (\[[^\]]*\])/, 'the copy-html-assets page list');
/* copy-html-assets: the public/ directories it copies across. */
const copiedDirs = listFrom(/\[((?:'[^']+'[, ]*)+)\]\.forEach\(\(dir\)/, 'the asset directory list');

/* Every entry is a file plus where it lands inside dist, because that is what
   its relative URLs are measured against — not where the file happens to sit in
   the source tree. splash.html is at the repository root and asks for
   ./fonts/Face.woff2, which only exists once the page and public/fonts/ are side
   by side in dist. Reading those two layouts as the same one is exactly how the
   original bug was missed. */
const pages = rawPages.map((name) => {
  const atRoot = path.join(root, name);
  const inPublic = path.join(root, 'public', name);
  const file = fs.existsSync(atRoot) ? atRoot : inPublic;
  assert.ok(fs.existsSync(file), `${name} is copied into dist but is neither at the root nor in public/`);
  return { file, shipped: name };
});

const stylesheets = [];
for (const dir of copiedDirs) {
  const base = path.join(root, 'public', dir);
  if (!fs.existsSync(base)) continue;
  (function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.css')) {
        stylesheets.push({ file: full, shipped: path.join(dir, path.relative(base, full)) });
      }
    }
  })(base);
}

assert.ok(pages.length > 0, 'no pages copied into dist were found — this check would pass over nothing');
assert.ok(stylesheets.length > 0, 'no stylesheets copied into dist were found — this check would pass over nothing');

/* url(/fonts/…), href="/fonts/…", src='/fonts/…' and @import "/fonts/…". */
const ABSOLUTE = /(?:url\(\s*|(?:href|src)\s*=\s*|@import\s+)(['"]?)\/fonts\//;

/* Checked against a known-bad URL, so a typo in the pattern cannot leave this
   file asserting nothing at all. */
assert.ok(
  ABSOLUTE.test("url('/fonts/InterVariable.woff2')") && ABSOLUTE.test('href="/fonts/brand-faces.css"'),
  'the root-absolute pattern stopped matching a root-absolute font URL',
);

const REF = /url\(\s*(['"]?)([^'")]+\.(?:woff2?|ttf|otf))\1\s*\)/g;

const absolute = [];
const relative = [];

for (const { file, shipped } of [...pages, ...stylesheets]) {
  read(file).split('\n').forEach((line, index) => {
    const hits = line.match(new RegExp(ABSOLUTE.source, 'g'));
    if (hits) absolute.push({ file, line: index + 1, text: line.trim().slice(0, 160) });
    for (const match of line.matchAll(REF)) relative.push({ file, shipped, target: match[2] });
  });
}

/* Where a URL points inside dist, and then back to the file that has to ship
   there. Anything outside the copied directories is not this check's business. */
function shippedTarget({ shipped, target }) {
  const clean = target.split(/[?#]/)[0];
  return path.posix.normalize(path.posix.join(path.posix.dirname(shipped.split(path.sep).join('/')), clean));
}

function sourceFor(shippedPath) {
  const [head, ...rest] = shippedPath.split('/');
  if (!copiedDirs.includes(head)) return null;
  return path.join(root, 'public', head, ...rest);
}

const missing = [];
for (const ref of relative) {
  if (ref.target.startsWith('/')) continue; // reported as absolute above
  if (/^(?:data:|blob:|https?:)/.test(ref.target)) continue;
  const shippedPath = shippedTarget(ref);
  const source = sourceFor(shippedPath);
  if (!source || !fs.existsSync(source)) {
    missing.push({ ...ref, shippedPath, source: source && rel(source) });
  }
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

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
console.log(`Font URLs verified: ${count(pages.length, 'page', 'pages')} and `
  + `${count(stylesheets.length, 'stylesheet', 'stylesheets')} copied into dist, `
  + `none asking for /fonts/ absolutely and every relative face on disk.`);
