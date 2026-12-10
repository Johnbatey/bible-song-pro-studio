const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { ALL_BOOKS } = require('./scripture-reference.cjs');
const {
  CANONICAL_BOOKS,
  matchCanonicalBook,
  parseXmlBible,
  parseZefaniaXml,
  parseOsisXml,
  parseOpenSongXml,
  parseUsfmText,
  parseJsonBible,
  parseCsvBible,
} = require('./bible-parsing.cjs');
const { BIBLE_BOOK_TRANSLATIONS } = require('./bible-translations.cjs');

// Bundled scripture is public domain and 66-book Protestant canon only — see
// BIBLES.md. Copyrighted translations (NIV, NKJV, NLT, NASB, ESV) are not shipped;
// users import their own licensed copy instead.
const VERSION_META = [
  { id: 'KJV', name: 'King James Version (1769)', abbreviation: 'KJV', language: 'en', file: 'KJV.json', type: 'json' },
  { id: 'ASV', name: 'American Standard Version (1901)', abbreviation: 'ASV', language: 'en', file: 'ASV.json', type: 'json' },
  { id: 'Darby', name: 'Darby Translation (1890)', abbreviation: 'DBY', language: 'en', file: 'Darby.json', type: 'json' },
  { id: 'YLT', name: "Young's Literal Translation (1898)", abbreviation: 'YLT', language: 'en', file: 'YLT.json', type: 'json' },
  { id: 'LSG', name: 'Louis Segond 1910', abbreviation: 'LSG', language: 'fr', file: 'LSG.json', type: 'json' },
  { id: 'OST', name: 'Ostervald', abbreviation: 'OST', language: 'fr', file: 'OST.json', type: 'json' },
  { id: 'RV1909', name: 'Reina-Valera 1909', abbreviation: 'RVR', language: 'es', file: 'RV1909.json', type: 'json' },
];

const BOOK_ALIASES = new Map();

function fold(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function addBookAlias(alias, book) {
  const key = fold(alias);
  if (key) BOOK_ALIASES.set(key, book);
  const compact = key.replace(/\s+/g, '');
  if (compact) BOOK_ALIASES.set(compact, book);
}

ALL_BOOKS.forEach((book) => {
  addBookAlias(book.name, book.name);
  book.abbrev.forEach((alias) => addBookAlias(alias, book.name));
});

const BIBLE_VERSION_MAP = {
  newlivingtranslation: 'NLT',
  newlivingtranslation1996: 'NLT',
  newlivingtranslation2015: 'NLT',
  newliving: 'NLT',
  nlt: 'NLT',
  newinternationalversion: 'NIV',
  niv: 'NIV',
  kingjamesversion: 'KJV',
  kjv: 'KJV',
  newkingjamesversion: 'NKJV',
  nkjv: 'NKJV',
  englishstandardversion: 'ESV',
  esv: 'ESV',
  newamericanstandardbible: 'NASB',
  nasb: 'NASB',
  themessage: 'MSG',
  message: 'MSG',
  msg: 'MSG',
  amplifiedbible: 'AMP',
  amplified: 'AMP',
  amp: 'AMP',
  christianstandardbible: 'CSB',
  csb: 'CSB',
  holmanchristianstandardbible: 'HCSB',
  hcsb: 'HCSB',
  contemporaryenglishversion: 'CEV',
  cev: 'CEV',
  goodnewstranslation: 'GNT',
  goodnewsbible: 'GNB',
  gnt: 'GNT',
  gnb: 'GNB',
  revisedstandardversion: 'RSV',
  rsv: 'RSV',
  newrevisedstandardversion: 'NRSV',
  nrsv: 'NRSV',
  thepassiontranslation: 'TPT',
  passiontranslation: 'TPT',
  tpt: 'TPT',
  americanstandardversion: 'ASV',
  asv: 'ASV',
  darbytranslation: 'DBY',
  darby: 'DBY',
  dby: 'DBY',
  youngsliteraltranslation: 'YLT',
  ylt: 'YLT',
  louissegond: 'LSG',
  lsg: 'LSG',
  ostervald: 'OST',
  ost: 'OST',
  reinavalera: 'RVR',
  reinavalera1909: 'RVR',
  reinavalera1960: 'RVR60',
  rvr: 'RVR',
  nvi: 'NVI',
  arc: 'ARC',
  ara: 'ARA',
};

function shortenBibleVersionName(name) {
  if (!name || typeof name !== 'string') return name || '';
  const trimmed = name.trim();
  if (!trimmed) return trimmed;

  const normalized = trimmed.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (BIBLE_VERSION_MAP[normalized]) return BIBLE_VERSION_MAP[normalized];
  const withoutYear = normalized.replace(/\d{4}$/, '');
  if (BIBLE_VERSION_MAP[withoutYear]) return BIBLE_VERSION_MAP[withoutYear];

  const parenMatch = trimmed.match(/\(([A-Za-z][A-Za-z0-9]{1,5})\)/);
  if (parenMatch) return parenMatch[1].toUpperCase();

  const withoutParenYear = trimmed.replace(/\s*\(\d{4}\)\s*/g, '').trim();
  if (/^[A-Z0-9]{2,6}$/.test(withoutParenYear)) return withoutParenYear;

  /* Files in the wild name the version inside a longer title ("English KJV",
     "Ewe 2014 ...", "Twi DC ..."), which the whole-name match cannot see, so the
     initials fallback labelled every English import "EN" — three translations,
     one button. A version named anywhere in the title, or the short all-caps
     token these files use for it, is the label an operator recognizes. */
  const titleWords = trimmed.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const knownVersion = titleWords.map((word) => BIBLE_VERSION_MAP[word.toLowerCase()]).find(Boolean);
  if (knownVersion) return knownVersion;
  const acronymToken = titleWords.find((word) => /^[A-Z][A-Z0-9]{1,5}$/.test(word));
  if (acronymToken) return acronymToken;

  const splitWords = withoutParenYear
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z]+)(\d+)/g, '$1 $2')
    .split(/[\s_\-]+/)
    .filter(Boolean);

  const cleanTokens = splitWords
    .map((token) => token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''))
    .filter(Boolean);
  const wordTokens = cleanTokens.filter((token) => /[A-Za-z]/.test(token));
  const numberTokens = cleanTokens.filter((token) => /^\d+$/.test(token));

  if (
    wordTokens.length === 1 &&
    wordTokens[0].length <= 6 &&
    wordTokens.length + numberTokens.length === cleanTokens.length
  ) {
    return wordTokens[0].toUpperCase();
  }

  const initials = wordTokens.map((token) => token[0].toUpperCase()).join('');
  if (initials.length >= 2 && initials.length <= 6) return initials;

  const letters = trimmed.replace(/[^A-Za-z0-9]/g, '');
  if (letters) return letters.slice(0, 6).toUpperCase();
  return trimmed;
}
[
  ['psalm', 'Psalms'],
  ['psalms', 'Psalms'],
  ['song of songs', 'Song of Solomon'],
  ['songs', 'Song of Solomon'],
  ['revelations', 'Revelation'],
  ['first samuel', '1 Samuel'],
  ['second samuel', '2 Samuel'],
  ['first kings', '1 Kings'],
  ['second kings', '2 Kings'],
  ['first chronicles', '1 Chronicles'],
  ['second chronicles', '2 Chronicles'],
  ['first corinthians', '1 Corinthians'],
  ['second corinthians', '2 Corinthians'],
  ['first thessalonians', '1 Thessalonians'],
  ['second thessalonians', '2 Thessalonians'],
  ['first timothy', '1 Timothy'],
  ['second timothy', '2 Timothy'],
  ['first peter', '1 Peter'],
  ['second peter', '2 Peter'],
  ['first john', '1 John'],
  ['second john', '2 John'],
  ['third john', '3 John'],
  ['i samuel', '1 Samuel'],
  ['ii samuel', '2 Samuel'],
  ['i kings', '1 Kings'],
  ['ii kings', '2 Kings'],
  ['i chronicles', '1 Chronicles'],
  ['ii chronicles', '2 Chronicles'],
  ['i corinthians', '1 Corinthians'],
  ['ii corinthians', '2 Corinthians'],
  ['i thessalonians', '1 Thessalonians'],
  ['ii thessalonians', '2 Thessalonians'],
  ['i timothy', '1 Timothy'],
  ['ii timothy', '2 Timothy'],
  ['i peter', '1 Peter'],
  ['ii peter', '2 Peter'],
  ['i john', '1 John'],
  ['ii john', '2 John'],
  ['iii john', '3 John'],
].forEach(([alias, book]) => addBookAlias(alias, book));

