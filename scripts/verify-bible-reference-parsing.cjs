#!/usr/bin/env node
const assert = require('assert');
const bible = require('../src/electron/bible-service.cjs');

const cases = [
  ['John 3 16', 'John 3:16'],
  ['Jn 3 16', 'John 3:16'],
  /* The separators a printed Bible puts between chapter and verse. */
  ['John 3.16', 'John 3:16'],
  ['John 3,16', 'John 3:16'],
  ['1. Samuel 3.16', '1 Samuel 3:16'],
  ['1Cor 13 4', '1 Corinthians 13:4'],
  ['First Corinthians chapter 13 verse 4', '1 Corinthians 13:4'],
  ['Genesis chapter 1 verse 16', 'Genesis 1:16'],
  ['Psalm 23 1', 'Psalms 23:1'],
  ['John 3:', 'John 3:1'],
  ['Judges 1', 'Judges 1:1'],
  ['Jude 1', 'Jude 1:1'],
  ['Rev 22 21', 'Revelation 22:21'],
  /* Ranges: a chapter range opens at verse 1, and a passage that runs into the
     next chapter opens on the verse named first. */
  ['Ps 23-24', 'Psalms 23:1'],
  ['John 3:16-4:2', 'John 3:16'],
];

for (const [query, expected] of cases) {
  const result = bible.search('KJV', query, 1)[0];
  assert(result, `Expected a result for "${query}"`);
  assert.strictEqual(result.reference, expected, `"${query}" resolved to ${result.reference}, expected ${expected}`);
}

/* A chapter range reads both chapters and stops at the last verse of the second
   rather than at the limit or in the chapter after it. */
const chapters = bible.search('KJV', 'Psalms 23-24', 200).map((verse) => verse.reference);
assert.deepStrictEqual(chapters, [
  ...Array.from({ length: 6 }, (_, i) => `Psalms 23:${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => `Psalms 24:${i + 1}`),
], 'Psalm 23-24 reads 6 verses and then the 10 of Psalm 24');

/* A cross-chapter range starts and ends on the verses it names, whatever
   separator it was typed with. */
const across = bible.search('KJV', 'John 3.16-4.2', 200);
assert.strictEqual(across[0].reference, 'John 3:16', 'a cross-chapter range opens on its first verse');
assert.strictEqual(across[across.length - 1].reference, 'John 4:2', 'and ends on the verse it names in the second chapter');
assert(across.every((verse) => (verse.chapter === 3 && verse.verse >= 16) || (verse.chapter === 4 && verse.verse <= 2)),
  'no verse outside the range may be returned');

/* `verseGiven` says whether the operator named a verse at all: the panel must
   not select a whole chapter as if a range had been typed, and must treat a
   named verse or verse range as one. */
for (const [query, expected] of [
  ['John 3', false],
  ['Ps 23-24', false],
  ['John 3:', false],
  ['John 3:16', true],
  ['John 3:16-18', true],
  ['John 3.16-4.2', true],
]) {
  const parsed = bible.parseReference(query);
  assert(parsed, `Expected "${query}" to parse`);
  assert.strictEqual(parsed.verseGiven, expected, `"${query}" reported verseGiven=${parsed.verseGiven}`);
}

/* The bounds the panel opens and sends from: a bare chapter is one chapter from
   verse 1, a chapter range ends on the chapter it names, and a named verse
   range stays inside its verses. */
const bareChapter = bible.parseReference('John 3');
assert.strictEqual(bareChapter.chapterEnd, bareChapter.chapter, 'a bare chapter ends on itself');
assert.strictEqual(bareChapter.verseStart, 1, 'and starts at verse 1');
const chapterRange = bible.parseReference('Ps 23-24');
assert.strictEqual(chapterRange.chapterEnd, 24, 'a chapter range ends on the chapter it names');
const verseRange = bible.parseReference('John 3:16-18');
assert.deepStrictEqual([verseRange.verseStart, verseRange.verseEnd], [16, 18], 'a verse range keeps its verses');
const acrossChapter = bible.parseReference('John 3:16-4:2');
assert.deepStrictEqual([acrossChapter.chapter, acrossChapter.chapterEnd, acrossChapter.verseStart, acrossChapter.verseEnd], [3, 4, 16, 2],
  'a cross-chapter range names both chapters and both verses');

const phraseResults = bible.search('KJV', 'Jesus said unto them', 20);
assert(phraseResults.length > 0, 'Expected phrase search results for "Jesus said unto them"');
assert(
  phraseResults.every((verse) => ['jesus', 'said', 'unto', 'them'].every((token) => String(`${verse.reference} ${verse.text}`).toLowerCase().includes(token))),
  'Phrase search should return verses containing every query token',
);

const faithResults = bible.search('KJV', 'faith', 20);
assert(faithResults.length > 0, 'Expected word search results for "faith"');
assert(
  faithResults.every((verse) => String(`${verse.reference} ${verse.text}`).toLowerCase().includes('faith')),
  'Word search should return verses containing the query word',
);

console.log(`Verified ${cases.length} Bible reference parsing cases, the verseGiven flag, chapter and cross-chapter ranges, plus phrase/word keyword search.`);
