#!/usr/bin/env node
/**
 * The clean-NDI switch, pinned.
 *
 * `ndiSuppressBranding` keeps the room's own furniture — the standby card, the
 * logo on it and blackout — off the NDI feed, so a church keying that feed over
 * a camera in OBS never gets a waiting card or a black fill laid over its
 * production. With it on, those states clear the feed (the window is
 * transparent, so it sends alpha) while live verses and songs still go out.
 *
 * The rule is pure (`src/electron/ndi-stream-state.cjs`), so this runs in plain
 * Node: no Electron, no display window, no NDI runtime. It also reads the
 * wiring around that module, because a branch that is right but no longer
 * called would pass a behavioural test and still regress.
 *
 *   npm run verify:ndi-feed-clean
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const {
  applyStreamCleanliness,
  cleanFeedState,
  SUPPRESS_SETTING,
  NOTHING_ON_FRAME,
} = require(path.join(ROOT, 'src/electron/ndi-stream-state.cjs'));

function fail(message) {
  throw new Error(message);
}

function check(condition, message) {
  if (!condition) fail(message);
}

function equals(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) fail(`${label}: expected ${e}, got ${a}`);
}

const LOGO = { url: 'file:///branding/standby-logo.png', type: 'image', name: 'Logo.png' };
const VERSE = {
  id: 'bible-psalm-23-1',
  type: 'bible',
  content: { text: 'The LORD is my shepherd; I shall not want.', reference: 'Psalm 23:1', version: 'KJV' },
};
const SONG = { id: 'song-10k-reasons', type: 'song', content: { text: 'Bless the Lord, O my soul', reference: '10,000 Reasons' } };
const ALERT = { id: 'alert-1', text: 'Nursery Call #402' };

/** A display payload as `transformDisplayStateForFeed` hands it over. */
function payload(overrides = {}) {
  return {
    scene: null,
    verse: null,
    displayVerse: null,
    lyrics: null,
    lowerThirdText: null,
    lowerThirdSub: null,
    bgFill: '#101820',
    bgCustomImage: 'file:///media/background.jpg',
    bgVideo: null,
    bgMotion: null,
    blackout: false,
    showStandbyBrand: true,
    standbyMedia: LOGO,
    outputMode: 'fullscreen',
    mode: 'fullscreen',
    theme: { fullScreen: { backgroundColor: '#101820' } },
    activeAlert: null,
    ...overrides,
  };
}

function snapshot(state) {
  return JSON.parse(JSON.stringify(state));
}

/** Every field of the empty frame, so a new one cannot be half-cleared. */
function assertEmpty(state, label) {
  Object.keys(NOTHING_ON_FRAME).forEach((key) => {
    equals(state[key], NOTHING_ON_FRAME[key], `${label}: ${key}`);
  });
  check(state.showStandbyBrand === false, `${label}: showStandbyBrand should be false`);
  check(state.blackout === false, `${label}: blackout should be false`);
  check(!state.standbyMedia, `${label}: standbyMedia should be null`);
  check(state.theme === null, `${label}: theme ground should be null`);
}

const results = [];

/* 1. Switch off is indistinguishable from having no switch: same object, so no
   feed state is rewritten behind the operator's back. */
{
  const state = payload();
  const before = snapshot(state);
  const out = applyStreamCleanliness(state, { suppressBranding: false, wasBlackedOut: false });
  check(out === state, 'switch off must return the state itself, not a copy');
  equals(snapshot(state), before, 'switch off must not mutate the state');
  check(out.standbyMedia?.url === LOGO.url, 'switch off must keep the standby logo');
  check(out.showStandbyBrand === true, 'switch off must keep standby branding');
  results.push('switch off: standby card and logo still reach the feed');
}

