const assert = require('node:assert/strict');
const { createVerseDetectionService } = require('../src/electron/verse-detection-service.cjs');

const service = createVerseDetectionService();
const options = { versionId: 'KJV', modes: ['direct'], limit: 3, minConfidence: 0.3 };
const fixtures = [
  ['John chapter three verse sixteen', 'John 3:16'],
  ['please turn with me to first Corinthians chapter thirteen verse four', '1 Corinthians 13:4'],
  ['romance chapter eight verse twenty eight', 'Romans 8:28'],
  /* A literal book outranks a sound-alike guess, and the guess may not add a
     second book. This sentence came back as Isaiah 5:6. */
  ['Proverbs chapter three verse Vas is five and six', 'Proverbs 3:5-6'],
  ['Colossians chapter three verse Vas is twenty three', 'Colossians 3:23'],
  ['fill him on chapter one verse six', 'Philemon 1:6'],
  ['Habacuc chapter two verse four', 'Habakkuk 2:4'],
  ['Juan capitulo tres versiculo dieciseis', 'John 3:16'],
  ['Jean chapitre trois verset seize', 'John 3:16'],
  ['John chapter three verse twenty and eight', 'John 3:28'],
  ['Romans chapter eight verses twenty eight to thirty', 'Romans 8:28-30'],

  /* Spanish and French by book name, not by phonetic luck. "Juan" and "Jean"
     above resolve because they sound like "John"; nothing sounds "Salmos" into
     "Psalms" or "Apocalipsis" into "Revelation" — those need the native names
     carried in ALL_BOOKS. */
  ['Génesis capítulo uno versículo uno', 'Genesis 1:1'],
  ['Salmos capítulo veintitrés versículo uno', 'Psalms 23:1'],
  ['Apocalipsis capítulo veintiuno versículo cuatro', 'Revelation 21:4'],
  ['San Mateo capítulo cinco versículo nueve', 'Matthew 5:9'],
  ['Efesios capítulo dos versículo ocho', 'Ephesians 2:8'],
  ['Genèse chapitre un verset un', 'Genesis 1:1'],
  ['Apocalypse chapitre vingt et un verset quatre', 'Revelation 21:4'],
  ['Cantique chapitre deux verset un', 'Song of Solomon 2:1'],

  /* French hyphenates its compound numbers, so the recogniser hands back one
     token. "quatre-vingt-trois" is the case that fails on a naive split: four,
     twenty and three add up to 27, not 83. */
  ['Psaumes chapitre vingt-trois verset un', 'Psalms 23:1'],
  ['Psaumes chapitre quatre-vingt-trois verset un', 'Psalms 83:1'],
  ['Ésaïe chapitre quarante verset trente-et-un', 'Isaiah 40:31'],
  ['Jean chapitre dix-sept verset trois', 'John 17:3'],
];

for (const [transcript, expected] of fixtures) {
  const actual = service.detect(transcript, options).detections[0]?.displayRef;
  assert.equal(actual, expected, transcript);
}

assert.equal(service.detect('John chapter three', options).detections.length, 0);

/* One number after a book is a chapter, and nothing is projected from it:
   "Psalm forty six" was Psalms 40:6 because "forty six" was read as 40 and 6.
   The number is counted whole, so 46 is one number and 119 is one number. */
for (const [transcript, book, chapter] of [
  ['Psalm forty six', 'Psalms', 46],
  ['Psalm forty-six', 'Psalms', 46],
  ['Psalm 46', 'Psalms', 46],
  ['Psalm twenty three', 'Psalms', 23],
  ['Psalm one hundred and nineteen', 'Psalms', 119],
  ['Psalm a hundred and nineteen', 'Psalms', 119],
  ['Psalm one hundred and twenty one', 'Psalms', 121],
  ['Psalm a hundred and twenty one', 'Psalms', 121],
  ['Psalm 119', 'Psalms', 119],
  ['Psalm 121', 'Psalms', 121],
  ['Proverbs three five six', 'Proverbs', 3],
]) {
  assert.equal(service.detect(transcript, options).detections.length, 0, `${transcript} must project no verse`);
  const parsed = service.detect(transcript, options);
  assert.equal(parsed.ok, true, transcript);
}

/* Two numbers are chapter and verse, because that is what the speaker means. */
for (const [transcript, expected] of [
  ['Psalm twenty three one', 'Psalms 23:1'],
  ['John three sixteen', 'John 3:16'],
  ['jhon three sixteen', 'John 3:16'],
  ['Romans eight twenty eight', 'Romans 8:28'],
  ['Psalm forty six one', 'Psalms 46:1'],
  ['Proverbs three five and six', 'Proverbs 3:5-6'],
]) {
  assert.equal(service.detect(transcript, options).detections[0]?.displayRef, expected, transcript);
}
assert.equal(service.detect('Psalm forty six verse one', options).detections[0]?.displayRef, 'Psalms 46:1');
/* "verse …" alone reads from the chapter just named, so name it first. */
assert.equal(service.detect('John chapter three verse sixteen', options).detections[0]?.displayRef, 'John 3:16');
assert.equal(service.detect('verse sixteen', options).detections[0]?.displayRef, 'John 3:16');

/* A quote is a guess, so the wall shows it on the second look. The live path
   asks every 2 s; these ask twice, the way it does. */
const askQuote = (text) => {
  const options = { versionId: 'KJV', modes: ['verbatim'], limit: 3, minConfidence: 0.3, isFinal: true };
  service.detect(text, options);
  return service.detect(text, options).detections[0];
};
assert.equal(askQuote('For God so loved the world that he gave his only begotten Son')?.displayRef, 'John 3:16');
assert.equal(askQuote('The Lord is my shepherd I shall not want')?.displayRef, 'Psalms 23:1');

// False positive prevention tests:
// 1. General sermon speech should NOT produce detections
const sermonSpeech = service.detect('We welcome everyone to church this morning, let us pray and thank God for this beautiful day', {
  versionId: 'KJV', modes: ['direct', 'contextual', 'verbatim', 'semantic'], limit: 3, minConfidence: 0.45, isFinal: true,
});
assert.equal(sermonSpeech.detections.length, 0, 'General sermon speech should not produce false positive detections');

// 2. Homonym words (mark, job, acts) in normal speech should not trigger books
const homonymSpeech = service.detect('It is just a mark of true leadership to do a good job', {
  versionId: 'KJV', modes: ['direct', 'contextual'], limit: 3, minConfidence: 0.45, isFinal: true,
});
assert.equal(homonymSpeech.detections.length, 0, 'Homonym English words should not trigger false book references');

console.log(`live scripture parser passed (${fixtures.length + 6} fixtures)`);
