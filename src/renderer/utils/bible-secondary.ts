import type { SecondaryVerse } from '../types';

const SUPERSCRIPT_DIGITS: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
};

/** Verse numbers sit in superscript before the text (John 3:¹⁶). */
export function toSuperscript(num: number): string {
  return String(num)
    .split('')
    .map((d) => SUPERSCRIPT_DIGITS[d] || d)
    .join('');
}

const COMPARISON_CACHE_LIMIT = 64;
const comparisonCache = new Map<string, SecondaryVerse>();
const inFlight = new Map<string, Promise<SecondaryVerse | undefined>>();

const comparisonKey = (versionId: string, reference: string) => `${versionId}|${reference}`;

function rememberComparison(key: string, verse: SecondaryVerse) {
  if (comparisonCache.size >= COMPARISON_CACHE_LIMIT) {
    const oldest = comparisonCache.keys().next().value;
    if (oldest) comparisonCache.delete(oldest);
  }
  comparisonCache.set(key, verse);
}

/**
 * A comparison already looked up this session.
 *
 * Live prefetches the candidates it is showing, so a verse the operator takes
 * can be built complete in one pass instead of arriving single and gaining its
 * second column afterwards.
 */
export function cachedSecondaryVerse(versionId: string, reference: string): SecondaryVerse | undefined {
  return comparisonCache.get(comparisonKey(versionId, reference));
}

/**
 * The same reference in the comparison translation, as fetched from the Bible
 * service. Results are cached and concurrent requests for one reference share
 * a single lookup.
 *
 * Dual is a mode of the output, not of the panel that started the verse, so the
 * Bible panel, Live detection and the queue all use this helper. Without it a
 * verse projected from anywhere but the panel would arrive single-versioned.
 */
export async function fetchSecondaryVerse(versionId: string, reference: string): Promise<SecondaryVerse | undefined> {
  if (!versionId || !reference) return undefined;
  const key = comparisonKey(versionId, reference);
  const cached = comparisonCache.get(key);
  if (cached) return cached;
  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = (async () => {
    const found = await window.BSP?.bible?.search({ versionId, query: reference, limit: 1 }).catch(() => []);
    const secondary = found?.[0];
    if (!secondary) return undefined;
    const verse: SecondaryVerse = {
      text: secondary.text,
      reference: secondary.reference || reference,
      version: versionId,
    };
    rememberComparison(key, verse);
    return verse;
  })();

  inFlight.set(key, request);
  void request.then(
    () => inFlight.delete(key),
    () => inFlight.delete(key),
  );
  return request;
}

/**
 * Shapes a comparison verse for the side-by-side display: optional verse number
 * in superscript before the text, and the translation in the reference.
 *
 * Every scene that carries a second translation is built here, so the panel,
 * Live detection and queued items all render the pairing the same way.
 */
export function toSecondaryVerse(
  verse: SecondaryVerse,
  options: { reference?: string; verseNumber?: number } = {},
): SecondaryVerse {
  const reference = verse.reference || options.reference;
  return {
    text: options.verseNumber != null ? `${toSuperscript(options.verseNumber)}\u00A0${verse.text}` : verse.text,
    reference: reference ? `${reference} (${verse.version})` : '',
    version: verse.version,
  };
}
