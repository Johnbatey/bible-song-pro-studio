import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

const { createVerseDetectionService } = require('../../src/electron/verse-detection-service.cjs');
const { createLiveScriptureParser } = require('../../src/electron/live-scripture-parser.cjs');
const bible = require('../../src/electron/bible-service.cjs');
const manifest = require('../fixtures/asr-real/manifest.json');

describe('Live Scripture Parser & Speech Detection', () => {
  const service = createVerseDetectionService();
  const options = { versionId: 'KJV', modes: ['direct'], limit: 3, minConfidence: 0.3 };

  const fixtures = [
    ['John chapter three verse sixteen', 'John 3:16'],
    ['please turn with me to first Corinthians chapter thirteen verse four', '1 Corinthians 13:4'],
    ['romance chapter eight verse twenty eight', 'Romans 8:28'],
    ['fill him on chapter one verse six', 'Philemon 1:6'],
    ['Habacuc chapter two verse four', 'Habakkuk 2:4'],
    ['Juan capitulo tres versiculo dieciseis', 'John 3:16'],
    ['Jean chapitre trois verset seize', 'John 3:16'],
    ['Génesis capítulo uno versículo uno', 'Genesis 1:1'],
    ['Salmos capítulo veintitrés versículo uno', 'Psalms 23:1'],
    ['Apocalipsis capítulo veintiuno versículo cuatro', 'Revelation 21:4'],
    ['Genèse chapitre un verset un', 'Genesis 1:1'],
    ['Psaumes chapitre vingt-trois verset un', 'Psalms 23:1'],
    ['Psaumes chapitre quatre-vingt-trois verset un', 'Psalms 83:1'],
    ['Ésaïe chapitre quarante verset trente-et-un', 'Isaiah 40:31'],
    ['Jean chapitre dix-sept verset trois', 'John 17:3'],
  ];

  fixtures.forEach(([transcript, expected]) => {
    it(`correctly parses: "${transcript}" -> ${expected}`, () => {
      const actual = service.detect(transcript, options).detections[0]?.displayRef;
      expect(actual).toBe(expected);
    });
  });

  it('rejects incomplete references like "John chapter three"', () => {
    expect(service.detect('John chapter three', options).detections.length).toBe(0);
  });

  it('detects verbatim quotes accurately', () => {
    /* Two looks, because a quote is a guess: the wall shows it once the next
       window agrees. The live path asks every 2 s; the test asks twice. */
    const ask = () => service.detect('For God so loved the world that he gave his only begotten Son', {
      versionId: 'KJV',
      modes: ['verbatim'],
      limit: 3,
      minConfidence: 0.3,
      isFinal: true,
    }).detections[0];
    ask();
    expect(ask()?.displayRef).toBe('John 3:16');
    /* Two real searches over the corpus: 5 s is vitest's default, and on a
       machine running the rest of the suite at the same time this took 5.5 s
       and failed a parse that is correct. The timeout is a hang guard, not the
       assertion; the answer above is unchanged. */
  }, 20000);

  it('prevents false positives from general sermon talk', () => {
    const sermon = service.detect('We welcome everyone to church this morning, let us pray and thank God for this beautiful day', {
      versionId: 'KJV',
      modes: ['direct', 'contextual', 'verbatim', 'semantic'],
      limit: 3,
      minConfidence: 0.45,
      isFinal: true,
    });
    expect(sermon.detections.length).toBe(0);
  });
});

/*
 * The two faults heard on the real takes, and the near misses around them. The
 * sentences live in tests/fixtures/asr-real/manifest.json beside the words that
 * were heard in the takes, so the suite and the replay share one list and a
 * parser change cannot bring the wrong verses back without a red test.
 *
 * - A bare number after a book name is a chapter. It is a verse only when a
 *   verse marker was spoken, or a joining word pairs two verse numbers.
 * - Once a literal book is matched, the sound-alike guess may not change the
 *   book or add a second one in the same utterance.
 */
describe('a spoken address holds only what was said', () => {
  const detectionService = createVerseDetectionService();
  const parser = createLiveScriptureParser({
    verseIndex: { tokenize: () => [], getIndex: () => ({ postings: new Map(), docs: [] }) },
  });
  const directOnly = { versionId: 'KJV', modes: ['direct'], limit: 3, minConfidence: 0.3 };

  for (const item of manifest.parserCases.cases) {
    const expected = item.verse === null
      ? `${item.book} ${item.chapter}, chapter only`
      : `${item.book} ${item.chapter}:${item.verse}`;
    it(`${JSON.stringify(item.spoken)} -> ${expected}`, () => {
      const parsed = parser.parseDirect(item.spoken, 'KJV');
      expect(parsed?.book, item.why).toBe(item.book);
      expect(parsed?.chapter, item.why).toBe(item.chapter);
      if (item.verse === null) {
        /* Chapter only: the parser names the chapter and no verse, so the
           detection path projects nothing from the number. */
        expect(parsed?.contextOnly, item.why).toBe(true);
        expect(parsed?.reason, item.why).toBe('chapter-only');
        expect(detectionService.detect(item.spoken, directOnly).detections[0], item.why).toBeUndefined();
      } else {
        expect(parsed?.verseStart, item.why).toBe(Number(String(item.verse).split('-')[0]));
        const shown = detectionService.detect(item.spoken, directOnly).detections[0]?.displayRef;
        expect(shown, item.why).toBe(expected);
      }
    });
  }

  it('counts a spoken number whole, in every form a reader may say it', () => {
    const whole: Array<[string[], number]> = [
      [['forty', 'six'], 46],
      [['forty-six'], 46],
      [['46'], 46],
      [['one', 'hundred', 'and', 'nineteen'], 119],
      [['a', 'hundred', 'and', 'nineteen'], 119],
      [['a', 'hundred', 'and', 'twenty', 'one'], 121],
      [['twenty', 'and', 'eight'], 28],
    ];
    for (const [tokens, value] of whole) {
      expect(parser.numberPhraseValue(tokens), tokens.join(' ')).toBe(value);
    }
    /* Two numbers, not one: "twenty three one" is 23 and then 1, and "eight
       twenty eight" is 8 and then 28. Adding them up is how the wall got 24
       and 36. */
    for (const tokens of [['twenty', 'three', 'one'], ['eight', 'twenty', 'eight']]) {
      expect(parser.numberPhraseValue(tokens), tokens.join(' ')).toBeNull();
    }
  });

  it('keeps the rule on the typed path too: a typed bare number is a chapter', () => {
    const typed = bible.parseReference('Psalm 46');
    expect(typed.verseGiven).toBe(false);
    expect([typed.book, typed.chapter, typed.verseStart]).toEqual(['Psalms', 46, 1]);
    expect(bible.parseReference('Psalm 23:1').verseGiven).toBe(true);
  });
});