let cache = null;
const bibleSearchCache = new Map();

function decodeEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function getBibleDir() {
  return path.join(__dirname, '../../assets/bibles');
}

function parseKjvXml(xml) {
  const bible = {};
  const bookRe = /<b n="([^"]+)">([\s\S]*?)<\/b>/g;
  let bookMatch;
  while ((bookMatch = bookRe.exec(xml))) {
    const book = decodeEntities(bookMatch[1]);
    bible[book] = {};
    const chapterRe = /<c n="([^"]+)">([\s\S]*?)<\/c>/g;
    let chapterMatch;
    while ((chapterMatch = chapterRe.exec(bookMatch[2]))) {
      const chapter = String(chapterMatch[1]);
      bible[book][chapter] = {};
      const verseRe = /<v n="([^"]+)">([\s\S]*?)<\/v>/g;
      let verseMatch;
      while ((verseMatch = verseRe.exec(chapterMatch[2]))) {
        bible[book][chapter][String(verseMatch[1])] = decodeEntities(verseMatch[2].replace(/\s+/g, ' ').trim());
      }
    }
  }
  return bible;
}

function getUserBibleDir() {
  let userDataPath = '';
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') userDataPath = app.getPath('userData');
  } catch (_) {}
  if (!userDataPath) {
    userDataPath = path.join(__dirname, '../../userData');
  }
  const dir = path.join(userDataPath, 'bibles');
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  }
  return dir;
}

/* ── display labels ───────────────────────────────────────
 * An operator can call a translation what the church calls it ("NLT — Pew
 * Bible"). Only the label is stored: the id every saved scene and projected
 * reference resolves through is what the text is filed under, so renaming can
 * never orphan a verse. The file sits beside the bibles folder, never inside
 * it — every .json in there is loaded as a translation. */

function getVersionLabelPath() {
  return path.join(path.dirname(getUserBibleDir()), 'bible-version-labels.json');
}

