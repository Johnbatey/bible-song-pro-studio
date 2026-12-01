/* =========================================================================
   alert-ticker — how long one ticker pass takes, in one place
   -------------------------------------------------------------------------
   The crawl's cycle length was written twice and disagreed: the keyframes run
   18s a pass, while the alert's expiry timer assumed 16s. "1 loop" therefore
   took the message down before its pass had finished. Both now read this.
   ========================================================================= */
import type { Alert } from '../types';

/** One full pass at 1x. Must match the keyframes in ProgramSurface.css. */
const LOOP_SECONDS = { horizontal: 18, vertical: 10 } as const;

/** Seconds for one pass of the crawl at the alert's speed. */
export function tickerLoopSeconds(alert: Pick<Alert, 'direction' | 'speed'>): number {
  const base = alert.direction === 'vertical' ? LOOP_SECONDS.vertical : LOOP_SECONDS.horizontal;
  const speed = alert.speed && alert.speed > 0 ? alert.speed : 1;
  return base / speed;
}
