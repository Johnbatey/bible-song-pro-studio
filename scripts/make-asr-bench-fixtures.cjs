#!/usr/bin/env node
/* =========================================================================
   make-asr-bench-fixtures — builds the fixed ASR/matcher evaluation set
   -------------------------------------------------------------------------
   The benchmark needs the same audio every time, so the clips are generated
   once and checked in beside this script's output manifest. They are real
   speech waveforms (macOS `say`, several voices and speaking rates) but the
   speech itself is synthesised, not recorded from a sermon: no congregation,
   no room, no microphone. That is stated in the report and in
   docs/asr-bench-baseline.md, and it is why the benchmark also runs a
   noise-mixed condition — see scripts/asr-bench.cjs.

   Each clip says a reference out loud ("Psalm twenty three, verse one") and
   then quotes the verse, which is what a preacher does and what gives the
   verse matcher something to match on. The manifest records the exact spoken
   words (ground truth for WER) and the true reference (ground truth for
   top-1/top-5).

   Run: node scripts/make-asr-bench-fixtures.cjs        (needs macOS `say`
        and `afconvert`; regenerating rewrites the checked-in wavs)
   ========================================================================= */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tests', 'fixtures', 'asr-bench');
const KJV = require(path.join(ROOT, 'assets', 'bibles', 'KJV.json'));

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** How a speaker says a number 0-150. */
function words(n) {
  n = Number(n);
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
  const rest = n % 100;
  return ONES[Math.floor(n / 100)] + ' hundred' + (rest ? ' ' + words(rest) : '');
}

/* Which verse, and how the reference is said. Chapter and verse are spoken as
   words, because that is what a preacher says and what the app's reference
   parser is built to hear. */
const PLAN = [
  ['John', 3, 16, 'Samantha', 'Turn with me to John chapter three, verse sixteen.'],
  ['Psalms', 23, 1, 'Daniel', 'The scripture says in Psalm twenty three, verse one.'],
  ['Romans', 8, 28, 'Karen', 'Now hear Romans chapter eight, verse twenty eight.'],
  ['Philippians', 4, 13, 'Alex', 'Philippians chapter four, verse thirteen says this.'],
  ['Genesis', 1, 1, 'Samantha', 'Let us begin at Genesis chapter one, verse one.'],
  ['Isaiah', 40, 31, 'Moira', 'Isaiah chapter forty, verse thirty one.'],
  ['Jeremiah', 29, 11, 'Daniel', 'Look with me at Jeremiah twenty nine, verse eleven.'],
  ['Matthew', 5, 14, 'Karen', 'Jesus said in Matthew chapter five, verse fourteen.'],
  ['Hebrews', 11, 1, 'Alex', 'Hebrews eleven, verse one, tells us.'],
  ['Psalms', 46, 1, 'Tessa', 'Psalm forty six, verse one.'],
  ['Proverbs', 3, 5, 'Samantha', 'Proverbs chapter three, verse five.'],
  ['Ephesians', 2, 8, 'Daniel', 'Ephesians chapter two, verse eight.'],
  ['2 Timothy', 1, 7, 'Karen', 'Second Timothy chapter one, verse seven.'],
  ['Joshua', 1, 9, 'Alex', 'Joshua chapter one, verse nine.'],
  ['Galatians', 5, 22, 'Moira', 'Galatians five, verse twenty two.'],
  ['1 Corinthians', 13, 4, 'Tessa', 'First Corinthians thirteen, verse four.'],
  ['Revelation', 21, 4, 'Samantha', 'Revelation chapter twenty one, verse four.'],
  ['Luke', 2, 14, 'Daniel', 'Luke chapter two, verse fourteen.'],
  ['Acts', 1, 8, 'Karen', 'Acts chapter one, verse eight.'],
  ['Mark', 10, 27, 'Alex', 'Mark chapter ten, verse twenty seven.'],
  ['Deuteronomy', 6, 5, 'Moira', 'Deuteronomy chapter six, verse five.'],
  ['Psalms', 119, 105, 'Tessa', 'Psalm one hundred nineteen, verse one hundred five.'],
  ['Micah', 6, 8, 'Samantha', 'Micah chapter six, verse eight.'],
  ['Zechariah', 4, 6, 'Daniel', 'Zechariah chapter four, verse six.'],
  ['Lamentations', 3, 22, 'Karen', 'Lamentations three, verse twenty two.'],
  ['Nehemiah', 8, 10, 'Alex', 'Nehemiah chapter eight, verse ten.'],
  ['Exodus', 14, 14, 'Moira', 'Exodus fourteen, verse fourteen.'],
  ['Numbers', 6, 24, 'Tessa', 'Numbers chapter six, verse twenty four.'],
  ['Ruth', 1, 16, 'Samantha', 'Ruth chapter one, verse sixteen.'],
  ['Job', 19, 25, 'Daniel', 'Job chapter nineteen, verse twenty five.'],
  ['Ecclesiastes', 3, 1, 'Karen', 'Ecclesiastes chapter three, verse one.'],
  ['1 John', 4, 8, 'Alex', 'First John chapter four, verse eight.'],
  ['James', 1, 5, 'Moira', 'James chapter one, verse five.'],
  ['1 Peter', 5, 7, 'Tessa', 'First Peter chapter five, verse seven.'],
  ['2 Chronicles', 7, 14, 'Samantha', 'Second Chronicles seven, verse fourteen.'],
  ['Daniel', 3, 17, 'Daniel', 'Daniel chapter three, verse seventeen.'],
];