function getVersionLabels() {
  try {
    const parsed = JSON.parse(fs.readFileSync(getVersionLabelPath(), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const labels = {};
    Object.entries(parsed).forEach(([id, value]) => {
      if (!value || typeof value !== 'object') return;
      const name = typeof value.name === 'string' ? value.name.trim() : '';
      const abbreviation = typeof value.abbreviation === 'string' ? value.abbreviation.trim() : '';
      if (name || abbreviation) labels[id] = { name, abbreviation };
    });
    return labels;
  } catch (_) {
    return {};
  }
}

function saveVersionLabels(labels) {
  const filePath = getVersionLabelPath();
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(labels, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

/* Empty fields mean "go back to what the file calls it", so clearing them is
   the reset — there is no second verb to learn. */
function updateVersionLabels({ versionId, name, abbreviation } = {}) {
  const wanted = String(versionId || '').trim();
  const meta = getAllVersionMeta().find((entry) => (
    entry.id === wanted || entry.id.toLowerCase() === wanted.toLowerCase()
  ));
  if (!meta) return { ok: false, error: 'Translation not found' };

  const cleanName = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const cleanAbbreviation = String(abbreviation ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
  const labels = getVersionLabels();
  if (cleanName || cleanAbbreviation) {
    labels[meta.id] = { name: cleanName, abbreviation: cleanAbbreviation };
  } else {
    delete labels[meta.id];
  }

  try {
    saveVersionLabels(labels);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  return { ok: true, versions: getVersions() };
}

function getAllVersionMeta() {
  runBookNumberRepairOnce();
  /* Copies, not the VERSION_META objects themselves: a user file that collides
     with a bundled id marks its meta below, and that mark must not stick to the
     bundled list for the rest of the process. */
  const metaList = VERSION_META.map((meta) => ({ ...meta }));
  const userDir = getUserBibleDir();
  if (fs.existsSync(userDir)) {
    try {
      const files = fs.readdirSync(userDir);
      files.forEach((file) => {
        if (!file.endsWith('.json') && !file.endsWith('.xml')) return;
        const baseId = path.basename(file, path.extname(file));
        const existing = metaList.find((m) => m.id.toLowerCase() === baseId.toLowerCase());
        if (!existing) {
          let metaName = baseId;
          let metaAbbreviation = '';
          let metaLanguage = '';
          const filePath = path.join(userDir, file);
          try {
            if (file.endsWith('.json')) {
              const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
              if (parsed && parsed.name) metaName = parsed.name;
              /* An EasyWorship import knows its own abbreviation and language;
                 without them a Thai or Chinese name shortens to gibberish. */
              if (parsed && parsed.abbreviation) metaAbbreviation = String(parsed.abbreviation).trim();
              if (parsed && parsed.language) metaLanguage = String(parsed.language).trim();
            }
          } catch (_) {}
          metaList.push({
            id: baseId,
            name: metaName,
            abbreviation: metaAbbreviation || shortenBibleVersionName(metaName || baseId),
            language: metaLanguage || 'en',
            file,
            type: file.endsWith('.xml') ? 'xml' : 'json',
            isUser: true,
            userPath: filePath,
          });
        } else if (!existing.isUser) {
          /* A user file whose name collides with a bundled id used to be skipped
             silently. The bundled id wins in loadVersion, so the file was never
             listed and never deletable — a permanent orphan. Mark the bundled
             entry with the copy so the UI can offer to remove it. */
          existing.hasUserCopy = true;
          existing.userCopyPath = path.join(userDir, file);
        }
      });
    } catch (_) {}
  }

  /* The operator's wording is a label and only a label: the id the text is
     filed under never changes, and clearing the fields is the way back to the
     file's own name. Applied last so every reader of this list — the desk, the
     phone remote, the stage — shows the same wording. */
  const labels = getVersionLabels();
  metaList.forEach((meta) => {
    const label = labels[meta.id];
    if (!label) return;
    if (label.name) meta.name = label.name;
    if (label.abbreviation) meta.abbreviation = label.abbreviation;
    meta.isRenamed = Boolean(label.name || label.abbreviation);
  });
  return metaList;
}

/* ── stored book-number repair ────────────────────────────
 * The XML importer used to read a book name in the n attribute as a number, so
 * an import made before that fix kept `1 Samuel` as canonical 1 with code GEN.
 * The bilingual view pairs translations on that stored number and code, so the
 * pairing stayed wrong until the file was imported again. The stored book name
 * is the trustworthy part, so the number and code are recomputed from it once,
 * in place, and earlier imports keep working without a re-import. */

function localizedBookNumberForName(name) {
  const key = fold(name);
  if (!key) return null;
  for (const table of Object.values(BIBLE_BOOK_TRANSLATIONS)) {
    const hit = Object.entries(table || {}).find(([, localized]) => fold(localized) === key);
    if (hit) return Number(hit[0]);
  }
  return null;
}

function repairedBookEntry(entry) {
  const name = String(entry?.name || '').trim();
  if (!name) return entry;
  const reversed = matchCanonicalBook(name) ? null : localizedBookNumberForName(name);
  const canonical = matchCanonicalBook(name) || CANONICAL_BOOKS[reversed - 1];
  if (!canonical) return entry;
  if (Number(entry.number) === canonical.number && entry.code === canonical.code) return entry;
  return { ...entry, number: canonical.number, code: canonical.code };
}

function repairStoredBookNumbers() {
  let files = [];
  try { files = fs.readdirSync(getUserBibleDir()); } catch (_) { return; }
  files.filter((file) => file.endsWith('.json')).forEach((file) => {
    const filePath = path.join(getUserBibleDir(), file);
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed || !Array.isArray(parsed.localizedBookNames)) return;
      const repaired = parsed.localizedBookNames.map(repairedBookEntry);
      if (repaired.every((entry, index) => entry === parsed.localizedBookNames[index])) return;
      parsed.localizedBookNames = repaired;
      fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2), 'utf8');
    } catch (_) { /* a file we cannot read is not a reason to fail the listing */ }
  });
}

let bookNumberRepairRan = false;

function runBookNumberRepairOnce() {
  if (bookNumberRepairRan) return;
  bookNumberRepairRan = true;
  repairStoredBookNumbers();
}

function loadVersion(meta) {
  const filePath = meta.userPath || path.join(getBibleDir(), meta.file);
  if (!fs.existsSync(filePath)) return { books: {}, localizedBookNames: [] };
  if (meta.type === 'xml') return { books: parseKjvXml(fs.readFileSync(filePath, 'utf8')), localizedBookNames: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const books = (parsed && parsed.books && typeof parsed.books === 'object') ? parsed.books : parsed;
    const localizedBookNames = (parsed && Array.isArray(parsed.localizedBookNames)) ? parsed.localizedBookNames : [];
    localizedBookNames.forEach((b) => {
      if (b.name) {
        const canonical = matchCanonicalBook(b.code || b.name || String(b.number));
        if (canonical) {
          addBookAlias(b.name, canonical.name);
          addBookAlias(canonical.name, b.name);
          addBookAlias(canonical.code, b.name);
        }
      }
    });
    return { books, localizedBookNames };
  } catch (_) {
    return { books: {}, localizedBookNames: [] };
  }
}

function getData() {
  if (cache) return cache;
  const versions = {};
  const localizedBookNames = {};
  getAllVersionMeta().forEach((meta) => {
    const { books, localizedBookNames: ownNames } = loadVersion(meta);
    versions[meta.id] = books;
    /* Kept beside the loaded text, not on the meta object: meta is a fresh copy
       on every listing, and without the library's own book spellings a lookup
       falls back to book order — how 'Psalms 23' came back as Nehemiah 23 from
       an imported library. */
    if (ownNames.length) localizedBookNames[meta.id] = ownNames;
  });
  cache = { versions, localizedBookNames };
  return cache;
}

/* ── SQLite bibles ────────────────────────────────────────
 * OpenLP and EasyWorship keep scripture in SQLite, which is why the picker has
 * always listed *.sqlite and *.db. sql.js is the engine the song importer
 * already uses; it is loaded on the first database import, not at startup. */
let sqlEnginePromise = null;

function loadSqlEngine() {
  if (!sqlEnginePromise) {
    sqlEnginePromise = require('sql.js')().catch((err) => {
      sqlEnginePromise = null;
      throw err;
    });
  }
  return sqlEnginePromise;
}

function isSqliteDatabase(buffer) {
  return Boolean(buffer) && buffer.length >= 16
    && buffer.subarray(0, 15).toString('latin1') === 'SQLite format 3';
}

function sqliteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

/* sql.js answers with column names as the file spells them, so every row is
   folded to lower case before anything looks a column up. */
function sqliteRows(db, sql) {
  const stmt = db.prepare(sql);
  const rows = [];
  try {
    while (stmt.step()) {
      const raw = stmt.getAsObject();
      const row = {};
      Object.keys(raw).forEach((key) => { row[String(key).toLowerCase()] = raw[key]; });
      rows.push(row);
    }
  } finally {
    stmt.free();
  }
  return rows;
}

function sqliteColumns(db, table) {
  try {
    return sqliteRows(db, `PRAGMA table_info(${sqliteIdent(table)})`).map((row) => String(row.name || ''));
  } catch (_) {
    return [];
  }
}

const SQLITE_BOOK_COLUMNS = ['book_name', 'bookname', 'book', 'book_number', 'booknumber'];
const SQLITE_TEXT_COLUMNS = ['text', 'scripture', 'verse_text', 'content'];

/** Canonical order, for the files that store a `book_number` and no names. */
function bookNameForNumber(value) {
  const canonical = CANONICAL_BOOKS.find((book) => book.number === Number(value));
  return canonical ? canonical.name : '';
}

/* ── EasyWorship bibles ───────────────────────────────────
 * EasyWorship keeps a translation in a "Bible plugin": since EasyWorship 6 an
 * SQLite file with a header row, a books row and a zlib stream per book. Each
 * verse owns an 8-byte record in books.verse_info: the position of the verse in
 * the decompressed stream (bits 10 and up) above its length, then the verse,
 * chapter, book and translation numbers multiplied by 4, 4, 4 and 2. Positions
 * count characters, not bytes, so the stream is decoded to a string before it is
 * sliced. A 19-bit position is more than any stream needs, and the bits above it
 * carry noise in some plugins. */
const EWB_STREAM_PREFIX = 2;
const EWB_POSITION_MASK = 0x7ffff;

/** The next chapter after `previous` that the record's chapter byte can mean. */
function ewbNextChapter(chapterLow, previous) {
  let packed = chapterLow + 256 * Math.floor((previous * 4) / 256);
  while (packed <= previous * 4) packed += 256;
  const chapter = packed >>> 2;
  /* A plugin that drops a whole chapter must not push every later verse into
     the wrong one: a jump of more than a few is a bad byte, not a gap. */
  return chapter > previous + 5 ? previous + 1 : chapter;
}

function ewbChapterText(verseInfo, streamText) {
  const records = [];
  for (let at = 0; at + 8 <= verseInfo.length; at += 8) {
    const packed = (verseInfo[at] | (verseInfo[at + 1] << 8)
      | (verseInfo[at + 2] << 16) | (verseInfo[at + 3] << 24)) >>> 0;
    const versePacked = verseInfo[at + 4] + ((verseInfo[at + 5] & 0x03) << 8);
    records.push({
      start: ((packed >>> 10) & EWB_POSITION_MASK) + EWB_STREAM_PREFIX,
      verse: versePacked >>> 2,
      chapterLow: (verseInfo[at + 5] - (versePacked >>> 8)) & 0xff,
    });
  }

  const chapters = {};
  let chapter = 0;
  let chapterLow = -1;
  records.forEach((record, index) => {
    if (!chapter || record.chapterLow !== chapterLow) {
      chapter = chapter ? ewbNextChapter(record.chapterLow, chapter) : Math.max(1, record.chapterLow >>> 2);
      chapterLow = record.chapterLow;
    }
    /* The next verse's position ends this one, and the last runs to the end of
       the stream. The record's own length is no help: EasyWorship lets it
       overflow into the position bits on verses longer than 1023 characters. */
    const end = index + 1 < records.length ? records[index + 1].start : streamText.length;
    const text = streamText.slice(record.start, Math.max(record.start, end)).replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (!chapters[chapter]) chapters[chapter] = {};
    chapters[chapter][String(Math.max(1, record.verse))] = text;
  });
  return chapters;
}

function parseEasyWorshipTables(db, fallbackName) {
  const header = sqliteRows(db, 'SELECT * FROM header LIMIT 1')[0] || {};
  const streams = new Map();
  sqliteRows(db, 'SELECT rowid, stream FROM streams').forEach((row) => {
    streams.set(Number(row.rowid), row.stream);
  });

  const bibleData = {};
  const localizedBookNames = [];
  const bookRows = sqliteRows(db, 'SELECT rowid, name, alt_name, verse_info FROM books ORDER BY rowid');
  bookRows.forEach((row) => {
    const bookRowId = Number(row.rowid);
    const verseInfo = row.verse_info;
    const stream = streams.get(bookRowId);
    if (!verseInfo || !stream) return;

    const rawName = String(row.name || '').trim();
    /* alt_name holds the English name of a localized plugin, which is what
       places the book in the canon when the name itself is Thai or Serbian. */
    const canonical = matchCanonicalBook(String(row.alt_name || ''))
      || matchCanonicalBook(rawName)
      || (bookRowId >= 1 && bookRowId <= CANONICAL_BOOKS.length ? CANONICAL_BOOKS[bookRowId - 1] : null);
    const bookName = rawName || (canonical ? canonical.name : `Book ${bookRowId}`);

    let chapters = {};
    try {
      chapters = ewbChapterText(verseInfo, zlib.inflateSync(Buffer.from(stream)).toString('utf8'));
    } catch (_) {
      return; /* a stream this engine cannot inflate is not a reason to fail the import */
    }
    if (!Object.keys(chapters).length) return;

    /* The bilingual view pairs on the canonical number, so a localized name has
       to be recorded with it or the pairing falls back to book order. */
    if (canonical && fold(bookName) !== fold(canonical.name)) {
      localizedBookNames.push({ number: canonical.number, code: canonical.code, name: bookName });
    }
    bibleData[bookName] = chapters;
  });

  return {
    format: 'easyworship',
    name: String(header.name || '').trim() || fallbackName,
    abbreviation: String(header.abbrev_name || '').trim(),
    language: String(header.lang_code || '').trim().toLowerCase(),
    bibleData,
    localizedBookNames,
  };
}

/* A BibleShow library is a Microsoft Access database (.bib): the translation's
   details in Info, its books in Structure and one row per verse in Bible. The
   Access container is unpacked by mdb-reader below; what the rows mean is kept
   apart so it can be exercised without an Access file to hand. */
function bibleShowData({ info, structure, verses }, fallbackName) {
  const bookByPosition = new Map();
  const localizedBookNames = [];
  (structure || []).forEach((row) => {
    const position = Number(row.BibPosition);
    const name = String(row.DisplayTitle || row.ListTitle || row.FullTitle || '').trim();
    if (!Number.isFinite(position) || !name) return;
    bookByPosition.set(position, name);
    /* The bilingual view pairs on the canonical number, so a book the library
       spells its own way (Mose I for Genesis) has to be recorded with it. The
       position is BibleShow's own book number; the name is only used when the
       place is outside the canon, since a short local name can mean another
       book here (Dangme 'La' is Psalms, not Lamentations). */
    const canonical = CANONICAL_BOOKS[position - 1] || matchCanonicalBook(name) || null;
    if (canonical && fold(name) !== fold(canonical.name)) {
      localizedBookNames.push({ number: canonical.number, code: canonical.code, name });
    }
  });

  const bibleData = {};
  (verses || []).forEach((row) => {
    const book = bookByPosition.get(Number(row.Book));
    const chapter = String(row.Chapter ?? '').trim();
    const verse = String(row.Verse ?? '').trim();
    const text = bibleShowVerseText(row.Scripture);
    if (!book || !chapter || !verse || !text) return;
    if (!bibleData[book]) bibleData[book] = {};
    if (!bibleData[book][chapter]) bibleData[book][chapter] = {};
    bibleData[book][chapter][verse] = text;
  });

  return {
    format: 'bibleshow',
    name: String((info || {}).BibleFullName || '').trim() || fallbackName,
    abbreviation: String((info || {}).BibleShortName || '').trim(),
    language: String((info || {}).Language || '').trim().toLowerCase(),
    bibleData,
    localizedBookNames,
  };
}

/* The verses carry inline markup — <i> emphasis, <br> and <p> line ends, <span>
   spacing — and entities. Only the words belong on screen. */
function bibleShowVerseText(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:p|div)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&(?:apos|#0?39);/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isAccessDatabase(buffer) {
  return Boolean(buffer) && buffer.length >= 19
    && buffer.subarray(4, 19).toString('latin1') === 'Standard Jet DB';
}

async function parseBibleShowBible(buffer, fallbackName) {
  /* mdb-reader is published as an ES module and Electron cannot require() one,
     so it is loaded the way it is meant to be. */
  const { default: MDBReader } = await import('mdb-reader');
  const db = new MDBReader(buffer);
  const tables = db.getTableNames();
  /* An Access file that is not a BibleShow library has no verse table to read. */
  if (!['Bible', 'Structure', 'Info'].every((table) => tables.includes(table))) return null;
  const info = {};
  db.getTable('Info').getData().forEach((row) => {
    const key = String(row.Parameter || '').trim();
    if (key) info[key] = row.Value;
  });
  return bibleShowData({
    info,
    structure: db.getTable('Structure').getData(),
    verses: db.getTable('Bible').getData(),
  }, fallbackName);
}

async function parseSqliteBibleFile(buffer, fallbackName) {
  const SQL = await loadSqlEngine();
  const db = new SQL.Database(buffer);
  try {
    const tables = sqliteRows(db, "SELECT name FROM sqlite_master WHERE type='table'")
      .map((row) => String(row.name || ''))
      .filter(Boolean);
    /* EasyWorship's own plugin tables are not a verse table, so they are read
       by their own reader before the generic one looks and gives up. */
    if (['header', 'books', 'streams'].every((table) => tables.includes(table))) {
      return parseEasyWorshipTables(db, fallbackName);
    }
    const verseTable = tables.find((table) => {
      const cols = sqliteColumns(db, table);
      return cols.includes('chapter') && cols.includes('verse')
        && cols.some((column) => SQLITE_BOOK_COLUMNS.includes(column))
        && cols.some((column) => SQLITE_TEXT_COLUMNS.includes(column));
    });
    if (!verseTable) throw new Error('no verse table (expected book, chapter, verse and text columns)');

    /* A names table inside the file beats our canon order: it is the file's own. */
    const bookNames = new Map();
    for (const table of tables) {
      if (table === verseTable) continue;
      const cols = sqliteColumns(db, table);
      const numberCol = ['book_number', 'booknumber', 'number'].find((column) => cols.includes(column));
      const nameCol = ['book_name', 'bookname', 'name'].find((column) => cols.includes(column));
      if (!numberCol || !nameCol) continue;
      try {
        sqliteRows(db, `SELECT * FROM ${sqliteIdent(table)}`).forEach((row) => {
          const number = Number(row[numberCol]);
          const name = String(row[nameCol] || '').trim();
          if (Number.isFinite(number) && name) bookNames.set(number, name);
        });
      } catch (_) { /* a table we cannot read is not a reason to fail the import */ }
    }

    const cols = sqliteColumns(db, verseTable);
    const bookCol = SQLITE_BOOK_COLUMNS.find((column) => cols.includes(column));
    const textCol = SQLITE_TEXT_COLUMNS.find((column) => cols.includes(column));
    const bibleData = {};
    const localizedBookNames = [];
    sqliteRows(db, `SELECT * FROM ${sqliteIdent(verseTable)}`).forEach((row) => {
      const bookValue = String(row[bookCol] ?? '').trim();
      const numbered = /^\d+$/.test(bookValue);
      const book = numbered
        ? (bookNames.get(Number(bookValue)) || bookNameForNumber(bookValue) || bookValue)
        : bookValue;
      const chapter = String(row.chapter ?? '').trim().replace(/\.0+$/, '');
      const verse = String(row.verse ?? '').trim().replace(/\.0+$/, '');
      const text = String(row[textCol] ?? '').replace(/\s+/g, ' ').trim();
      if (!book || !chapter || !verse || !text) return;
      if (!bibleData[book]) bibleData[book] = {};
      if (!bibleData[book][chapter]) bibleData[book][chapter] = {};
      bibleData[book][chapter][verse] = text;
      if (numbered && bookNames.has(Number(bookValue)) && !localizedBookNames.some((b) => b.name === book)) {
        const canonical = CANONICAL_BOOKS.find((b) => b.number === Number(bookValue));
        localizedBookNames.push({ code: canonical ? canonical.code : '', name: book });
      }
    });

    /* The translation's own name, when a metadata table carries one. */
    let name = '';
    for (const table of tables) {
      const tableCols = sqliteColumns(db, table);
      if (!tableCols.includes('name') || tableCols.includes('verse')) continue;
      try {
        const hit = sqliteRows(db, `SELECT * FROM ${sqliteIdent(table)} LIMIT 5`)
          .map((row) => String(row.name || '').trim())
          .find((value) => value.length > 1);
        if (hit) { name = hit; break; }
      } catch (_) {}
    }

    return { name: name || fallbackName, bibleData, localizedBookNames };
  } finally {
    try { db.close(); } catch (_) {}
  }
}

async function importBibleFile({ filePath, overwrite = false }) {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: 'File not found: ' + filePath };
  const ext = path.extname(filePath).toLowerCase();
  let baseId = path.basename(filePath, ext).replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase() || 'CUSTOM';
  let versionName = baseId;
  let abbreviation = '';
  let language = '';
  /* Set when the file names its own translation, which is what lets it share a
     name with a bundled one instead of being refused. */
  let selfNamedSuffix = '';
  let booksData = {};
  let localizedBookNames = [];

  try {
    const buffer = fs.readFileSync(filePath);
    if (isAccessDatabase(buffer)) {
      const res = await parseBibleShowBible(buffer, baseId);
      if (!res) {
        return {
          ok: false,
          error: 'That Access database is not a BibleShow library: it has no Bible, Structure and Info tables. Export it as XML or JSON and import it again.',
        };
      }
      versionName = res.name || baseId;
      abbreviation = res.abbreviation || '';
      language = res.language || '';
      selfNamedSuffix = '_BIB';
      booksData = res.bibleData;
      localizedBookNames = res.localizedBookNames;
    } else if (isSqliteDatabase(buffer)) {
      const res = await parseSqliteBibleFile(buffer, baseId);
      versionName = res.name || baseId;
      abbreviation = res.abbreviation || '';
      language = res.language || '';
      if (res.format === 'easyworship') selfNamedSuffix = '_EWB';
      booksData = res.bibleData;
      localizedBookNames = res.localizedBookNames;
    } else if (ext === '.ewb') {
      /* EasyWorship 2009 and the paid plugins keep scripture in a closed binary
         container; only the SQLite plugins the newer versions save can be read. */
      return {
        ok: false,
        error: 'That .ewb file is in the old EasyWorship Bible format, which cannot be read. EasyWorship 6 and later save the .ewb this app imports, and XML, USFM and JSON Bibles work too.',
      };
    } else if (ext === '.db' || ext === '.sqlite' || ext === '.sqlite3') {
      /* The picker offers these extensions, so a database that is not SQLite has
         to say so rather than be handed to a JSON parser. */
      return { ok: false, error: 'That database is not a SQLite file. Export it as SQLite, XML or JSON and import it again.' };
    } else {
      const content = buffer.toString('utf8');
      if (ext === '.xml' || ext === '.osis' || ext === '.usfx' || ext === '.xmm' || content.trim().startsWith('<?xml') || content.includes('<bible')) {
        const res = parseXmlBible(content, baseId);
        versionName = res.name || baseId;
        booksData = res.bibleData;
        localizedBookNames = res.localizedBookNames;
      } else if (ext === '.usfm' || ext === '.sfm' || content.trim().startsWith('\\id')) {
        const res = parseUsfmText(content, baseId);
        booksData = res.bibleData;
        localizedBookNames = res.localizedBookNames;
      } else if (ext === '.csv') {
        /* The picker lists CSV, so it has to import. Reading it as JSON, which
           is what happened before, said only "Unexpected token". */
        const res = parseCsvBible(content, baseId);
        if (res.error) return { ok: false, error: res.error };
        booksData = res.bibleData;
        localizedBookNames = res.localizedBookNames;
      } else {
        const parsed = JSON.parse(content);
        if (parsed.id) baseId = String(parsed.id).trim().toUpperCase();
        if (parsed.name) versionName = String(parsed.name).trim();
        const res = parseJsonBible(parsed, baseId);
        booksData = res.bibleData;
        localizedBookNames = res.localizedBookNames;
      }
    }
  } catch (err) {
    return { ok: false, error: 'Failed to parse Bible file: ' + (err.message || String(err)) };
  }

  if (!booksData || typeof booksData !== 'object' || Object.keys(booksData).length === 0) {
    return { ok: false, error: 'No valid books or verses found in Bible file.' };
  }

  const allMeta = getAllVersionMeta();
  /* Importing KJV.xml used to write userDir/KJV.json, which the loader never
     saw (the bundled KJV wins), leaving a file the operator could not use or
     delete. Refuse it and say what to do instead. */
  const idCollision = allMeta.find((m) => m.id.toLowerCase() === baseId.toLowerCase());
  const collidedWithBundled = Boolean(idCollision && !idCollision.isUser);
  if (collidedWithBundled) {
    if (!selfNamedSuffix) {
      return {
        ok: false,
        error: `"${idCollision.name}" is a built-in translation, so a file cannot be added under the id ${baseId}. Save it as ${baseId}_Custom (or any other name) and import it again.`,
      };
    }
    /* A BibleShow library and an EasyWorship plugin are named after their
       translation, so the likeliest file to import is the one whose id the
       bundled text already owns. Both can be kept, under a suffixed id,
       instead of refusing the file. */
    baseId = `${baseId}${selfNamedSuffix}`;
  }
  const existing = allMeta.find((m) => m.id.toLowerCase() === baseId.toLowerCase()
    /* A suffixed plugin shares its name with the bundled translation, so
       matching on that name would point at the wrong version. */
    || (!collidedWithBundled && m.name.toLowerCase() === versionName.toLowerCase()));

  if (existing && !overwrite) {
    return {
      ok: true,
      exists: true,
      versionId: existing.id,
      versionName: existing.name,
      filePath,
    };
  }

  const userDir = getUserBibleDir();
  const targetPath = path.join(userDir, `${baseId}.json`);
  const abbr = abbreviation || shortenBibleVersionName(versionName || baseId);
  const payload = {
    id: baseId,
    name: versionName,
    abbreviation: abbr,
    books: booksData,
    localizedBookNames,
  };
  if (language) payload.language = language;

  fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2), 'utf8');
  cache = null;
  bibleSearchCache.clear();

  return {
    ok: true,
    imported: true,
    versionId: baseId,
    versionName,
  };
}

