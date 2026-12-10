/* =========================================================================
   fxDefaults — the shipped look, in one place
   -------------------------------------------------------------------------
   A take arrives at once: a verse and a slide advance both ship as cuts, and a
   fade is a look the operator asks for. That decision used to be written out as
   literals in the store defaults, in the fallback each surface uses when a
   setting is missing, in the persist migration's old-default thresholds, and in
   the Animation FX panel's reset — eight copies of one decision, four of which
   had already drifted back to a fade before anyone noticed.

   So it lives here once. The store, the fallbacks, the migration, the panel and
   the fallback guard all read these, which makes changing the shipped look a
   one-line change and leaves no copy to go stale.
   ========================================================================= */

import type { FxAnimationSettings } from '../types';

/** What a transition does when nothing is chosen: no wait at all. */
export const SHIPPED_FX_TYPE = 'cut' as const;

/* The time a fade takes, kept per surface for when one is chosen. These are also
   the old shipped defaults, so the persist migration compares saved profiles
   against them to tell "never chose" from "chose something". */
export const SHIPPED_FADE_DURATIONS = {
  verse: 0.8,
  slide: 0.5,
} as const;

export const SHIPPED_VERSE_FX: FxAnimationSettings = {
  transitionType: SHIPPED_FX_TYPE,
  duration: SHIPPED_FADE_DURATIONS.verse,
  animateBackground: false,
  stageDisplayFxEnabled: true,
};

export const SHIPPED_SLIDE_FX: FxAnimationSettings = {
  transitionType: SHIPPED_FX_TYPE,
  duration: SHIPPED_FADE_DURATIONS.slide,
  animateBackground: false,
  stageDisplayFxEnabled: true,
};

/** Fresh copies, for a store default or a fallback object that may be spread. */
export const shippedVerseFx = (): FxAnimationSettings => ({ ...SHIPPED_VERSE_FX });
export const shippedSlideFx = (): FxAnimationSettings => ({ ...SHIPPED_SLIDE_FX });
