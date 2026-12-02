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
 * Live verses, songs, slides and alerts never travel through this: only the
 * states that exist to fill a room go empty. Blackout is stripped along with the
 * scene it was hiding — a feed that still carried the verse while the room was
 * blacked out would put on air exactly what the operator just took down.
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
 * Branding off, everything else as it was. Blackout and standby go regardless;
 * the scene only goes when there is nothing live for this feed to carry (idle)
 * or when blackout is up, in which case the scene is what blackout is hiding.
 */
function cleanFeedState(state, wasBlackedOut) {
  const stripped = {
    ...state,
    showStandbyBrand: false,
    standbyMedia: null,
    blackout: false,
  };
  if (stripped.scene && !wasBlackedOut) return stripped;
  return { ...stripped, ...NOTHING_ON_FRAME };
}

/**
 * The switch, applied to whatever `transformDisplayStateForFeed` built. `off`
 * must be indistinguishable from having no switch at all, so it returns the
 * state untouched rather than a copy.
 */
function applyStreamCleanliness(state, { suppressBranding, wasBlackedOut } = {}) {
  return suppressBranding ? cleanFeedState(state, wasBlackedOut) : state;
}

module.exports = { SUPPRESS_SETTING, cleanFeedState, applyStreamCleanliness, NOTHING_ON_FRAME };