/* The name a version uses for a canonical book. Its own localized spelling
   wins, then any name that still means the book ('Psalm' for Psalms, 'Song of
   Songs' for Song of Solomon), because a library lists its books in its own
   order, so the book standing in a canonical place is often another book. Only
   a language no table knows falls back to that place, and never to an entry
   that is plainly another book. */
function versionBookFor(books, canonical, localizedBookNames) {
  const loc = (localizedBookNames || []).find((b) => b.number === canonical.number || b.code === canonical.code);
  if (loc && books.includes(loc.name)) return loc.name;
  const named = books.find((book) => {
    const asBook = matchCanonicalBook(book);
    return Boolean(asBook) && asBook.number === canonical.number;
  });
  if (named) return named;
  const positional = books[canonical.number - 1];
  return positional && !matchCanonicalBook(positional) ? positional : null;
}

function normalizeBookName(input, versionId = 'KJV') {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const data = getData();
  const bible = data.versions[versionId] || data.versions.KJV || {};
  const localizedBookNames = data.localizedBookNames[versionId] || [];
  const books = Object.keys(bible);
  const rawKey = fold(raw);
  const compactRaw = rawKey.replace(/\s+/g, '');

  const exact = books.find((book) => fold(book) === rawKey);
  if (exact) return exact;

  const canonical = matchCanonicalBook(raw);
  if (canonical) {
    const book = versionBookFor(books, canonical, localizedBookNames);
    if (book) return book;
  }

  /* Ordinal-word spellings ('First Corinthians', 'I John', 'revelations') are
     not in the canon table, so they arrive here as an English book name to look
     up again, in the spelling this translation gives it. */
  const aliased = BOOK_ALIASES.get(rawKey) || BOOK_ALIASES.get(compactRaw);
  const aliasCanonical = aliased && matchCanonicalBook(aliased);
  if (aliasCanonical) {
    const book = versionBookFor(books, aliasCanonical, localizedBookNames);
    if (book) return book;
  }

  return books.find((book) => fold(book).startsWith(rawKey))
    || books.find((book) => fold(book).replace(/\s+/g, '').startsWith(compactRaw))
    || books.find((book) => rawKey.startsWith(fold(book)))
    || raw;
}

