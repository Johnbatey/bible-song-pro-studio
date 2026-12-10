/*
 * The verses that have been the best match, and then were not.
 *
 * A paraphrase holds the best slot for a few seconds and the next one takes
 * it. Without a memory the first verse is simply gone, with no way back to it.
 * So every time the best slot changes hands the outgoing verse moves into
 * Close Match, with the score it won on and the time it was there.
 *
 * This is panel history only. Nothing here touches the wall, the detection
 * rules or the projection: it is what the operator can still click.
 */

/** How many verses Close Match remembers. Old rows fall off the end. */
export const CLOSE_MATCH_CAP = 6;

/** A verse that held the best slot. What the panel knew when it did. */
export type BestSlot = {
  reference: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  version: string;
  score: number | null;
  mode: string | null;
  at: number;
};

/** A row in Close Match: the verse, how well it scored, and when it was seen. */
export type CloseMatch = {
  reference: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  version: string;
  score: number | null;
  mode: string | null;
  seenAt: number;
};

/**
 * The row to remember when a new best match replaces the old one.
 *
 * Nothing is remembered when the best slot did not change hands — the same
 * verse again is not a replacement, and a window with no detection at all
 * leaves the slot exactly as it was.
 */
export function handoffOnReplacement(previous: BestSlot | null, nextReference: string | null): CloseMatch | null {
  if (!previous || !nextReference || previous.reference === nextReference) return null;
  return {
    reference: previous.reference,
    book: previous.book,
    chapter: previous.chapter,
    verse: previous.verse,
    text: previous.text,
    version: previous.version,
    score: previous.score,
    mode: previous.mode,
    seenAt: previous.at,
  };
}

/**
 * Adds a row: newest first, one row per verse, never more than the cap.
 *
 * A verse seen before is bumped to the top with the new score and time rather
 * than appearing twice, so the list is six verses rather than six events.
 */
export function rememberCloseMatch(list: CloseMatch[], row: CloseMatch, cap: number = CLOSE_MATCH_CAP): CloseMatch[] {
  const kept = list.filter((entry) => entry.reference !== row.reference);
  const limit = Math.max(1, cap);
  return [row, ...kept].slice(0, limit);
}

/**
 * What the column's badge counts: every row it shows.
 *
 * The first suggestion is the best match, which has its own panel, so it is
 * not a row here. The history rows are rows here, so they are counted.
 */
export function closeMatchColumnCount(historyCount: number, suggestionCount: number): number {
  return Math.max(0, historyCount) + Math.max(0, suggestionCount - 1);
}

/** How long ago a row was seen, in the shortest form that is still clear. */
export function closeMatchAge(seenAt: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - seenAt) / 1000));
  if (seconds < 2) return 'just now';
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} min ago`;
}
