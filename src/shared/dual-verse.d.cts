/* Types for shared/dual-verse.cjs, which the renderer imports. */
export interface SecondaryRow {
  text?: string;
  reference?: string;
  version?: string;
  verse?: number | string | null;
}

/* The renderer imports the module object itself: Vite's dev server serves a
   CommonJS file with a default export only, so named imports type-check and
   then fail in the browser. */
declare const dualVerse: {
  secondaryVerseNumber: typeof secondaryVerseNumber;
  secondaryMissing: typeof secondaryMissing;
  secondaryForProjection: typeof secondaryForProjection;
  secondaryDrift: typeof secondaryDrift;
  secondaryDriftNotice: typeof secondaryDriftNotice;
  SECONDARY_MISSING_NOTICE: typeof SECONDARY_MISSING_NOTICE;
};
export default dualVerse;

export function secondaryVerseNumber(row: SecondaryRow | null | undefined): number | null;
export function secondaryMissing(row: SecondaryRow | null | undefined): boolean;
export function secondaryForProjection(
  row: SecondaryRow | null | undefined,
  fallbackReference: string,
  version: string,
): { text: string; reference: string; version: string; verse: number } | null;
export interface SecondaryDrift {
  kind: 'missing' | 'renumbered';
  primary: number | null;
  secondary: number | null;
}
export function secondaryDrift(
  primaryNumber: number | string | null | undefined,
  row: SecondaryRow | null | undefined,
): SecondaryDrift | null;
export function secondaryDriftNotice(drift: SecondaryDrift | null | undefined): string;
export const SECONDARY_MISSING_NOTICE: string;
