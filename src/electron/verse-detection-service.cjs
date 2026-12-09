const bibleService = require('./bible-service.cjs');
const refParser = require('./scripture-reference.cjs');
const { createVerseIndexService } = require('./verse-index-service.cjs');
const { createLiveScriptureParser } = require('./live-scripture-parser.cjs');

/*
 * What the wall is allowed to show.
 *
 * A chapter is not a verse. "John chapter 3" tells the operator where the
 * reader is; it does not say which verse he is about to read, and projecting
 * verse 1 from it puts a verse on the wall that nobody read. So a reference
 * with no verse number is held, and the panel can show the chapter while the
 * wall waits for the verse number or the verse words.
 *
 * A guessed verse has to clear a higher bar than a spoken citation. A citation
 * is evidence: the operator said a book, a chapter and a verse, and the only
 * question is how well the recogniser heard it. A quote or a paraphrase is a
 * guess from word overlap, and a weak one is how a wrong verse reaches the
 * wall on the lead-in before the verse is read.
 */
const CITATION_MODES = new Set(['direct', 'spoken-reference', 'context-verse-reference']);
const GUESS_FLOOR = 0.65;

/** Why a candidate did not reach the wall, at debug level only. */
function debugHold(reason, detail) {
  if (process.env.BSP_DEBUG_PARSER !== '1') return;
  // eslint-disable-next-line no-console
  console.debug(`[live-detect] held: ${reason} — ${detail}`);
}

