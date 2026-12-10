/* =========================================================================
   System fonts — the families this computer can really draw with
   -------------------------------------------------------------------------
   The font picker used to be built from file names: "AdventPro-ExtraLight.ttf"
   became the entry "Advent Pro-Extra Light", which is not a family the system
   knows, so choosing it changed nothing and the text fell back. One file per
   weight and style became its own "font", and the real families were buried
   among them.

   A font file says its own family in its `name` table. This reads that table
   from every face, including the faces inside a TrueType Collection (.ttc),
   and returns families — "Advent Pro", not "Advent Pro-Extra Light".

   Only the table directory and the `name` table are read, not the font itself:
   a 20 MB CJK collection costs a few kilobytes of reads.

   The renderer still measures every name before showing it (see
   renderer/utils/system-fonts.ts): a scanner is a list of what is on disk, and
   the operator's question is what will draw.
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.ttc', '.otc']);
/* No font table is legitimately larger than this; a larger one is a corrupt
   header, and following it would read a whole file for nothing. */
const MAX_TABLE_BYTES = 1024 * 1024;

function u16(buffer, offset) {
  return offset + 2 <= buffer.length ? buffer.readUInt16BE(offset) : null;
}

function u32(buffer, offset) {
  return offset + 4 <= buffer.length ? buffer.readUInt32BE(offset) : null;
}

/** Reads exactly `length` bytes from `start`, or fewer at the end of the file. */
function reader(fd) {
  return (start, length) => {
    if (!Number.isFinite(start) || !Number.isFinite(length) || start < 0 || length <= 0) return Buffer.alloc(0);
    const buffer = Buffer.alloc(length);
    try {
      const got = fs.readSync(fd, buffer, 0, length, start);
      return buffer.subarray(0, got);
    } catch (_) {
      return Buffer.alloc(0);
    }
  };
}

function decodeName(buffer, platformId) {
  /* Windows records are UTF-16BE; Mac records are Roman (a byte per character
     for the names that matter here). */
  if (platformId === 3 || platformId === 0) {
    let text = '';
    for (let i = 0; i + 1 < buffer.length; i += 2) text += String.fromCharCode(buffer.readUInt16BE(i));
    return text;
  }
  if (platformId === 1) return buffer.toString('latin1');
  return '';
}

/**
 * The family of one face, from its `name` table.
 *
 * Name 16 (typographic family) wins over name 1: in a family with several
 * weights and widths, name 1 is the combined style name ("Advent Pro Extra
 * Light") and name 16 is the family proper. English records are preferred, but
 * any readable record beats none — a Japanese family has no English name.
 */
function familyFromFace(read, faceOffset) {
  const header = read(faceOffset, 12);
  if (header.length < 12) return '';
  const numTables = u16(header, 4);
  if (!numTables || numTables > 4096) return '';
  const records = read(faceOffset + 12, numTables * 16);
  let nameTable = null;
  for (let i = 0; i < numTables; i += 1) {
    const at = i * 16;
    if (at + 16 > records.length) break;
    if (records.toString('latin1', at, at + 4) !== 'name') continue;
    const offset = u32(records, at + 8);
    const length = u32(records, at + 12);
    if (offset !== null && length !== null) nameTable = { offset, length };
    break;
  }
  if (!nameTable) return '';
  const head = read(nameTable.offset, 6);
  const count = u16(head, 2);
  const stringsAt = u16(head, 4);
  if (!count || stringsAt === null || count > 4096) return '';
  const list = read(nameTable.offset + 6, count * 12);
  const found = [];
  for (let i = 0; i < count; i += 1) {
    const at = i * 12;
    if (at + 12 > list.length) break;
    const platformId = u16(list, at);
    const languageId = u16(list, at + 4);
    const nameId = u16(list, at + 6);
    const length = u16(list, at + 8);
    const offset = u16(list, at + 10);
    if (platformId === null || nameId === null || length === null || offset === null) continue;
    if (nameId !== 1 && nameId !== 16) continue;
    if (length === 0 || length > 512) continue;
    const text = decodeName(read(nameTable.offset + stringsAt + offset, length), platformId).trim();
    if (!text) continue;
    const english = (platformId === 3 && (languageId === 0x0409 || (languageId & 0xff) === 0x09)) || (platformId === 1 && languageId === 0);
    found.push({ nameId, text, english, windows: platformId === 3 });
  }
  if (!found.length) return '';
  const pick = (nameId) => {
    const of = found.filter((record) => record.nameId === nameId);
    return of.find((record) => record.windows && record.english)
      || of.find((record) => record.windows)
      || of.find((record) => record.english)
      || of[0]
      || null;
  };
  const family = pick(16) || pick(1);
  return family ? family.text : '';
}

/** Every face offset in a file: one for a plain font, several for a collection. */
function faceOffsets(read) {
  const header = read(0, 12);
  if (header.length < 12) return [];
  if (header.toString('latin1', 0, 4) !== 'ttcf') return [0];
  const count = u32(header, 8);
  if (!count || count > 4096) return [];
  const table = read(12, count * 4);
  const offsets = [];
  for (let i = 0; i < count; i += 1) {
    const offset = u32(table, i * 4);
    if (offset !== null) offsets.push(offset);
  }
  return offsets;
}

/** The families one font file declares. */
function familiesInFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch (_) {
    return [];
  }
  try {
    const read = reader(fd);
    const families = [];
    for (const offset of faceOffsets(read)) {
      const family = familyFromFace(read, offset);
      /* A name of one character is not a family, and a name starting with a dot
         is a system placeholder (".SF NS" and friends) that other apps must not
         offer. */
      if (family && family.length > 1 && !family.startsWith('.')) families.push(family);
    }
    return families;
  } finally {
    fs.closeSync(fd);
  }
}

/** The folders that hold the fonts this platform installs. */
function fontDirectories(platform = process.platform, home = os.homedir()) {
  if (platform === 'darwin') {
    return [
      '/System/Library/Fonts',
      '/Library/Fonts',
      path.join(home, 'Library/Fonts'),
      '/System/Library/AssetsV2/com_apple_MobileAsset_Font7',
    ];
  }
  if (platform === 'win32') {
    const winDir = process.env.WINDIR || 'C:\\Windows';
    return [path.join(winDir, 'Fonts'), path.join(home, 'AppData', 'Local', 'Microsoft', 'Windows', 'Fonts')];
  }
  return ['/usr/share/fonts', '/usr/local/share/fonts', path.join(home, '.fonts'), path.join(home, '.local/share/fonts')];
}

/**
 * Every font family under `directories`, sorted, without duplicates.
 *
 * A file that cannot be read is skipped, not guessed at: a guess is what put
 * "Advent Pro-Extra Light" in the picker in the first place.
 */
function scanSystemFonts(directories = fontDirectories()) {
  const families = new Set();
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!FONT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      for (const family of familiesInFile(full)) families.add(family);
    }
  };
  directories.forEach(walk);
  return Array.from(families).sort((a, b) => a.localeCompare(b));
}

module.exports = { scanSystemFonts, familiesInFile, familyFromFace, faceOffsets, fontDirectories, MAX_TABLE_BYTES };
