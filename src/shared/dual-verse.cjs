/* =========================================================================
   The second column's verse number
   -------------------------------------------------------------------------
   In dual mode the comparison column is a verse of the *other* translation.
   That verse carries its own number, and that is the number the column must
   print. The panel used to print the primary verse's number over the second
   column's text, and the remote projection dropped the row's number entirely,
   so a passage the two translations number differently showed one translation's
   number over the other translation's words.

   One rule, both callers: the number comes from the row that was fetched, and a
   row that is not there is said so rather than left as a silent gap.
   ========================================================================= */
'use strict';

/** The number the fetched secondary row carries, or null when there is no row. */
function secondaryVerseNumber(row) {
  if (!row) return null;
  const own = Number(row.verse);
  return Number.isFinite(own) ? own : null;
}

/** True when the second translation has no verse for this reference. */
function secondaryMissing(row) {
  return secondaryVerseNumber(row) === null;
}

/**
 * The secondary half of a projection, built from the row that was fetched.
 *
 * `secondaryVerse` is what the display reads, so its number travels with it:
 * the number is the row's, not the primary's, and it is present even when the
 * caller did not ask for one.
 */
function secondaryForProjection(row, fallbackReference, version) {
  const number = secondaryVerseNumber(row);
  if (number === null) return null;
  return {
    text: row.text,
    reference: row.reference || fallbackReference,
    version: row.version || version,
    verse: number,
  };
}

/** What the panel says when the other translation has no such verse. */
const SECONDARY_MISSING_NOTICE = 'This translation has no verse here.';

/**
 * What is wrong with the row that came back, if anything.
 *
 * `renumbered` is the quiet one: the row exists and it carries a different
 * number than the primary verse, which means the two columns are two different
 * passages rather than one passage in two languages. KJV Psalm 3:1 is the
 * prayer; the French Louis Segond has nine verses in that psalm because it
 * numbers the title, so LSG 3:1 is the superscription and LSG 3:2 is the KJV
 * verse. Printing those side by side under one number is the drift this names.
 */
function secondaryDrift(primaryNumber, row) {
  const own = secondaryVerseNumber(row);
  const primary = Number(primaryNumber);
  const primaryIsNumber = Number.isFinite(primary);
  if (own === null) {
    return { kind: 'missing', primary: primaryIsNumber ? primary : null, secondary: null };
  }
  if (primaryIsNumber && primary !== own) {
    return { kind: 'renumbered', primary, secondary: own };
  }
  return null;
}

/** The line the operator reads for a drift, or '' when there is none. */
function secondaryDriftNotice(drift) {
  if (!drift) return '';
  if (drift.kind === 'missing') return SECONDARY_MISSING_NOTICE;
  return `This translation numbers this verse ${drift.secondary}.`;
}

module.exports = {
  secondaryVerseNumber,
  secondaryMissing,
  secondaryForProjection,
  secondaryDrift,
  secondaryDriftNotice,
  SECONDARY_MISSING_NOTICE,
};
