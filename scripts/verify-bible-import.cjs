const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const initSqlJs = require('sql.js');
const { importBibleFile, bibleShowData, getVersions, getChapter, search, deleteVersion, repairStoredBookNumbers, parseReference } = require('../src/electron/bible-service.cjs');

const userDir = path.join(__dirname, '../userData/bibles');
const { canonCheck } = require('./verify-bibleshow-libraries.cjs');

const TESTS = ['NIV_TEST', 'SQLITE_TEST', 'JP_TEST', 'LEGACY_TEST', 'EWB_TEST', 'KJV_EWB', 'XML_MODULE_TEST', 'KHMER_XML_TEST', 'SHARED_XML_TEST', 'ORDER_TEST', 'ORDER_RESET_TEST', 'SHIFT_TEST'];

/* An EasyWorship "Bible plugin": a header row, one books row and one zlib stream
   per book. A verse's 8-byte verse_info record holds its place in the stream and
   its length (characters, not bytes), then the verse, chapter, book and
   translation numbers scaled by 4, 4, 4 and 2. The stream opens with the
   translation id, and every verse ends with a space. */
function buildEasyWorshipBible(SQL, { id, name, abbreviation, language, books }) {
  /* Only what the reader reads: the header, book names and per-verse records. */
  const db = new SQL.Database();
  db.run('CREATE TABLE header (rowid INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, id INT8 NOT NULL, key INT8 NOT NULL, name TEXT NOT NULL, abbrev_name TEXT NOT NULL, lang_code TEXT NOT NULL, plugin_version INT8 NOT NULL, format_version INT8 NOT NULL, copyright TEXT NULL, license TEXT NULL);');
  db.run('CREATE TABLE books (rowid INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, name TEXT NOT NULL, abbrev_name TEXT NOT NULL, alt_name TEXT NULL, book_info BLOB NULL, verse_info BLOB);');
  db.run('CREATE TABLE streams (rowid INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, stream BLOB NOT NULL);');
  db.run('INSERT INTO header (id, key, name, abbrev_name, lang_code, plugin_version, format_version) VALUES (?, 0, ?, ?, ?, 1, 1);',
    [String(id), name, abbreviation, language]);

  books.forEach((book, bookIndex) => {
    const bookNumber = book.number || bookIndex + 1;
    let stream = String.fromCharCode(0) + String.fromCharCode(id);
    const verseInfo = [];
    book.chapters.forEach((verses, chapterIndex) => {
      verses.forEach((text, verseIndex) => {
        const start = stream.length - 2;
        const packed = start * 1024 + text.length + 1;
        const verse = (verseIndex + 1) * 4;
        verseInfo.push(
          packed & 0xff, (packed >> 8) & 0xff, (packed >> 16) & 0xff, (packed >>> 24) & 0xff,
          verse & 0xff,
          ((chapterIndex + 1) * 4 + (verse >> 8)) & 0xff,
          (bookNumber * 4) & 0xff,
          (id * 2) & 0xff,
        );
        stream += text + ' ';
      });
    });
    db.run('INSERT INTO books (name, abbrev_name, alt_name, verse_info) VALUES (?, ?, ?, ?);',
      [book.name, book.name.slice(0, 3), book.altName || '', Uint8Array.from(verseInfo)]);
    db.run('INSERT INTO streams (stream) VALUES (?);', [new Uint8Array(zlib.deflateSync(Buffer.from(stream, 'utf8')))]);
  });

  const bytes = Buffer.from(db.export());
  db.close();
  return bytes;
}

function cleanUserDataBibles() {
  if (!fs.existsSync(userDir)) return;
  fs.readdirSync(userDir).forEach((f) => {
    if (TESTS.some((id) => f.startsWith(id)) || f === 'KJV.json') {
      try { fs.unlinkSync(path.join(userDir, f)); } catch (_) {}
    }
  });
}