function normalizeReferenceQuery(query) {
  let raw = String(query || '').replace(/\s+/g, ' ').trim();
  /* A dot or comma between two numbers is the chapter and verse an operator
     copies from a printed Bible ('John 3.16', 'John 3,16'). A book keeps its
     own dot — '1. Samuel' — so only a digit on both sides counts. */
  raw = raw.replace(/(\d)\s*[.,]\s*(\d)/g, '$1:$2');
  raw = raw.replace(/^([1-3])(?=\p{L})/u, '$1 ');
  raw = raw.replace(/^(.+?\s+\d+)\s+(\d+(?:\s*[-–]\s*\d+)?)$/u, '$1:$2');
  raw = raw.replace(/\b(chapters?|chap|ch)\s+(\d+)\b/gi, '$2');
  raw = raw.replace(/\b(verses?|vs?|v)\s+(\d+(?:\s*[-–]\s*\d+)?)\b/gi, ':$2');
  raw = raw.replace(/\s*:\s*/g, ':').replace(/\s*[-–]\s*/g, '-');
  return raw.trim();
}

function normalizeSearchText(value) {
  return fold(value);
}

/* A reference is a book, a chapter, optionally a verse and the verse that ends
   it, and optionally a second chapter when the passage runs past the chapter
   break: 'Book C', 'Book C:V', 'Book C-C', 'Book C:V-V', 'Book C:V-C:V'. */
