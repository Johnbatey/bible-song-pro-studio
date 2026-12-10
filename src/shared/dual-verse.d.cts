/* Types for shared/dual-verse.cjs, which the renderer imports. */
export interface SecondaryRow {
  text?: string;
  reference?: string;
  version?: string;
  verse?: number | string | null;
}

export function secondaryVerseNumber(row: SecondaryRow | null | undefined): number | null;
export function secondaryMissing(row: SecondaryRow | null | undefined): boolean;
export function secondaryForProjection(
  row: SecondaryRow | null | undefined,
  fallbackReference: string,
  version: string,
): { text: string; reference: string; version: string; verse: number } | null;
export const SECONDARY_MISSING_NOTICE: string;
