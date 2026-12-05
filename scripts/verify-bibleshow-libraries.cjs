#!/usr/bin/env node
'use strict';

/* Reference resolution against real BibleShow libraries.
 *
 * The .bib files are copyrighted translations, so they cannot live in this
 * repository; this check reads whichever folder of them a machine has, and
 * skips cleanly without one.
 *
 *   node scripts/verify-bibleshow-libraries.cjs ~/Downloads/Bibleshow\ bibles
 *   BIBLESHOW_BIB_DIR=... npm run verify:bibleshow-libraries
 *
 * Every library is asked three things:
 *   - each canonical book resolves to the name that library uses for it;
 *   - the book a reference resolves to has the chapters the canon gives it,
 *     and its well-known verses sit where the canon puts them — facts that do
 *     not come from the library's own BibPosition, so a library whose book
 *     numbers are shifted cannot agree with itself;
 *   - those verses read back the text the library stores.
 *
 * The libraries are imported through the app's own importer into userData/bibles
 * and deleted again, so the check exercises the parse, store and read-back path
 * rather than a copy of it.
 */

const fs = require('fs');
const path = require('path');
const { CANONICAL_BOOKS } = require('../src/electron/bible-parsing.cjs');
const bible = require('../src/electron/bible-service.cjs');

/* Canon facts: language-free, and independent of the order a library keeps its
   books in. Each reference is the chapter and verse a well-known passage sits
   at. A chapter numbered in paragraphs (The Message) holds fewer verses than
   the canon gives it, so a verse such a library merges is reported, not failed.

   A library carrying the additions inside the book they belong to has a few
   chapters more than the Protestant count — RSV keeps Psalm 151 in Psalms — so
   the count is a floor with room for those, never a ceiling that a book of
   another size can slip under. */
const EXTRA_CHAPTERS = 3;

const CANON = [
  { book: 'Genesis', chapters: 50, refs: [[1, 1]] },
  { book: 'Ruth', chapters: 4, refs: [[1, 16]] },
  { book: 'Psalms', chapters: 150, refs: [[23, 1]] },
  { book: 'Song of Solomon', chapters: 8, refs: [[1, 1]] },
  { book: 'Isaiah', chapters: 66, refs: [[53, 5]] },
  { book: 'Matthew', chapters: 28, refs: [[5, 3]] },
  { book: 'John', chapters: 21, refs: [[1, 1], [3, 16]] },
  { book: '1 Corinthians', chapters: 16, refs: [[13, 4]] },
  { book: '2 John', chapters: 1, refs: [[1, 1]] },
  { book: 'Revelation', chapters: 22, refs: [[22, 21]] },
];

/* What a book is, is what its chapters say it is, so these expectations hold
   whatever number the library files the book under — the one thing a
   mis-numbered library cannot fake. `carried` is the canonical numbers the
   library's own structure claims, since a New Testament-only library is not
   asked about Genesis. */
function canonCheck({ label, versionId, passages, carried }) {
  const failures = [];
  const notes = [];
  let checks = 0;
  for (const { book, chapters, refs } of CANON) {
    const canonical = CANONICAL_BOOKS.find((entry) => entry.name === book);
    if (!carried.has(canonical.number)) continue;
    checks++;
    const resolved = bible.parseReference(`${book} 1`, versionId).book;
    const stored = passages[resolved] || {};
    const found = Object.keys(stored).length;
    if (found < chapters || found > chapters + EXTRA_CHAPTERS) {
      failures.push(`${label}: ${book} resolved to "${resolved}", which has ${found} chapters, not ${chapters}`);
      continue;
    }
    for (const [chapter, verse] of refs) {
      const passage = stored[String(chapter)] || {};
      checks++;
      if (!passage[String(verse)]) {
        notes.push(`${label}: ${book} ${chapter}:${verse} is numbered differently in this library`);
        continue;
      }
      checks++;
      const read = bible.getChapter(versionId, resolved, chapter)
        .find((entry) => entry.verse === verse);
      if (!read || read.text !== passage[String(verse)]) {
        failures.push(`${label}: ${book} ${chapter}:${verse} did not read back the verse this library stores`);
      }
    }
  }
  return { checks, failures, notes };
}

function bookNameOf(row) {
  return String(row.DisplayTitle || row.ListTitle || row.FullTitle || '').trim();
}

async function main() {
  const requested = process.argv[2] || process.env.BIBLESHOW_BIB_DIR || '';
  if (!requested) {
    console.log('BibleShow library check skipped: pass a folder of .bib files or set BIBLESHOW_BIB_DIR.');
    return;
  }
  const dir = path.resolve(requested);
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((file) => path.extname(file).toLowerCase() === '.bib').sort()
    : [];
  if (!files.length) {
    console.error(`No .bib libraries in ${dir}`);
    process.exit(1);
  }

  const { default: MDBReader } = await import('mdb-reader');
  const imported = [];
  const failures = [];
  const notes = [];
  let checks = 0;

  try {
    for (const file of files) {
      const filePath = path.join(dir, file);
      const db = new MDBReader(fs.readFileSync(filePath));
      const structure = db.getTable('Structure').getData();
      /* The library's own book name for its own book number, read straight from
         the table so that the expectation does not come from the code under
         test. */
      const nameByPosition = new Map();
      structure.forEach((row) => {
        const position = Number(row.BibPosition);
        const name = bookNameOf(row);
        if (position && name) nameByPosition.set(position, name);
      });
      const passages = bible.bibleShowData({
        info: {},
        structure,
        verses: db.getTable('Bible').getData(),
      }, 'CHECK').bibleData;

      const res = await bible.importBibleFile({ filePath, overwrite: true });
      if (!res || !res.ok) {
        failures.push(`${file}: import failed (${(res && res.error) || 'no result'})`);
        continue;
      }
      imported.push(res.versionId);

      for (const canonical of CANONICAL_BOOKS) {
        const own = nameByPosition.get(canonical.number);
        if (!own) continue;
        checks++;
        const parsed = bible.parseReference(`${canonical.name} 1`, res.versionId);
        if (!parsed || parsed.book !== own) {
          failures.push(`${file}: "${canonical.name} 1" -> ${parsed && parsed.book}, this library calls it "${own}"`);
        } else if (!bible.getChapter(res.versionId, canonical.name, 1).length) {
          failures.push(`${file}: "${canonical.name} 1" found ${own} but read no verses`);
        }
      }

      const oracle = canonCheck({
        label: file,
        versionId: res.versionId,
        passages,
        carried: new Set(nameByPosition.keys()),
      });
      checks += oracle.checks;
      failures.push(...oracle.failures);
      notes.push(...oracle.notes);

      console.log(`  ${file.padEnd(16)} ${res.versionId.padEnd(12)} ${String(Object.keys(passages).length).padStart(2)} books`);
    }
  } finally {
    imported.forEach((versionId) => { try { bible.deleteVersion(versionId); } catch (_) {} });
  }

  console.log(`\n${files.length} BibleShow libraries, ${checks} checks, ${failures.length} failures, ${notes.length} verses numbered differently`);
  notes.forEach((note) => console.log('  note ' + note));
  failures.slice(0, 40).forEach((failure) => console.log('  FAIL ' + failure));
  if (failures.length > 40) console.log(`  ... and ${failures.length - 40} more`);
  if (failures.length) process.exit(1);
}

module.exports = { CANON, canonCheck };

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
