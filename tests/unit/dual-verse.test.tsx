import { describe, it, expect } from 'vitest';
/* Read off the default export, exactly as the renderer does. */
import dualVerse from '../../src/shared/dual-verse.cjs';
const {
  secondaryVerseNumber,
  secondaryMissing,
  secondaryForProjection,
  secondaryDrift,
  secondaryDriftNotice,
  SECONDARY_MISSING_NOTICE,
} = dualVerse;

/*
 * Real data, so the checks stay true: KJV Psalm 3 has 8 verses and the French
 * Louis Segond has 9, because LSG numbers the psalm's title as verse 1. KJV
 * Psalm 3:1 ("LORD, how are they increased that trouble me!") is LSG Psalm 3:2,
 * so the two translations really do carry different numbers for that passage.
 */
const KJV_PSALM_3_1 = {
  book: 'Psalms',
  chapter: 3,
  verse: 1,
  reference: 'Psalms 3:1',
  text: 'LORD, how are they increased that trouble me! many are they that rise up against me.',
};
const LSG_PSALM_3_2 = {
  verse: 2,
  reference: 'Psalms 3:2',
  version: 'LSG',
  text: "Combien ils sont nombreux, ceux qui me persécutent! Combien il en est qui se lèvent contre moi!",
};

describe('the second column reads the number the fetched row carries', () => {
  it('returns the secondary row own number, not the primary verse number', () => {
    expect(secondaryVerseNumber(LSG_PSALM_3_2)).toBe(2);
    expect(secondaryVerseNumber(LSG_PSALM_3_2)).not.toBe(KJV_PSALM_3_1.verse);
  });

  it('reads a number sent as a string, because a projection can carry one', () => {
    expect(secondaryVerseNumber({ verse: '2' })).toBe(2);
  });

  it('says the row is missing when there is none, rather than borrowing a number', () => {
    expect(secondaryVerseNumber(undefined)).toBeNull();
    expect(secondaryMissing(undefined)).toBe(true);
    expect(secondaryMissing(LSG_PSALM_3_2)).toBe(false);
  });

  it('carries the row own number in the projection payload the display reads', () => {
    const payload = secondaryForProjection(LSG_PSALM_3_2, KJV_PSALM_3_1.reference, 'LSG');
    expect(payload).toMatchObject({ verse: 2, reference: 'Psalms 3:2', version: 'LSG' });
    expect(payload?.text).toBe(LSG_PSALM_3_2.text);
  });

  it('gives no secondary payload when the other translation has no such verse', () => {
    expect(secondaryForProjection(undefined, 'Psalms 3:1', 'LSG')).toBeNull();
  });

  it('names the quiet line the panel shows instead of a silent gap', () => {
    expect(SECONDARY_MISSING_NOTICE).toBe('This translation has no verse here.');
  });
});

describe('a second column that is not the same passage says so', () => {
  /* The real drift: KJV Psalm 3:1 is the prayer, LSG Psalm 3:1 is the title of
     the psalm because the French numbers it, and LSG 3:2 is the KJV verse. */
  it('reports the verse as renumbered when the row carries another number', () => {
    const drift = secondaryDrift(KJV_PSALM_3_1.verse, LSG_PSALM_3_2);
    expect(drift).toEqual({ kind: 'renumbered', primary: 1, secondary: 2 });
    expect(secondaryDriftNotice(drift)).toBe('This translation numbers this verse 2.');
  });

  it('says nothing when both columns are the same verse number', () => {
    expect(secondaryDrift(2, LSG_PSALM_3_2)).toBeNull();
    expect(secondaryDriftNotice(null)).toBe('');
  });

  it('reports a missing verse as missing, and still says so', () => {
    const drift = secondaryDrift(KJV_PSALM_3_1.verse, undefined);
    expect(drift).toEqual({ kind: 'missing', primary: 1, secondary: null });
    expect(secondaryDriftNotice(drift)).toBe(SECONDARY_MISSING_NOTICE);
  });

  it('reads a number the row sends as a string, so the comparison is not skipped', () => {
    expect(secondaryDrift(1, { verse: '2' })).toEqual({ kind: 'renumbered', primary: 1, secondary: 2 });
  });
});
