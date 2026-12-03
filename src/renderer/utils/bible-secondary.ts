import type { SecondaryVerse } from '../types';

/**
 * The same reference in the comparison translation, shaped for the side-by-side
 * Bible display.
 *
 * Dual is a mode of the output, not of the panel that started the verse, so the
 * Bible panel, Live detection and the queue all use this helper. Without it a
 * verse projected from anywhere but the panel would arrive single-versioned.
 */
export async function fetchSecondaryVerse(versionId: string, reference: string): Promise<SecondaryVerse | undefined> {
  if (!versionId || !reference) return undefined;
  const found = await window.BSP?.bible?.search({ versionId, query: reference, limit: 1 }).catch(() => []);
  const secondary = found?.[0];
  if (!secondary) return undefined;
  return {
    text: secondary.text,
    reference: secondary.reference || reference,
    version: versionId,
  };
}
