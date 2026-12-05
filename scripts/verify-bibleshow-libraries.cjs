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
 * Every canonical book a library stores at its own book number has to resolve
 * to the name that library uses for it, and a handful of well-known references
 * have to read back that book's own verse text. A library was once read by list
 * position, which is how 'Psalms 23' came back as Nehemiah from a library that
 * lists its books in another order.
 *
 * The libraries are imported through the app's own importer into userData/bibles
 * and deleted again, so the check exercises the parse, store and read-back path
 * rather than a copy of it.
 */

const fs = require('fs');
const path = require('path');
const { CANONICAL_BOOKS } = require('../src/electron/bible-parsing.cjs');
const bible = require('../src/electron/bible-service.cjs');

const WELL_KNOWN = [
  ['Genesis', 1, 1],
  ['Psalms', 23, 1],
  ['John', 3, 16],
  ['Revelation', 22, 21],
  ['Ruth', 1, 16],
  ['2 John', 1, 1],
  ['Song of Solomon', 1, 1],
  ['1 Corinthians', 13, 4],
  ['Isaiah', 53, 5],
  ['Matthew', 5, 3],
];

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

      for (const [book, chapter, verseNumber] of WELL_KNOWN) {
        const own = nameByPosition.get(CANONICAL_BOOKS.find((b) => b.name === book).number);
        if (!own) continue;
        checks++;
        const parsed = bible.parseReference(`${book} ${chapter}`, res.versionId);
        if (!parsed || parsed.book !== own) {
          failures.push(`${file}: "${book} ${chapter}" -> ${parsed && parsed.book}, expected "${own}"`);
          continue;
        }
        const stored = (passages[own] || {})[String(chapter)] || {};
        /* Some libraries number verses in paragraphs (The Message has no 13:4),
           so an absent verse is that file's numbering, not a wrong book. */
        if (!stored[String(verseNumber)]) {
          notes.push(`${file}: ${book} ${chapter}:${verseNumber} is numbered differently in this library`);
          continue;
        }
        checks++;
        const read = bible.getChapter(res.versionId, parsed.book, chapter)
          .find((verse) => verse.verse === verseNumber);
        if (!read || read.text !== stored[String(verseNumber)]) {
          failures.push(`${file}: ${book} ${chapter}:${verseNumber} did not read back the verse this library stores`);
        }
      }

      console.log(`  ${file.padEnd(16)} ${res.versionId.padEnd(12)} ${String(Object.keys(passages).length).padStart(2)} books`);
    }
  } finally {
    imported.forEach((versionId) => { try { bible.deleteVersion(versionId); } catch (_) {} });
  }

  console.log(`\n${files.length} BibleShow libraries, ${checks} reference checks, ${failures.length} failures, ${notes.length} verses numbered differently`);
  notes.forEach((note) => console.log('  note ' + note));
  failures.slice(0, 40).forEach((failure) => console.log('  FAIL ' + failure));
  if (failures.length > 40) console.log(`  ... and ${failures.length - 40} more`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