/* Trailing sermon phrasing, so clips are long enough to be a real utterance
   and so the matcher sees a sentence, not a citation on its own. */
const TAILS = [
  'This is the word of the Lord.',
  'Let the word of God speak to your heart today.',
  'Listen carefully, church, and take this into this week.',
  'Write it down, and let it stay with you.',
];

/** The verse trimmed to a quote a preacher would read out loud. */
function quote(book, chapter, verse, maxWords) {
  const text = String(KJV[book]?.[String(chapter)]?.[String(verse)] || '');
  const wordsList = text.replace(/\s+/g, ' ').trim().split(' ');
  return wordsList.slice(0, maxWords).join(' ').replace(/[,;:]$/, '') + '.';
}

function main() {
  if (process.platform !== 'darwin') {
    console.error('make-asr-bench-fixtures: macOS `say` and `afconvert` are needed to regenerate the clips');
    process.exit(1);
  }
  fs.mkdirSync(OUT, { recursive: true });

  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bsp-bench-'));
  const manifest = [];

  PLAN.forEach(([book, chapter, verse, voice, lead], index) => {
    const id = String(index + 1).padStart(2, '0');
    const filename = `${id}-${book.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${chapter}-${verse}.wav`;
    const body = `${lead} ${quote(book, chapter, verse, 9 + (index % 4) * 3)} ${TAILS[index % TAILS.length]}`;
    const spoken = body.replace(/\s+/g, ' ').trim();

    const aiff = path.join(tmp, `${id}.aiff`);
    const wav = path.join(OUT, filename);
    execFileSync('say', ['-v', voice, '-r', String(168 + (index % 5) * 8), '-o', aiff, spoken]);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav]);

    const bytes = fs.statSync(wav).size;
    /* 16-bit mono: 32 000 bytes a second, plus a 44-byte header. */
    const seconds = Number(((bytes - 44) / 32000).toFixed(2));
    manifest.push({
      file: filename,
      voice,
      seconds,
      bytes,
      text: spoken,
      reference: { book, chapter, verse },
    });
    console.log(`  ${filename.padEnd(34)} ${String(seconds).padStart(5)} s  ${voice.padEnd(9)} ${book} ${chapter}:${verse}`);
  });

  fs.writeFileSync(
    path.join(OUT, 'manifest.json'),
    JSON.stringify({
      note: 'Synthesised sermon-style speech (macOS say). Ground truth is the exact spoken text; '
        + 'the reference is the verse the clip names. Regenerate with scripts/make-asr-bench-fixtures.cjs.',
      sampleRate: 16000,
      clips: manifest,
    }, null, 2) + '\n',
    'utf8',
  );
  const total = manifest.reduce((sum, clip) => sum + clip.bytes, 0);
  console.log(`\n${manifest.length} clips, ${(total / 1048576).toFixed(1)} MB, written to ${path.relative(ROOT, OUT)}`);
}

main();