const REFERENCE_PATTERN = /^(.+?)\s+(\d+)(?::(\d*))?(?:-(\d+)(?::(\d*))?)?$/u;

function parseReference(query, versionId = 'KJV') {
  const [, bookPart, chapterPart, versePart, tailPart, tailVersePart] =
    normalizeReferenceQuery(query).match(REFERENCE_PATTERN) || [];
  if (!chapterPart) return null;
  const chapter = Number(chapterPart);
  /* 'John 3:' names a chapter and no verse, so it reads like 'John 3'. */
  const verseGiven = Boolean(versePart);
  const acrossChapter = tailVersePart !== undefined;
  let chapterEnd = chapter;
  let verseEnd = verseGiven ? Number(versePart) : 999;
  if (tailPart !== undefined) {
    /* A dash closes whichever number opened the reference — a chapter in
       '23-24', a verse in '3:16-18' — and in '3:16-4:2' it opens a chapter that
       brings its own closing verse. */
    if (verseGiven && !acrossChapter) {
      verseEnd = Number(tailPart);
    } else {
      chapterEnd = Number(tailPart);
      if (acrossChapter) verseEnd = tailVersePart ? Number(tailVersePart) : 999;
    }
  }
  return {
    book: normalizeBookName(bookPart, versionId),
    chapter,
    chapterEnd,
    /* A caller that opens the panel on a reference needs to tell 'John 3' from
       'John 3:1-999': both read as verse 1 to 999, only one names a verse. */
    verseGiven,
    verseStart: verseGiven ? Number(versePart) : 1,
    verseEnd,
  };
}