async function run() {
  console.log('Testing custom Bible translation import, SQLite import, and refusal handling...');
  cleanUserDataBibles();

  const tmpDir = path.join(__dirname, '../scratch/test_bible_import');
  fs.mkdirSync(tmpDir, { recursive: true });

  const customBibleFile = path.join(tmpDir, 'NIV_Custom.json');
  const biblePayload = {
    id: 'NIV_TEST',
    name: 'New International Version (Test)',
    books: {
      Genesis: {
        '1': {
          '1': 'In the beginning God created the heavens and the earth.',
        },
      },
    },
  };
  fs.writeFileSync(customBibleFile, JSON.stringify(biblePayload, null, 2), 'utf8');

  // Test 1: First import (new translation)
  const res1 = await importBibleFile({ filePath: customBibleFile });
  assert.strictEqual(res1.ok, true, 'First import should succeed');
  assert.strictEqual(res1.imported, true, 'First import should mark as imported');
  assert.strictEqual(res1.versionId, 'NIV_TEST');

  // Verify it appears in getVersions
  const versions1 = getVersions();
  const found1 = versions1.find((v) => v.id === 'NIV_TEST');
  assert.ok(found1, 'Imported version should be listed in getVersions');
  assert.strictEqual(found1.name, 'New International Version (Test)');
  assert.strictEqual(found1.isUser, true, 'Imported version must be marked isUser, or the panel hides Delete');

  // Test 2: Re-import without overwrite flag (should report exists: true)
  const res2 = await importBibleFile({ filePath: customBibleFile });
  assert.strictEqual(res2.ok, true, 'Re-import check should succeed');
  assert.strictEqual(res2.exists, true, 'Re-import should detect existing translation');
  assert.strictEqual(res2.versionId, 'NIV_TEST');

  // Test 3: Re-import WITH overwrite flag (should overwrite)
  const res3 = await importBibleFile({ filePath: customBibleFile, overwrite: true });
  assert.strictEqual(res3.ok, true, 'Overwrite import should succeed');
  assert.strictEqual(res3.imported, true, 'Overwrite import should mark as imported');

  // Test 4: SQLite import, OpenLP shape (book_number + separate names table)
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run('CREATE TABLE book (book_number INTEGER PRIMARY KEY, book_name TEXT);');
  db.run('CREATE TABLE verse (book_number INTEGER, chapter INTEGER, verse INTEGER, text TEXT);');
  db.run("INSERT INTO book VALUES (43, 'John');");
  db.run("INSERT INTO verse VALUES (43, 3, 16, 'For God so loved the world, that he gave his only begotten Son.');");
  db.run("INSERT INTO verse VALUES (43, 3, 17, 'For God sent not his Son into the world to condemn the world.');");
  const sqlitePath = path.join(tmpDir, 'SQLITE_TEST.sqlite');
  fs.writeFileSync(sqlitePath, Buffer.from(db.export()));
  db.close();

  const res4 = await importBibleFile({ filePath: sqlitePath });
  assert.strictEqual(res4.ok, true, 'SQLite import should succeed: ' + (res4.error || ''));
  assert.strictEqual(res4.versionId, 'SQLITE_TEST');
  const sqliteVersion = getVersions().find((v) => v.id === 'SQLITE_TEST');
  assert.ok(sqliteVersion && sqliteVersion.isUser, 'SQLite import should be listed as a user version');
  const john3 = getChapter('SQLITE_TEST', 'John', 3);
  assert.strictEqual(john3.length, 2, 'SQLite verses should be readable through getChapter');
  assert.match(john3[0].text, /For God so loved the world/, 'Verse text should survive the import');

  /* CSV: the file picker has always offered .csv, so a CSV Bible must import.
     It used to be handed to the JSON parser, which answered "Unexpected token".
     The row text carries commas and the file carries CRLF, as real exports do. */
  const csvPath = path.join(tmpDir, 'CSV_TEST.csv');
  fs.writeFileSync(csvPath,
    'Book,Chapter,Verse,Text\r\n'
    + 'Ruth,1,16,"And Ruth said, Intreat me not to leave thee, nor to return from following after thee."\r\n'
    + 'Ruth,1,17,"Where thou diest, will I die, and there will I be buried."\r\n',
    'utf8');
  const resCsv = await importBibleFile({ filePath: csvPath });
  assert.strictEqual(resCsv.ok, true, 'CSV import should succeed: ' + (resCsv.error || ''));
  assert.strictEqual(resCsv.versionId, 'CSV_TEST');
  const ruth = getChapter('CSV_TEST', 'Ruth', 1);
  assert.strictEqual(ruth.length, 2, 'CSV verses should be readable through getChapter');
  assert.match(ruth[0].text, /Intreat me not to leave thee/, 'quoted CSV text with commas must survive');

  // Test 5: a file whose id collides with a bundled translation is refused, not written
  const kjvFile = path.join(tmpDir, 'KJV.xml');
  fs.writeFileSync(kjvFile, '<bible><b n="Genesis"><c n="1"><v n="1">In the beginning</v></c></b></bible>', 'utf8');
  const res5 = await importBibleFile({ filePath: kjvFile });
  assert.strictEqual(res5.ok, false, 'Importing over a bundled id should be refused');
  assert.match(res5.error, /built-in/, 'Refusal should explain that the translation is built in');
  assert.strictEqual(fs.existsSync(path.join(userDir, 'KJV.json')), false, 'Refused import must not leave a dead file behind');

  // Test 6: an orphan written before that refusal is visible and removable
  fs.mkdirSync(userDir, { recursive: true });
  const orphan = path.join(userDir, 'KJV.json');
  fs.writeFileSync(orphan, JSON.stringify({ id: 'KJV', name: 'Stranded KJV', books: { Genesis: { '1': { '1': 'x' } } } }), 'utf8');
  const kjvMeta = getVersions().find((v) => v.id === 'KJV');
  assert.strictEqual(kjvMeta.hasUserCopy, true, 'A colliding user file should be reported on the bundled entry');
  assert.strictEqual(kjvMeta.isUser, false, 'The bundled text is still the one in use');
  const del = deleteVersion('KJV');
  assert.strictEqual(del.ok, true, 'The stranded copy should be deletable');
  assert.strictEqual(del.removedUserCopyOnly, true, 'Deleting it must be reported as removing only the copy');
  assert.strictEqual(fs.existsSync(orphan), false, 'The stranded file should be gone');
  assert.strictEqual(getVersions().find((v) => v.id === 'KJV').hasUserCopy, false, 'The mark should clear with the file');

  // Test 7: a Zefania n attribute holding a book name ("1 Samuel") is a name, not a number
  const jpFile = path.join(tmpDir, 'JP_TEST.xml');
  fs.writeFileSync(jpFile, `<bible translation="Japanese CO1955 Test">
  <BIBLEBOOK n="1 Samuel"><CHAPTER cnumber="1"><VERS vnumber="1">サムエル記上の一節</VERS></CHAPTER></BIBLEBOOK>
  <BIBLEBOOK n="2 Samuel"><CHAPTER cnumber="1"><VERS vnumber="1">サムエル記下の一節</VERS></CHAPTER></BIBLEBOOK>
</bible>`, 'utf8');
  const res7 = await importBibleFile({ filePath: jpFile });
  assert.strictEqual(res7.ok, true, 'Named-book XML import should succeed: ' + (res7.error || ''));
  const jpSaved = JSON.parse(fs.readFileSync(path.join(userDir, 'JP_TEST.json'), 'utf8'));
  const jpFirst = jpSaved.localizedBookNames.find((b) => b.name === 'サムエル記上');
  const jpSecond = jpSaved.localizedBookNames.find((b) => b.name === 'サムエル記下');
  assert.ok(jpFirst && jpSecond, 'Japanese book names should be recorded');
  assert.strictEqual(jpFirst.number, 9, 'n="1 Samuel" must map to 1 Samuel, not Genesis');
  assert.strictEqual(jpFirst.code, '1SA');
  assert.strictEqual(jpSecond.number, 10, 'n="2 Samuel" must map to 2 Samuel, not Exodus');
  assert.strictEqual(jpSecond.code, '2SA');

  // The bilingual view hands the localized book name to the English translation.
  const crossMapped = getChapter('KJV', 'サムエル記上', 1);
  assert.ok(crossMapped.length > 0, 'A localized book name should resolve in another translation');
  assert.strictEqual(crossMapped[0].book, '1 Samuel', 'Localized 1 Samuel must pair with English 1 Samuel');

  // Test 8: translations imported before the book-name fix get their stored numbers corrected
  fs.writeFileSync(path.join(userDir, 'LEGACY_TEST.json'), JSON.stringify({
    id: 'LEGACY_TEST',
    name: 'Legacy import',
    books: { '1 Samuel': { '1': { '1': 'legacy verse' } } },
    localizedBookNames: [
      { number: 1, code: 'GEN', name: '1 Samuel' },
      { number: 1, code: 'GEN', name: 'サムエル記上' },
    ],
  }, null, 2), 'utf8');
  repairStoredBookNumbers();
  const legacy = JSON.parse(fs.readFileSync(path.join(userDir, 'LEGACY_TEST.json'), 'utf8'));
  assert.deepStrictEqual(legacy.localizedBookNames[0], { number: 9, code: '1SA', name: '1 Samuel' }, 'A stored English book name should recover its number');
  assert.deepStrictEqual(legacy.localizedBookNames[1], { number: 9, code: '1SA', name: 'サムエル記上' }, 'A stored local book name should recover its number from the language tables');

  // Test 9: an EasyWorship .ewb plugin reads back verse by verse
  const ewbPath = path.join(tmpDir, 'EWB_TEST.ewb');
  fs.writeFileSync(ewbPath, buildEasyWorshipBible(SQL, {
    id: 200,
    name: 'EasyWorship Test Bible',
    abbreviation: 'EWT',
    language: 'EN',
    books: [
      {
        name: 'Genesis',
        chapters: [
          ['In the beginning God created the heaven and the earth.', 'And the earth was without form, and void.'],
          ['Thus the heavens and the earth were finished.'],
        ],
      },
      { name: 'Kejadian', altName: 'Exodus', number: 2, chapters: [['Now these are the names.']] },
    ],
  }));
  const resEwb = await importBibleFile({ filePath: ewbPath });
  assert.strictEqual(resEwb.ok, true, 'EasyWorship import should succeed: ' + (resEwb.error || ''));
  assert.strictEqual(resEwb.versionId, 'EWB_TEST');
  assert.strictEqual(resEwb.versionName, 'EasyWorship Test Bible', 'the plugin names its translation');
  const ewbMeta = getVersions().find((v) => v.id === 'EWB_TEST');
  assert.ok(ewbMeta && ewbMeta.isUser, 'an imported plugin is a user version');
  assert.strictEqual(ewbMeta.abbreviation, 'EWT', 'the plugin abbreviation is listed, not one guessed from the name');
  assert.strictEqual(ewbMeta.language, 'en');
  assert.deepStrictEqual(
    getChapter('EWB_TEST', 'Genesis', 1).map((v) => v.text),
    ['In the beginning God created the heaven and the earth.', 'And the earth was without form, and void.']);
  assert.strictEqual(getChapter('EWB_TEST', 'Genesis', 1)[0].reference, 'Genesis 1:1');
  assert.deepStrictEqual(getChapter('EWB_TEST', 'Genesis', 2).map((v) => v.text), ['Thus the heavens and the earth were finished.']);
  const ewbSaved = JSON.parse(fs.readFileSync(path.join(userDir, 'EWB_TEST.json'), 'utf8'));
  assert.deepStrictEqual(ewbSaved.localizedBookNames.find((b) => b.name === 'Kejadian'), { number: 2, code: 'EXO', name: 'Kejadian' });
  assert.ok(getChapter('EWB_TEST', 'Exodus', 1).length === 1, 'an English name finds the book the plugin spells its own way');

  // Test 10: a plugin named after a bundled translation is kept under its own id
  const kjvEwbPath = path.join(tmpDir, 'KJV.ewb');
  fs.writeFileSync(kjvEwbPath, buildEasyWorshipBible(SQL, {
    id: 17,
    name: 'King James Version',
    abbreviation: 'KJV',
    language: 'EN',
    books: [{ name: 'Genesis', chapters: [['In the beginning the plugin text runs.']] }],
  }));
  const resKjvEwb = await importBibleFile({ filePath: kjvEwbPath });
  assert.strictEqual(resKjvEwb.ok, true, 'KJV.ewb should import rather than be refused: ' + (resKjvEwb.error || ''));
  assert.strictEqual(resKjvEwb.versionId, 'KJV_EWB');
  assert.match(getChapter('KJV_EWB', 'Genesis', 1)[0].text, /plugin text/);
  const resKjvEwbAgain = await importBibleFile({ filePath: kjvEwbPath });
  assert.strictEqual(resKjvEwbAgain.exists, true);
  assert.strictEqual(resKjvEwbAgain.versionId, 'KJV_EWB', 'a second import finds the copy, not the bundled text it shares a name with');

  // Test 11: the older binary .ewb is refused with a reason, not handed to the JSON parser
  const legacyEwbPath = path.join(tmpDir, 'LEGACY_EWB.ewb');
  fs.writeFileSync(legacyEwbPath, Buffer.concat([Buffer.from('EasyWorship Bible Text'), Buffer.alloc(64)]));
  const resLegacyEwb = await importBibleFile({ filePath: legacyEwbPath });
  assert.strictEqual(resLegacyEwb.ok, false, 'the old binary format cannot be read');
  assert.match(resLegacyEwb.error, /old EasyWorship Bible format/);

  // Test 12: a bible module names its books only by number
  const moduleXmlPath = path.join(tmpDir, 'XML_MODULE_TEST.xml');
  fs.writeFileSync(moduleXmlPath, [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<bible translation="English KJV" status="Public Domain">',
    '  <testament name="Old">',
    '    <book number="1">',
    '      <chapter number="1">',
    '        <verse number="1">In the beginning God created the heaven and the earth.</verse>',
    '        <verse number="2">And the earth was without form, and void.</verse>',
    '      </chapter>',
    '      <chapter number="2">',
    '        <verse number="1">Thus the heavens and the earth were finished.</verse>',
    '      </chapter>',
    '    </book>',
    '    <book number="2">',
    '      <chapter number="1">',
    '        <verse number="1">Now these are the names of the children of Israel.</verse>',
    '      </chapter>',
    '    </book>',
    '  </testament>',
    '</bible>',
  ].join('\n'), 'utf8');
  const resModule = await importBibleFile({ filePath: moduleXmlPath });
  assert.strictEqual(resModule.ok, true, 'a numbered bible module should import: ' + (resModule.error || ''));
  assert.strictEqual(resModule.versionId, 'XML_MODULE_TEST');
  assert.strictEqual(resModule.versionName, 'English KJV');
  const moduleMeta = getVersions().find((v) => v.id === 'XML_MODULE_TEST');
  assert.deepStrictEqual(moduleMeta.books.map((b) => b.name), ['Genesis', 'Exodus'], 'the book numbers name the canonical books');
  assert.strictEqual(moduleMeta.abbreviation, 'KJV', 'the version named inside the title is the label, not the language initials');
  assert.deepStrictEqual(
    getChapter('XML_MODULE_TEST', 'Genesis', 1).map((v) => v.text),
    ['In the beginning God created the heaven and the earth.', 'And the earth was without form, and void.']);
  assert.strictEqual(getChapter('XML_MODULE_TEST', 'Genesis', 2)[0].reference, 'Genesis 2:1');

  // Test 13: two books a language table spells apart stay two books
  const khmerPath = path.join(tmpDir, 'KHMER_XML_TEST.xml');
  fs.writeFileSync(khmerPath, [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<bible translation="Khmer Bible Test">',
    '  <book number="60"><chapter number="1"><verse number="1">Peter, an apostle of Jesus Christ.</verse></chapter></book>',
    '  <book number="61"><chapter number="1"><verse number="1">Simon Peter, a servant and an apostle.</verse></chapter></book>',
    '</bible>',
  ].join('\n'), 'utf8');
  const resKhmer = await importBibleFile({ filePath: khmerPath });
  assert.strictEqual(resKhmer.ok, true, 'the Khmer module should import: ' + (resKhmer.error || ''));
  const khmerMeta = getVersions().find((v) => v.id === 'KHMER_XML_TEST');
  assert.strictEqual(khmerMeta.books.length, 2, 'both Peters survive the table that spells them alike');
  assert.strictEqual(getChapter('KHMER_XML_TEST', '1 Peter', 1)[0].text, 'Peter, an apostle of Jesus Christ.');
  assert.strictEqual(getChapter('KHMER_XML_TEST', '2 Peter', 1)[0].text, 'Simon Peter, a servant and an apostle.');

  // Test 14: a BibleShow .bib library's rows become verses, markup and all
  const show = bibleShowData({
    info: { BibleFullName: 'BibleShow Test Bible', BibleShortName: 'BST', Language: 'English' },
    structure: [
      { BibPosition: 1, DisplayTitle: 'Genesis', ListTitle: 'Genesis' },
      { BibPosition: 8, DisplayTitle: 'Rut', ListTitle: 'Rut' },
      /* Dangme spells Psalms 'La', a word that also matches Lamentations, so the
         library's own book number has to place it. */
      { BibPosition: 19, DisplayTitle: 'La', ListTitle: 'La' },
      { BibPosition: 67, DisplayTitle: 'Tobit', ListTitle: 'Tobit' },
    ],
    verses: [
      { Book: 1, Chapter: 1, Verse: 1, Scripture: 'In the beginning <i>God</i> created<br>the heaven and the earth.' },
      { Book: 8, Chapter: 1, Verse: 16, Scripture: 'And she said, &quot;Who art thou?&quot;' },
      { Book: 67, Chapter: 1, Verse: 1, Scripture: 'The book of the words of Tobit.' },
      { Book: 1, Chapter: 1, Verse: 2, Scripture: '   ' },
    ],
  }, 'FALLBACK');
  assert.strictEqual(show.name, 'BibleShow Test Bible', 'the library names its translation');
  assert.strictEqual(show.abbreviation, 'BST', 'and its own abbreviation');
  assert.strictEqual(show.language, 'english');
  assert.deepStrictEqual(Object.keys(show.bibleData), ['Genesis', 'Rut', 'Tobit'], 'books past the canon are kept');
  assert.strictEqual(show.bibleData.Genesis['1']['1'], 'In the beginning God created the heaven and the earth.');
  assert.strictEqual(show.bibleData.Rut['1']['16'], 'And she said, "Who art thou?"');
  assert.strictEqual(show.bibleData.Genesis['1']['2'], undefined, 'a verse of whitespace is not a verse');
  assert.deepStrictEqual(show.localizedBookNames.find((b) => b.name === 'Rut'), { number: 8, code: 'RUT', name: 'Rut' });
  assert.deepStrictEqual(show.localizedBookNames.find((b) => b.name === 'La'), { number: 19, code: 'PSA', name: 'La' },
    'the library\'s book number, not a name that happens to match another book, places a localized book');

  // Test 15: no language table gives two books the same name
  const { BIBLE_BOOK_TRANSLATIONS } = require('../src/electron/bible-translations.cjs');
  const collisions = [];
  Object.entries(BIBLE_BOOK_TRANSLATIONS).forEach(([language, table]) => {
    const seen = new Map();
    Object.entries(table || {}).forEach(([number, name]) => {
      const key = String(name).trim().toLowerCase();
      if (seen.has(key)) collisions.push(`${language}: ${JSON.stringify(name)} for ${seen.get(key)} and ${number}`);
      else seen.set(key, number);
    });
  });
  assert.deepStrictEqual(collisions, [], 'two books sharing one localized name import as one book');

  // Test 16: a file that spells two books alike still imports both, the second
  // under its English name, so its verses are neither merged nor lost
  const sharedPath = path.join(tmpDir, 'SHARED_XML_TEST.xml');
  fs.writeFileSync(sharedPath, [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<bible translation="Shared Name Test">',
    '  <book bnumber="63" bname="2 John"><chapter number="1"><verse number="1">The elder unto the elect lady.</verse></chapter></book>',
    '  <book bnumber="64" bname="2 John"><chapter number="1"><verse number="1">The elder unto the wellbeloved Gaius.</verse></chapter></book>',
    '</bible>',
  ].join('\n'), 'utf8');
  const resShared = await importBibleFile({ filePath: sharedPath });
  assert.strictEqual(resShared.ok, true, 'the module that repeats a book name should import: ' + (resShared.error || ''));
  const sharedMeta = getVersions().find((v) => v.id === 'SHARED_XML_TEST');
  assert.deepStrictEqual(sharedMeta.books.map((b) => b.name), ['2 John', '3 John'],
    'the second book keeps its own English name instead of sharing 2 John');
  assert.strictEqual(getChapter('SHARED_XML_TEST', '2 John', 1)[0].text, 'The elder unto the elect lady.');
  assert.strictEqual(getChapter('SHARED_XML_TEST', '3 John', 1)[0].text, 'The elder unto the wellbeloved Gaius.',
    'the second book\'s verses must not land in the first');

  // Test 17: a library whose books are not in canonical order resolves a
  // canonical reference to the book it actually stores, not to whatever sits in
  // that place in its list
  const orderBooks = [
    'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth',
    '1 Samuel', '2 Samuel', '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra',
    'Esther', 'Job', 'Nnwom', 'Nehemiah', 'Song of Songs',
  ];
  const orderBooksData = Object.fromEntries(orderBooks.map((name) => [name, { '1': { '1': `${name} 1:1` } }]));
  delete orderBooksData.Nnwom['1'];
  orderBooksData.Nnwom['23'] = { '1': 'Awurade ne me hwɛfo.', '2': 'He ma me da.', '3': 'O nsen me kra.', '4': 'Mpo ano.', '5': 'Me didi.', '6': 'Nokware.' };
  orderBooksData.Nnwom['24'] = { '1': 'Asase ne ne ma nyinaa yɛ Awurade dea.' };
  const orderPath = path.join(userDir, 'ORDER_TEST.json');
  fs.writeFileSync(orderPath, JSON.stringify({
    id: 'ORDER_TEST',
    name: 'File Order Test',
    abbreviation: 'FOT',
    /* Recorded as the BibleShow reader records them: the library's own spelling,
       so a localized book is not mistaken for one that sits in its place. */
    localizedBookNames: [{ number: 19, code: 'PSA', name: 'Nnwom' }],
    books: orderBooksData,
  }, null, 2), 'utf8');
  /* Anything that writes into the bibles folder rebuilds the index, as the
     app's own import does; a stale index would hide the file just written. */
  const resetFile = path.join(tmpDir, 'ORDER_RESET.json');
  fs.writeFileSync(resetFile, JSON.stringify({ id: 'ORDER_RESET_TEST', name: 'Order Reset Test', books: { Genesis: { '1': { '1': 'In the beginning.' } } } }), 'utf8');
  const resetRes = await importBibleFile({ filePath: resetFile });
  assert.strictEqual(resetRes.ok, true, 'the index reset should import: ' + (resetRes.error || ''));

  assert.strictEqual(parseReference('Nehemiah 1', 'ORDER_TEST').book, 'Nehemiah', 'a book keeps its own name');
  assert.strictEqual(parseReference('Psalms 23', 'ORDER_TEST').book, 'Nnwom',
    'Psalms must resolve to the library\'s own name, not to the book in its 19th place');
  assert.strictEqual(getChapter('ORDER_TEST', 'Psalms', 23).length, 6, 'and that book answers with Psalm 23');
  assert.strictEqual(parseReference('Psalm 23', 'ORDER_TEST').book, 'Nnwom', 'either spelling finds it');
  assert.strictEqual(parseReference('Song of Solomon 1', 'ORDER_TEST').book, 'Song of Songs',
    'a book named the other way is still that book');
  assert.strictEqual(parseReference('Song of Songs 1', 'ORDER_TEST').book, 'Song of Songs');
  assert.strictEqual(parseReference('Psalms 23', 'KJV').book, 'Psalms', 'a bundled translation keeps its own name');
  assert.deepStrictEqual(
    search('ORDER_TEST', 'Psalms 23-24', 20).map((v) => `${v.chapter}:${v.verse}`),
    ['23:1', '23:2', '23:3', '23:4', '23:5', '23:6', '24:1'],
    'a chapter range reads on into the next chapter of the book this library spells its own way');

  // Test 18: a library whose book numbers are shifted agrees with itself and is
  // still wrong, so the name check cannot see it — the content oracle can
  const shiftStructure = [
    { BibPosition: 16, DisplayTitle: 'Nnwom', ListTitle: 'Nnwom' },
    { BibPosition: 19, DisplayTitle: 'Nehemiah', ListTitle: 'Nehemiah' },
  ];
  const shiftVerses = [];
  for (let shiftedChapter = 1; shiftedChapter <= 150; shiftedChapter += 1) {
    shiftVerses.push({ Book: 16, Chapter: shiftedChapter, Verse: 1, Scripture: `Nnwom ${shiftedChapter}:1` });
  }
  for (let shiftedChapter = 1; shiftedChapter <= 13; shiftedChapter += 1) {
    shiftVerses.push({ Book: 19, Chapter: shiftedChapter, Verse: 1, Scripture: `Nehemiah ${shiftedChapter}:1` });
  }
  const shifted = bibleShowData({
    info: { BibleFullName: 'Shifted Numbering Test', BibleShortName: 'SHN' },
    structure: shiftStructure,
    verses: shiftVerses,
  }, 'SHIFT');
  /* Written as the BibleShow reader would write it, book numbers and all, then
     the index is rebuilt by the same import the app performs. */
  fs.writeFileSync(path.join(userDir, 'SHIFT_TEST.json'), JSON.stringify({
    id: 'SHIFT_TEST',
    name: 'Shifted Numbering Test',
    abbreviation: 'SHN',
    books: shifted.bibleData,
    localizedBookNames: shifted.localizedBookNames,
  }, null, 2), 'utf8');
  const shiftReset = await importBibleFile({ filePath: resetFile, overwrite: true });
  assert.strictEqual(shiftReset.ok, true, 'the index reset should import: ' + (shiftReset.error || ''));

  assert.deepStrictEqual(shifted.localizedBookNames, [
    { number: 16, code: 'NEH', name: 'Nnwom' },
    { number: 19, code: 'PSA', name: 'Nehemiah' },
  ], 'the shifted library reports the names its own book numbers claim');
  assert.strictEqual(parseReference('Psalms 1', 'SHIFT_TEST').book, 'Nehemiah',
    'so Psalms answers with the 13-chapter book filed where it belongs, as the name check expects');
  assert.strictEqual(getChapter('SHIFT_TEST', 'Psalms', 1).length, 1, 'and reads it back without complaint');
  assert.deepStrictEqual(
    canonCheck({ label: 'SHIFT_TEST', versionId: 'SHIFT_TEST', passages: shifted.bibleData, carried: new Set([16, 19]) }).failures,
    ['SHIFT_TEST: Psalms resolved to "Nehemiah", which has 13 chapters, not 150'],
    'the content oracle, not the book numbers, must be what rejects a shifted library');

  fs.rmSync(tmpDir, { recursive: true, force: true });
  cleanUserDataBibles();
  console.log('✓ Custom Bible import, SQLite import, EasyWorship .ewb and BibleShow .bib import, numbered bible modules, unique localized book names, bundled-id refusal, orphan recovery, named-book XML mapping, stored book-number repair, reference resolution in a library in its own book order, and the content oracle rejecting a library whose book numbers are shifted confirmed 100%.');
}

run().catch((err) => {
  console.error('Bible import verification failed:', err);
  process.exit(1);
});
