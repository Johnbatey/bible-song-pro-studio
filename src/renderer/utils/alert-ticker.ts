/* =========================================================================
   alert-ticker — how fast a ticker crawls, in one place
   -------------------------------------------------------------------------
   A pass used to be a fixed duration, so a long announcement crossed the frame
   in the same time as a short one and raced by. Speed is now a rate in stage
   pixels per second and a pass is the distance over it; the surface that draws
   the text measures that distance, because only it knows how wide the bar and
   the message are.
   ========================================================================= */
import type { Alert } from '../types';

/** A comfortable pass at 1x, in stage pixels per second. A crawl reads at
    roughly five characters a second; a roll dwells longer, because the whole
    message is on screen and the eye needs to finish it. */
const TICKER_PX_PER_SECOND = { horizontal: 130, vertical: 40 } as const;

/** Until a surface measures the text, a pass is assumed to be this long. The
    measurement replaces it before the message is painted, so this only paces
    an alert that no output is currently drawing. */
export const UNMEASURED_PASS_SECONDS = 8;

/** Stage pixels the ticker covers each second at the alert's speed. */
export function tickerPxPerSecond(alert: Pick<Alert, 'direction' | 'speed'>): number {
  const base = alert.direction === 'vertical'
    ? TICKER_PX_PER_SECOND.vertical
    : TICKER_PX_PER_SECOND.horizontal;
  const speed = alert.speed && alert.speed > 0 ? alert.speed : 1;
  return base * speed;
}

/** Seconds one pass takes to cover `distance` stage pixels. */
export function passSeconds(distance: number, alert: Pick<Alert, 'direction' | 'speed'>): number {
  return Math.max(distance, 1) / tickerPxPerSecond(alert);
}