function createVerseDetectionService() {
  const verseIndex = createVerseIndexService();
  const liveParser = createLiveScriptureParser({ verseIndex });
  /* The two looks a guess needs before the wall may show it. `pendingGuess` is
     the guess seen once and not yet repeated; `confirmedGuess` is the one the
     next window agreed with, which stays up while it keeps being the top
     answer. A spoken citation clears both: the operator said it, so it goes up
     at once and the guessing starts again from the next words. */
  let pendingGuess = null;
  let confirmedGuess = null;

  function detect(text, options = {}) {
    const versionId = options.versionId || 'KJV';
    const modes = options.modes || ['direct', 'contextual', 'verbatim'];
    const limit = options.limit || 10;
    const minConfidence = options.minConfidence || 0.3;
    const bibleData = bibleService.getData().versions[versionId] || bibleService.getData().versions.KJV || {};

    if (!text || typeof text !== 'string') {
      return { ok: true, detections: [], text: '' };
    }

    const detections = [];
    const seen = new Set();
    /** A spoken address is evidence; a match from the words is a guess. */
    const citationOrGuess = (detection) => (CITATION_MODES.has(String(detection.mode || '')) ? 'citation' : 'guess');
    /* Every book named as an address in this window, and the one book a
       citation pinned down. A second book may only be guessed when none was
       named: the same rule the parser applies to one utterance. */
    const citedBooks = new Set();
    let citedBook = null;

    // Mode 1: Direct scripture references
    if (modes.includes('direct')) {
      const parsed = liveParser.parseDirect(text, versionId);
      if (parsed && !parsed.contextOnly) {
        citedBook = parsed.book;
        const chapter = bibleData[parsed.book]?.[String(parsed.chapter)] || {};
        const verses = [];
        for (let v = parsed.verseStart; v <= parsed.verseEnd; v++) {
          if (chapter[String(v)]) verses.push({ verse: v, text: chapter[String(v)] });
        }
        if (verses.length) {
          const key = `${parsed.book}|${parsed.chapter}|${parsed.verseStart}`;
          seen.add(key);
          detections.push({
            mode: parsed.reason || 'direct', book: parsed.book, chapter: parsed.chapter,
            verseStart: parsed.verseStart, verseEnd: parsed.verseEnd,
            displayRef: `${parsed.book} ${parsed.chapter}:${parsed.verseStart}${parsed.verseEnd > parsed.verseStart ? `-${parsed.verseEnd}` : ''}`,
            text: verses.map((verse) => verse.text).join(' '), verses, confidence: parsed.confidence || 0.95,
          });
        }
      }
      // A book/chapter-only phrase establishes context for a following "verse …".
      // Do not turn it into verse 1 as the legacy stateless parser did.
      const refs = refParser.extractReferences(text);
      refs.forEach((ref) => {
        if (ref.verseGiven === false) {
          /* Held: the chapter is a place, not a reading. */
          debugHold('chapter only, no verse spoken', `${ref.book} ${ref.chapter} ("${text.slice(ref.matchStart, ref.matchStart + 40)}")`);
          if (!citedBook) citedBooks.add(ref.book);
          return;
        }
        citedBooks.add(ref.book);
        const chapter = bibleData[ref.book]?.[String(ref.chapter)];
        if (!chapter) return;
        const verses = [];
        const endV = ref.verseEnd || ref.verseStart;
        for (let v = ref.verseStart; v <= endV && v < 200; v++) {
          const vt = chapter[String(v)];
          if (vt) verses.push({ verse: v, text: vt });
        }
        if (verses.length === 0) return;
        const key = `${ref.book}|${ref.chapter}|${ref.verseStart}`;
        if (seen.has(key)) return;
        seen.add(key);
        detections.push({
          mode: 'direct',
          book: ref.book,
          chapter: ref.chapter,
          verseStart: ref.verseStart,
          verseEnd: ref.verseEnd || ref.verseStart,
          displayRef: ref.displayRef,
          text: verses.map((v) => v.text).join(' '),
          verses,
          confidence: ref.confidence,
        });
      });
    }

    // Mode 2: Contextual hints ("in the book of John", "as Paul wrote")
    //
    // Held, not projected. A hint names a book, not a verse, and the code here
    // filled in chapter 1 and verse 1 when nothing said so — a verse on the
    // wall that nobody read. The hint is still a citation of a book, so it
    // keeps other books out (citedBooks) while the wall waits.
    if (modes.includes('contextual')) {
      refParser.extractContextualHints(text).forEach((hint) => {
        citedBooks.add(hint.book);
        debugHold('book named without a verse', `${hint.book} ("${hint.hintText}")`);
      });
    }

    // Mode 3: Verbatim quote matching, scored over BM25 candidates rather than the
    // whole corpus — same answers, ~100x less work per call.
    if (modes.includes('verbatim') && detections.length < limit) {
      liveParser.quoteCandidates(text, versionId, { interim: options.isFinal === false, limit }).forEach((v) => {
        const key = `vb|${v.book}|${v.chapter}|${v.verseStart}`;
        if (seen.has(key)) return;
        seen.add(key);
        detections.push({
          mode: v.reason, book: v.book, chapter: v.chapter, verseStart: v.verseStart,
          verseEnd: v.verseEnd, displayRef: `${v.book} ${v.chapter}:${v.verseStart}`,
          text: v.excerpt, verses: [{ verse: v.verseStart, text: v.excerpt }],
          confidence: v.confidence, wordOverlap: v.score,
        });
      });
      const candidates = verseIndex.search(text, { versionId, limit: 60 }).map((hit) => {
        const cleaned = hit.text.replace(/[^\w\s']/g, '').toLowerCase();
        const words = cleaned.split(/\s+/);
        return {
          book: hit.book, chapter: hit.chapter, verse: hit.verse,
          text: cleaned, original: hit.text, words, wordSet: new Set(words),
        };
      });
      const verbatim = refParser.findVerbatimQuotes(text, bibleData, versionId, candidates);
      verbatim.forEach((v) => {
        const key = `vb|${v.book}|${v.chapter}|${v.verse}`;
        if (seen.has(key)) return;
        seen.add(key);
        detections.push({
          mode: 'verbatim',
          book: v.book,
          chapter: v.chapter,
          verseStart: v.verse,
          verseEnd: v.verse,
          displayRef: v.reference,
          text: v.text,
          verses: [{ verse: v.verse, text: v.text }],
          confidence: v.confidence,
          wordOverlap: v.wordOverlap,
        });
      });
    }

    // Mode 4: Semantic — BM25 over the verse index, for genuine paraphrases.
    // Strictly gated to prevent conversational fluff or numbers from hallucinating random verses.
    if (modes.includes('semantic') && detections.length < limit && detections.length === 0) {
      const cleaned = liveParser.cleanSermonUtterance ? liveParser.cleanSermonUtterance(text) : text;
      const searchTarget = cleaned.length >= 8 ? cleaned : text;
      // Strip number words and citation markers from semantic tokens so citation fragments never trigger random OT verses
      const rawTokens = verseIndex.tokenize(searchTarget);
      const numberAndCitationWords = new Set([
        'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
        'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
        'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred',
        'chapter', 'chapters', 'verse', 'verses', 'book', 'read', 'open', 'turn', 'bible', 'scripture',
        'tight', 'tightest', 'title', 'leave', 'ronald'
      ]);
      const contentTokens = rawTokens.filter((t) => !numberAndCitationWords.has(t));

      // Require at least 3 distinct non-number content tokens for semantic search
      if (contentTokens.length >= 3) {
        let results = verseIndex.search(contentTokens.join(' '), { versionId, limit: Math.max(5, limit) });
        /* BM25 admitted these and its score still decides admission below; the
           embedding half only reorders them. See verse-hybrid-service.cjs. */
        if (options.rerank && options.queryVector) {
          try {
            results = options.rerank(results, options.queryVector);
          } catch (_) { /* no embeddings: the BM25 order stands */ }
        }
        const minSemanticScore = options.isFinal === false ? 0.55 : 0.48;
        results
          .filter((hit) => hit.score >= minSemanticScore)
          .slice(0, Math.min(4, limit - detections.length))
          .forEach((hit) => {
            const key = `sem|${hit.book}|${hit.chapter}|${hit.verse}`;
            if (seen.has(key)) return;
            seen.add(key);
            detections.push({
              mode: 'semantic',
              book: hit.book,
              chapter: hit.chapter,
              verseStart: hit.verse,
              verseEnd: hit.verse,
              displayRef: hit.reference,
              text: hit.text,
              verses: [{ verse: hit.verse, text: hit.text }],
              confidence: Math.min(0.80, 0.45 + hit.score * 0.35),
              semanticScore: hit.score,
            });
          });
      }
    }

    /* One utterance names one place. When the window named a book, a guess at
       a different book is not an alternative to that address, it is a
       competing one: the operator said where he is. */
    let admitted = detections;
    if (citedBooks.size) {
      admitted = detections.filter((detection) => {
        if (citationOrGuess(detection) !== 'guess') return true;
        if (citedBooks.has(detection.book)) return true;
        debugHold('a second book, after the book that was named',
          `${detection.displayRef} [${detection.mode} ${detection.confidence}] while "${[...citedBooks].join(', ')}" was named`);
        return false;
      });
    }

    /* A guessed verse must clear the guess floor; a citation keeps the caller's
       floor. This is where a weak quote on a lead-in stops. */
    admitted = admitted.filter((detection) => {
      if (citationOrGuess(detection) === 'citation') return true;
      if (detection.confidence >= GUESS_FLOOR) return true;
      debugHold('a guess below the floor',
        `${detection.displayRef} [${detection.mode} ${detection.confidence.toFixed(2)}] is under ${GUESS_FLOOR}`);
      return false;
    });

    // Sort by confidence descending, limit
    admitted.sort((a, b) => b.confidence - a.confidence);

    /* A guess must be seen twice in a row before it reaches the wall.
      
       "John 3:15" while the reader says John 3:16 is a quote match one verse
       off, and it scores 0.88, so no floor catches it. What separates it from
       the right answer is not its score, it is that it does not survive the
       next two seconds. So the first look only arms it; the second projection
       of the same verse lets it through. If the next look is a different
       verse, neither goes up and the log says so.

       A spoken citation is not a guess and never waits. */
    const top = admitted[0] || null;
    if (top && citationOrGuess(top) === 'guess') {
      const key = `${top.book}|${top.chapter}|${top.verseStart}`;
      if (confirmedGuess === key) {
        /* Still the same guess: it has already had its two looks. */
      } else if (pendingGuess && pendingGuess.key === key) {
        confirmedGuess = key;
        pendingGuess = null;
        debugHold('a guess confirmed by the second look', `${top.displayRef} [${top.mode} ${top.confidence.toFixed(2)}]`);
      } else {
        if (pendingGuess) {
          debugHold('a guess the next look did not repeat',
            `"${pendingGuess.displayRef}" ${pendingGuess.confidence.toFixed(2)} then "${top.displayRef}" ${top.confidence.toFixed(2)}`);
        } else {
          debugHold('a guess seen once, waiting for the second look',
            `${top.displayRef} [${top.mode} ${top.confidence.toFixed(2)}]`);
        }
        pendingGuess = { key, displayRef: top.displayRef, confidence: top.confidence };
        admitted = admitted.filter((detection) => citationOrGuess(detection) === 'citation');
      }
    } else if (top) {
      pendingGuess = null;
      confirmedGuess = null;
    }
    const uniqueDetections = [];
    const uniqueKeys = new Set();
    admitted.forEach((d) => {
      const key = `${d.book}|${d.chapter}|${d.verseStart}|${d.verseEnd || d.verseStart}`;
      if (uniqueKeys.has(key)) return;
      uniqueKeys.add(key);
      uniqueDetections.push(d);
    });
    const filtered = uniqueDetections
      .filter((d) => d.confidence >= minConfidence)
      .slice(0, limit)
      .map((detection) => {
        if (String(detection.text || '').trim()) return detection;
        const chapter = bibleData[detection.book]?.[String(detection.chapter)] || {};
        const end = detection.verseEnd || detection.verseStart;
        const verses = [];
        for (let verse = detection.verseStart; verse <= end; verse++) {
          const verseText = chapter[String(verse)];
          if (verseText) verses.push({ verse, text: verseText });
        }
        return {
          ...detection,
          text: verses.map((verse) => verse.text).join(' '),
          verses: verses.length ? verses : detection.verses,
        };
      });

    return {
      ok: true,
      text,
      detections: filtered,
      totalFound: detections.length,
      modes: modes,
    };
  }

  return {
    detect,
    warmIndex: (versionId) => verseIndex.warm(versionId),
    indexStatus: () => verseIndex.status(),
  };
}

module.exports = { createVerseDetectionService };