/* 2. Switch off, blackout with a verse: untouched, black fill and all. */
{
  const state = payload({ scene: VERSE, blackout: true });
  const out = applyStreamCleanliness(state, { suppressBranding: false, wasBlackedOut: true });
  check(out === state, 'switch off with blackout must return the state itself');
  check(out.blackout === true, 'switch off must not clear blackout');
  check(out.scene === VERSE, 'switch off must not clear the scene');
  results.push('switch off: blackout still paints the feed');
}

/* 3. Switch on, standby with the logo: the feed empties. */
{
  const state = payload();
  const before = snapshot(state);
  const out = applyStreamCleanliness(state, { suppressBranding: true, wasBlackedOut: false });
  assertEmpty(out, 'standby with switch on');
  equals(snapshot(state), before, 'standby with switch on must not mutate the input');
  results.push('switch on: standby card and logo clear the feed');
}

/* 4. Switch on, blackout over a live verse and an alert: the feed empties,
   verse and alert included — a stream that carried either while the room was
   blacked out would put on air what the operator took down. */
{
  const state = payload({
    scene: VERSE,
    verse: VERSE.content.text,
    blackout: true,
    activeAlert: ALERT,
  });
  const out = applyStreamCleanliness(state, { suppressBranding: true, wasBlackedOut: true });
  assertEmpty(out, 'blackout with switch on');
  equals(out.activeAlert, null, 'blackout with switch on: the covered alert must not reach the feed');
  results.push('switch on: blackout empties the feed, alert included');
}

/* 5. Switch on, live verse and no blackout: the feed still carries it, untouched
   apart from the branding fields it never legitimately needed. */
{
  const state = payload({ scene: VERSE, verse: VERSE.content.text });
  const out = applyStreamCleanliness(state, { suppressBranding: true, wasBlackedOut: false });
  check(out.scene === VERSE, 'live verse: the scene must survive with the switch on');
  equals(out.scene.content.text, VERSE.content.text, 'live verse: text');
  equals(out.verse, VERSE.content.text, 'live verse: flat verse field');
  equals(out.bgFill, '#101820', 'live verse: the background must be left alone');
  equals(out.bgCustomImage, 'file:///media/background.jpg', 'live verse: background image');
  check(out.standbyMedia === null, 'live verse: standby logo must still be stripped');
  check(out.showStandbyBrand === false, 'live verse: standby branding must still be stripped');
  check(out.blackout === false, 'live verse: blackout must read as false on the feed');
  results.push('switch on: a live verse still goes out, backgrounds intact');
}

/* 6. Switch on, a song: content filtering is a different switch and stays out of
   this one. */
{
  const state = payload({ scene: SONG, lyrics: SONG.content.text });
  const out = applyStreamCleanliness(state, { suppressBranding: true, wasBlackedOut: false });
  check(out.scene === SONG, 'live song: the scene must survive');
  equals(out.lyrics, SONG.content.text, 'live song: lyrics');
  results.push('switch on: a live song still goes out');
}

/* 7. Switch on, nothing live and nothing to brand: still empty, still transparent. */
{
  const out = applyStreamCleanliness(payload({ showStandbyBrand: false, standbyMedia: null }), {
    suppressBranding: true,
    wasBlackedOut: false,
  });
  assertEmpty(out, 'idle without branding, switch on');
  results.push('switch on: an idle feed with no logo is still empty');
}

/* 8. Blackout without a scene: no scene to hide, still nothing on the frame. */
{
  const out = applyStreamCleanliness(payload({ blackout: true }), { suppressBranding: true, wasBlackedOut: true });
  assertEmpty(out, 'blackout with no scene, switch on');
  results.push('switch on: blackout with no scene is empty too');
}