function getVersions() {
  const data = getData();
  const allMeta = getAllVersionMeta();
  return allMeta.map((meta) => {
    const books = Object.entries(data.versions[meta.id] || {}).map(([name, chapters]) => ({
      name,
      chapters: Object.keys(chapters || {}).length,
    }));
    /* isUser has to travel: the panel decides whether to offer Delete from it,
       and dropping it here is why imported translations had no Delete button. */
    return {
      id: meta.id,
      name: meta.name,
      abbreviation: meta.abbreviation,
      language: meta.language,
      books,
      isUser: Boolean(meta.isUser),
      hasUserCopy: Boolean(meta.hasUserCopy),
      /* Whether the name above is the operator's rather than the file's. */
      isRenamed: Boolean(meta.isRenamed),
    };
  });
}

function getBooks(versionId = 'KJV') {
  const bible = getData().versions[versionId] || getData().versions.KJV || {};
  return Object.entries(bible).map(([name, chapters]) => ({
    name,
    chapters: Object.keys(chapters || {}).length,
  }));
}

function getChapter(versionId = 'KJV', bookName, chapterNumber) {
  const bible = getData().versions[versionId] || getData().versions.KJV || {};
  const book = normalizeBookName(bookName, versionId);
  const chapter = bible[book]?.[String(chapterNumber)] || {};
  return Object.entries(chapter).map(([verse, text]) => ({
    book,
    chapter: Number(chapterNumber),
    verse: Number(verse),
    text,
    version: versionId,
    reference: `${book} ${chapterNumber}:${verse}`,
  }));
}

