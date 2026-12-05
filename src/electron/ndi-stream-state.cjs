/**
 * Keeping the room's own furniture off the NDI wire.
 *
 * The standby card, the logo on it and blackout exist to fill the congregation's
 * screens between items. An NDI feed is usually not the congregation's screen:
 * a church keys it over a camera in OBS as a lower third, and a waiting card or
 * a black fill on that feed covers the production — the one thing an overlay
 * must never do.
 *
 * So with `ndiSuppressBranding` on, those three clear the feed instead of
 * painting it: no scene, no card, no ground. The feed window is created
 * transparent, so an empty state sends alpha and the overlay simply disappears,
 * as though nothing had been cued.
 *
 * Live verses, songs, slides and alerts are never stripped just for being
 * live: only the states that exist to fill a room go empty. Blackout is
 * stripped along with the scene it was hiding — a feed that still carried the
 * verse while the room was blacked out would put on air exactly what the
 * operator just took down — and an alert raised under the blackout goes with
 * it, because the room is showing black and that alert is not on air there.
 *
 * Pure and dependency-free on purpose: `scripts/verify-ndi-feed-clean.cjs`
 * pins these branches without booting Electron.
 */

/** The settings key main reads from settings-service. */
const SUPPRESS_SETTING = 'ndiSuppressBranding';

/**
 * Nothing on the frame: no scene, no verse of any of the flat shapes the display
 * page accepts, and no ground for `backgroundStyle()` to paint. Left as fields
 * rather than deleted so a feed's next live state overwrites cleanly.
 */
const NOTHING_ON_FRAME = {
  scene: null,
  verse: null,
  displayVerse: null,
  lyrics: null,
  lowerThirdText: null,
  lowerThirdSub: null,
  bgFill: 'transparent',
  bgCustomImage: null,
  bgVideo: null,
  bgMotion: null,
};

/**
 * The logo screen is a hold: the congregation's screens show the logo, and
 * whatever was sent while it is up is waiting behind it. A feed must not carry
 * that content either, or the hidden verse is on the wire before the logo comes
 * down — the same claim blackout makes. The standby fields and the theme are
 * kept, so an install that lets the logo on the feed gets the same screen the
 * room does minus the hidden content; the branding switch below still empties
 * both when it is on.
 */
function holdLogoFeedState(state) {
  /* The alert is part of what the logo is covering: an announcement raised
     behind the logo must not be the one thing that reaches the feed. */
  return { ...state, ...NOTHING_ON_FRAME, activeAlert: null };
}

/**
 * Branding off, everything else as it was. Blackout and standby go regardless;
 * the scene only goes when there is nothing live for this feed to carry (idle)
 * or when blackout is up, in which case the scene is what blackout is hiding.
 * The alert follows the scene: an idle alert is the only thing on air and stays,
 * but one under a blackout is covered in the room and must stay covered here.
 */
function cleanFeedState(state, wasBlackedOut) {
  const stripped = {
    ...state,
    showStandbyBrand: false,
    standbyMedia: null,
    logoActive: false,
    blackout: false,
  };
  if (stripped.scene && !wasBlackedOut) return stripped;
  /* The theme is the ground, and an empty frame has none: without dropping it
     the theme's own motion clip keeps playing under a feed that is supposed to
     be alpha, which OBS composites as a filled frame. */
  return {
    ...stripped,
    ...NOTHING_ON_FRAME,
    theme: null,
    /* The alert is part of what blackout covered. Leaving it here put the
       nursery call on air over a frame the room was showing as black. */
    activeAlert: wasBlackedOut ? null : stripped.activeAlert,
  };
}

/**
 * The switch, applied to whatever `transformDisplayStateForFeed` built. `off`
 * must be indistinguishable from having no switch at all, so it returns the
 * state untouched rather than a copy.
 */
function applyStreamCleanliness(state, { suppressBranding, wasBlackedOut, logoActive } = {}) {
  if (!suppressBranding && !logoActive) return state;
  const held = logoActive ? holdLogoFeedState(state) : state;
  return suppressBranding ? cleanFeedState(held, wasBlackedOut) : held;
}

module.exports = {
  SUPPRESS_SETTING,
  cleanFeedState,
  applyStreamCleanliness,
  NOTHING_ON_FRAME,
};