/* 9. Logo hold with the branding switch off: the logo may reach the feed, but
   none of the scene waiting behind it. */
{
  const state = payload({
    scene: VERSE,
    verse: VERSE.content.text,
    logoActive: true,
    activeAlert: { id: 'alert-1', text: 'Nursery Call #402' },
  });
  const before = snapshot(state);
  const out = applyStreamCleanliness(state, {
    suppressBranding: false,
    wasBlackedOut: false,
    logoActive: true,
  });
  equals(out.scene, null, 'logo hold: the hidden scene must not reach the feed');
  equals(out.verse, null, 'logo hold: hidden text must not reach the feed');
  equals(out.bgFill, 'transparent', 'logo hold: hidden background must not reach the feed');
  equals(out.activeAlert, null, 'logo hold: hidden alert must not reach the feed');
  check(out.standbyMedia?.url === LOGO.url, 'logo hold: the logo itself may still go out with branding allowed');
  equals(snapshot(state), before, 'logo hold must not mutate the input');
  results.push('logo hold: content behind the logo stays off the feed');
}

/* 10. Logo hold with the branding switch on: the feed is empty, like standby. */
{
  const out = applyStreamCleanliness(payload({ scene: VERSE, logoActive: true }), {
    suppressBranding: true,
    wasBlackedOut: false,
    logoActive: true,
  });
  assertEmpty(out, 'logo hold with switch on');
  results.push('logo hold: the clean-feed switch empties it entirely');
}

/* 11. The switch itself: on by default, one key, read where the transform runs. */
{
  check(SUPPRESS_SETTING === 'ndiSuppressBranding', `unexpected settings key: ${SUPPRESS_SETTING}`);

  const settingsSource = fs.readFileSync(path.join(ROOT, 'src/electron/settings-service.cjs'), 'utf8');
  check(
    /ndiSuppressBranding:\s*true/.test(settingsSource),
    'settings-service defaults must leave the clean feed ON — an NDI feed keyed in OBS must not start covered by a standby card',
  );

  const mainSource = fs.readFileSync(path.join(ROOT, 'src/electron/main.cjs'), 'utf8');
  check(
    mainSource.includes("require('./ndi-stream-state.cjs')"),
    'main.cjs must require the clean-feed module',
  );
  check(
    mainSource.includes('applyStreamCleanliness('),
    'main.cjs must apply the clean-feed rule',
  );
  check(
    mainSource.includes('get(SUPPRESS_SETTING)'),
    'main.cjs must read the switch from settings rather than hard-coding it',
  );
  check(
    !/function cleanFeedState\s*\(/.test(mainSource),
    'main.cjs must not carry its own copy of the rule; that is how the two drift apart',
  );
  const applications = (mainSource.match(/return finish\(/g) || []).length;
  check(
    applications >= 2,
    `transformDisplayStateForFeed must clean both of its exits (content-filtered and normal), found ${applications}`,
  );

  const typesSource = fs.readFileSync(path.join(ROOT, 'src/renderer/types/index.ts'), 'utf8');
  check(typesSource.includes('ndiSuppressBranding'), 'the renderer settings type must declare the switch');
  results.push('wiring: setting on by default, read by the transform, cleaned on both exits');
}

/* 12. The alert strip is blackout's, not a blanket ban. With nothing else live
   an announcement is the only thing on air, so it still goes out. */
{
  const out = applyStreamCleanliness(payload({ activeAlert: ALERT }), {
    suppressBranding: true,
    wasBlackedOut: false,
  });
  equals(out.activeAlert, ALERT, 'idle alert: a live announcement must still reach the feed');
  check(out.scene === null && out.showStandbyBrand === false, 'idle alert: the frame behind it is still clean');
  results.push('switch on: a live alert with no scene still goes out');
}

/* 13. A direct call still behaves, for anything that reaches past the switch. */
{
  const out = cleanFeedState(payload({ scene: VERSE }), false);
  check(out.scene === VERSE, 'cleanFeedState should keep a live scene');
  results.push('module: cleanFeedState keeps a live scene when nothing is blacked out');
}

console.log(`NDI clean feed verified (${results.length} checks):`);
results.forEach((line) => console.log(`  · ${line}`));
console.log(
  `Standby, the standby logo and blackout clear the feed with "${SUPPRESS_SETTING}" on (the default); `
  + 'live verses, songs and their backgrounds still go out.',
);
