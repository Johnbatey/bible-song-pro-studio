import { describe, it, expect, vi } from 'vitest';
import {
  cachedSecondaryVerse,
  fetchSecondaryVerse,
  toSecondaryVerse,
  toSuperscript,
} from '../../src/renderer/utils/bible-secondary';

function stubBibleSearch(rows: Array<{ text: string; reference: string }>) {
  const search = vi.fn(async () => rows);
  (window as unknown as { BSP: unknown }).BSP = { bible: { search } };
  return search;
}

/* Live prefetches the candidates it shows, then builds a taken verse from the
   cache so it arrives with both columns. These pin the cache contract: one
   lookup per reference, and a synchronous read once it has resolved. */
describe('comparison lookup cache', () => {
  it('serves a prefetched comparison synchronously and does not look it up again', async () => {
    const search = stubBibleSearch([{ text: 'Cached text', reference: 'Cache 1:1' }]);

    expect(await fetchSecondaryVerse('ASV', 'Cache 1:1')).toEqual({
      text: 'Cached text',
      reference: 'Cache 1:1',
      version: 'ASV',
    });

    expect(cachedSecondaryVerse('ASV', 'Cache 1:1')).toEqual({
      text: 'Cached text',
      reference: 'Cache 1:1',
      version: 'ASV',
    });

    await fetchSecondaryVerse('ASV', 'Cache 1:1');
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('shares one lookup between concurrent requests', async () => {
    const search = stubBibleSearch([{ text: 'Shared', reference: 'Cache 2:1' }]);

    await Promise.all([
      fetchSecondaryVerse('ASV', 'Cache 2:1'),
      fetchSecondaryVerse('ASV', 'Cache 2:1'),
    ]);

    expect(search).toHaveBeenCalledTimes(1);
  });

  it('keeps a miss out of the cache', async () => {
    stubBibleSearch([]);

    expect(await fetchSecondaryVerse('ASV', 'Cache 3:1')).toBeUndefined();
    expect(cachedSecondaryVerse('ASV', 'Cache 3:1')).toBeUndefined();
  });

  it('keys the cache by translation as well as reference', async () => {
    stubBibleSearch([{ text: 'Darby text', reference: 'Cache 4:1' }]);

    await fetchSecondaryVerse('Darby', 'Cache 4:1');

    expect(cachedSecondaryVerse('Darby', 'Cache 4:1')?.text).toBe('Darby text');
    expect(cachedSecondaryVerse('ASV', 'Cache 4:1')).toBeUndefined();
  });
});

describe('toSecondaryVerse', () => {
  it('puts the verse number in superscript and tags the reference', () => {
    expect(toSecondaryVerse({ text: 'In the beginning', reference: 'Genesis 1:1', version: 'ASV' }, { verseNumber: 1 }))
      .toEqual({ text: `${toSuperscript(1)}\u00A0In the beginning`, reference: 'Genesis 1:1 (ASV)', version: 'ASV' });
  });

  it('leaves plain text alone for scenes that carry no verse numbers', () => {
    expect(toSecondaryVerse({ text: 'In the beginning', reference: 'Genesis 1:1', version: 'ASV' }))
      .toEqual({ text: 'In the beginning', reference: 'Genesis 1:1 (ASV)', version: 'ASV' });
  });
});
