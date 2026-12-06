/* =========================================================================
   fxTransition — one reading of "which transition, and for how long"
   -------------------------------------------------------------------------
   The same choice is stored two ways: the operator's settings keep it in
   `transitionType`, a scene keeps it in `type`. Every surface read only `type`,
   so the settings object always looked like "no type given" and fell back to a
   fade of whatever the duration slider happened to say. Choosing Cut therefore
   still faded — and, longer than a blink, the content it was supposed to put up
   at once looked late rather than animated.

   So the reading happens here, once: either spelling, and a cut that carries no
   duration at all. A cut with a time on it is the one thing an operator choosing
   Cut means the opposite of.
   ========================================================================= */

import { SHIPPED_FX_TYPE } from './fxDefaults';

export interface FxTransitionLike {
  type?: string;
  transitionType?: string;
  duration?: number;
  animateBackground?: boolean;
}

export interface ResolvedFxTransition {
  type: string;
  duration: number;
  animateBackground: boolean;
}

export const DEFAULT_FX_DURATION = 0.4;

export function resolveFxTransition(
  input?: FxTransitionLike | null,
  fallbackDuration = DEFAULT_FX_DURATION,
): ResolvedFxTransition {
  /* Nothing stated at all reads as the shipped look, so a scene with no
     transition of its own cannot reintroduce the fade the defaults were moved
     off. */
  const type = input?.type || input?.transitionType || SHIPPED_FX_TYPE;
  const animateBackground = Boolean(input?.animateBackground);
  if (type === 'cut') return { type, duration: 0, animateBackground };
  /* A stated time is honoured, zero included: a duration slider taken to zero
     is the operator asking for the same thing Cut asks for, and "nothing
     arriving later than asked" is the whole point of this reading. */
  const duration = typeof input?.duration === 'number' && Number.isFinite(input.duration) && input.duration >= 0
    ? input.duration
    : fallbackDuration;
  return { type, duration, animateBackground };
}