/*
 * What the wall is allowed to show, as opposed to what the parser understood.
 *
 * A chapter is a place, not a reading: "John chapter 3" holds and the wall
 * waits. A guessed verse must clear a higher bar than a citation that was
 * spoken, and when one book was named no other book may be guessed in the same
 * window. These three rules are what keeps a wrong verse off the screen.
 */
describe('what the wall may show', () => {
  const service = createVerseDetectionService();
  const live = { versionId: 'KJV', modes: ['direct', 'contextual', 'verbatim', 'semantic'], limit: 6, minConfidence: 0.35, isFinal: true };
  const shown = (text: string) => service.detect(text, live).detections;

  it('holds a citation of a chapter, and projects no verse from it', () => {
    expect(shown('john chapter 3')).toEqual([]);
    expect(shown('Now, john chapter 3, beginning at verse 16.')).toEqual([]);
    expect(shown('Romans chapter 8')).toEqual([]);
  });

  it('still projects the verse once the verse number is said', () => {
    expect(shown('John chapter three verse sixteen')[0]?.displayRef).toBe('John 3:16');
    expect(shown('Proverbs chapter three verse five and six')[0]?.displayRef).toBe('Proverbs 3:5-6');
  });

  it('holds a book named without a chapter or a verse', () => {
    expect(shown('in the book of John')).toEqual([]);
  });

  it('does not guess a second book once a book was named', () => {
    /* The window names Isaiah and then carries the words of a psalm. The
       psalm is not an alternative to the address, it is a different book. */
    const list = shown('Turn with me to Isaiah chapter forty one verse ten and he shall give his angels charge over thee');
    expect(list.length).toBeGreaterThan(0);
    expect(list.map((hit) => hit.book)).toEqual(['Isaiah']);
    expect(list[0].displayRef).toBe('Isaiah 41:10');
  });

  it('makes a guess be seen twice before the wall shows it', () => {
    const fresh = createVerseDetectionService();
    const quote = 'The Lord is my shepherd I shall not want he maketh me to lie down';
    /* The words alone are enough to find Psalms 23:1, and that is not enough
       to show it: one look arms the guess, the next one shows it. */
    expect(fresh.detect(quote, live).detections).toEqual([]);
    expect(fresh.detect(`${quote} in green pastures`, live).detections[0]?.displayRef).toBe('Psalms 23:1');
    /* Two real searches over the corpus: 5 s is vitest's default, and on a
       machine running the rest of the suite this took 6.2 s and failed a rule
       that holds. The timeout is a hang guard, not the assertion; the two
       expectations above are unchanged. */
  }, 20000);

  it('keeps a guess off the wall when the next look disagrees', () => {
    const fresh = createVerseDetectionService();
    expect(fresh.detect('But the fruit of the spirit is love joy peace longsuffering', live).detections).toEqual([]);
    expect(fresh.detect('The Lord is my rock and my fortress and my deliverer', live).detections).toEqual([]);
  });

  it('never makes a spoken citation wait for a second look', () => {
    const fresh = createVerseDetectionService();
    expect(fresh.detect('John chapter three verse sixteen', live).detections[0]?.displayRef).toBe('John 3:16');
  });

  it('admits a guess only above the floor', () => {
    const guessModes = new Set(['verbatim', 'semantic', 'quoted-verse-phrase', 'quoted-verse-bm25', 'quoted-verse-interim', 'quoted-verse-exact']);
    const spoken = new Set(['direct', 'spoken-reference', 'context-verse-reference']);
    for (const text of [
      'But the fruit of the spirit is love joy peace longsuffering',
      'The Lord is my shepherd I shall not want he maketh me to lie down',
      'We welcome everyone to church this morning, let us pray and thank God for this beautiful day',
    ]) {
      for (const hit of shown(text)) {
        if (!guessModes.has(String(hit.mode))) continue;
        expect(spoken.has(String(hit.mode)), hit.displayRef).toBe(false);
        expect(hit.confidence, `${hit.displayRef} [${hit.mode}]`).toBeGreaterThanOrEqual(0.65);
      }
    }
  });
});