function buildBibleSearchIndex(versionId = 'KJV') {
  const bible = getData().versions[versionId] || getData().versions.KJV || {};
  const entries = [];
  for (const [book, chapters] of Object.entries(bible)) {
    for (const [chapter, verses] of Object.entries(chapters || {})) {
      for (const [verse, text] of Object.entries(verses || {})) {
        entries.push({
          book,
          chapter: Number(chapter),
          verse: Number(verse),
          text,
          version: versionId,
          reference: `${book} ${chapter}:${verse}`,
          searchText: normalizeSearchText(`${book} ${chapter}:${verse} ${text}`),
        });
      }
    }
  }
  return entries;
}

function getBibleSearchIndex(versionId = 'KJV') {
  const key = versionId || 'KJV';
  if (!bibleSearchCache.has(key)) bibleSearchCache.set(key, buildBibleSearchIndex(key));
  return bibleSearchCache.get(key) || [];
}

function isBibleReferenceQuery(query) {
  const q = normalizeReferenceQuery(query);
  return Boolean(q) && REFERENCE_PATTERN.test(q);
}

function searchKeywords(versionId = 'KJV', query = '', limit = 30, options = {}) {
  const q = normalizeSearchText(query).trim();
  if (!q || q.length < 2) return [];
  const tokens = q.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const selectedBook = normalizeBookName(options.book || '', versionId);
  const hasBookFilter = Boolean(options.book);
  const results = [];
  for (const entry of getBibleSearchIndex(versionId)) {
    if (hasBookFilter && normalizeBookName(entry.book, versionId) !== selectedBook) continue;
    if (!tokens.every((token) => entry.searchText.includes(token))) continue;
    const { searchText, ...result } = entry;
    results.push(result);
    if (results.length >= limit) break;
  }
  return results;
}

function search(versionId = 'KJV', query = '', limit = 30, options = {}) {
  const bible = getData().versions[versionId] || getData().versions.KJV || {};
  const ref = parseReference(query, versionId);
  if (ref && bible[ref.book]?.[String(ref.chapter)]) {
    /* A chapter range reads on into the next chapter; the verses named at each
       end of it are the only ones a cross-chapter range trims. */
    const verses = [];
    for (let chapter = ref.chapter; chapter <= ref.chapterEnd && verses.length < limit; chapter++) {
      verses.push(...getChapter(versionId, ref.book, chapter).filter((verse) => (
        (chapter > ref.chapter || verse.verse >= ref.verseStart)
        && (chapter < ref.chapterEnd || verse.verse <= ref.verseEnd)
      )));
    }
    return verses.slice(0, limit);
  }

  if (!isBibleReferenceQuery(query)) return searchKeywords(versionId, query, limit, options);
  return [];
}

function clearUserBibles() {
  const userDir = getUserBibleDir();
  if (fs.existsSync(userDir)) {
    try {
      const files = fs.readdirSync(userDir);
      files.forEach((file) => {
        try {
          fs.unlinkSync(path.join(userDir, file));
        } catch (_) {}
      });
    } catch (_) {}
  }
  cache = null;
  bibleSearchCache.clear();
  return { ok: true };
}

function deleteVersion(versionId) {
  if (!versionId) return { ok: false, error: 'No version specified' };
  const userDir = getUserBibleDir();
  const wanted = String(versionId).toLowerCase();
  const target = getAllVersionMeta().find((v) => v.id.toLowerCase() === wanted);
  /* A bundled id can still have the operator's file behind it, imported before
     that import was refused. The bundled text itself is not ours to delete, but
     the stranded copy is theirs, so removing it is allowed. */
  const userFiles = [];
  if (target && target.isUser) {
    userFiles.push(target.userPath || path.join(userDir, target.file || `${target.id}.json`));
  } else if (target && target.hasUserCopy && target.userCopyPath) {
    userFiles.push(target.userCopyPath);
  }
  if (!userFiles.length) {
    return { ok: false, error: 'Cannot delete bundled translation or version not found' };
  }
  try {
    for (const filePath of userFiles) {
      if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    /* Clear the whole index: a bundled id whose user copy is gone has different
       contents than it did a moment ago. */
    cache = null;
    bibleSearchCache.clear();
    return { ok: true, versionId, removedUserCopyOnly: Boolean(target && !target.isUser) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = {
  getData,
  getVersions,
  getBooks,
  getChapter,
  search,
  searchKeywords,
  parseReference,
  normalizeReferenceQuery,
  normalizeSearchText,
  importBibleFile,
  updateVersionLabels,
  bibleShowData,
  deleteVersion,
  clearUserBibles,
  repairStoredBookNumbers,
};
