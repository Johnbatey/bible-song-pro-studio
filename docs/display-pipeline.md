# Display Pipeline

How a scene in the operator's store becomes pixels on the audience window, the
stage window and the OBS/browser display, and what the main process does in
between.

Two rules explain most of the code:

- **The renderer's store authors program state.** The main process keeps a copy,
  but the operator window is what decides what is on air and pushes it outward.
  `/api/display/blackout` and `/api/display/mode` therefore *ask* the renderer
  (`shortcut:blackout`, `display:set-output-mode`) instead of writing that copy.
- **The main process is retention plus fan-out.** `displayState` holds the last
  snapshot so a window opened mid-service is caught up, and every display
  transport is fed from that one object.

There is no per-frame channel. Every message is a whole state snapshot pushed
when something changed; animation, auto-fit and transitions run locally in each
display renderer.

## Runtime Paths

### 1. State — `src/renderer/stores/appStore.ts`

The `display` slice holds `currentScene`, `previewScene`, `outputMode`,
`bibleOutputMode`, `songOutputMode`, `blackout`, `videoTransport` and
`isExternalDisplayActive`. Writers are `setCurrentScene`, `setPreviewScene`,
`setOutputMode` / `setBibleOutputMode` / `setSongOutputMode`, `setBlackout`
(no argument toggles) and `setVideoPlaying` / `seekVideo` / `restartVideo`.

### 2. Flattening — what a display can understand

Scene and Theme are nested; the output pages are not. One effect in
`src/renderer/App.tsx` assembles the flat payload through:

- `ensureTheme` — `src/renderer/utils/defaultTheme.ts`
- `resolveEffectiveTheme` — `src/renderer/components/display/ProgramSurface.tsx`
  (honours `theme.linkBibleSong === false` by swapping in the Bible- or
  song-specific `fullScreen` / `lowerThird`)
- `resolveEffectiveOutputMode` — `src/renderer/utils/outputMode.ts`
- `displayFieldsFor` and `backgroundFieldsFor` —
  `src/renderer/utils/display-fields.ts`
- `sanitizeForIpc` — `src/renderer/utils/sanitize-ipc.ts`

`src/renderer/hooks/useProgramSurfaceState.ts` derives the same shape for the
operator's Program pane (`components/PreviewProgramView.tsx`) and the Output
dock preview (`components/StagePanel.tsx`), which is why those panes agree with
the projector without a round trip.

### 3. Push — `App.tsx` → preload → main

`App.tsx` sends `window.BSP.display.sendState(...)` once on mount and then on a
relevant store change. The payload carries `scene`, `outputMode`, `theme`,
`activeAlert`, `blackout`, `showStandbyBrand`, `standbyMedia`, `transcription`,
`videoTransport` (only when `target === 'program'`) and `fxAnimation`, plus the
flattened field groups. `.then` writes `setOutputStatus({ updatedAt })` for the
status bar.

`src/electron/preload.cjs` bridges `display.sendState` → `display:sendState`,
`display.getState` → `display:getState`, and `display.onMessage` → the
`display:message` event. It also exposes `display.onRemoteProject`
(`display:remote-project`), `display.onOutputMode`
(`display:set-output-mode`) and `display.onFxSettings`
(`display:set-fx-settings`).

### 4. Hub — `src/electron/main.cjs`

- `displayState` initialised near the top of the file.
- `setDisplayState(next)` merges `{ ...displayState, ...next, updatedAt }`,
  runs it through `stripHugeDataUrls` (`src/electron/strip-data-urls.cjs`), then
  broadcasts. Because it merges, a partial write layers onto the last full push
  and fields nobody sends back are never cleared.
- `broadcastDisplayState()` sends `{ type: 'display:update', state }` to:
  1. every WebSocket client (`wss`),
  2. `displayWindow` over `display:message`,
  3. every window from `liveStageWindows()` over the same event — the stage
     renders the program with the same component the projector does,
  4. each NDI feed window through `transformDisplayStateForFeed(state, feed)`,
     which applies the feed's `contentFilter` and `renderMode`, then the
     clean-feed rule with `ndiSuppressBranding` on (the default): standby, the
     standby logo and blackout are stripped from every feed, and when nothing
     is live — or blackout is up — the scene, its text and every background
     field go too. The feed window is created transparent, so an emptied state
     sends alpha instead of a card or a black fill. Both exits of the transform
     are cleaned, and the rule runs after the forced-mode ground so a forced
     `renderMode` cannot paint a background back on. The rule itself is
     `src/electron/ndi-stream-state.cjs`, kept pure so
     `verify:ndi-feed-clean` can pin it without Electron; with the switch off
     it returns the state object untouched, so the default-off install and a
     switchless one behave identically.
- IPC: `display:sendState` → `setDisplayState`, `display:getState` → the
  retained copy. `ipcMain.on('display:message')` writes a `display:update`
  envelope and relays anything else (genlock) without retaining it.
- Re-broadcast also happens on window show, `did-finish-load` and window close
  (which hides rather than destroys), so reopening repaints.

### 5. Audience window — `audience-display.html` → `src/display/main.tsx`

`createDisplayWindow()` builds a transparent, frameless-by-default
`BrowserWindow` on the chosen display's bounds, mutes its audio, and loads
`/audience-display.html` in dev or `dist/audience-display.html` in production.
It reloads after `render-process-gone`.

`DisplayHost` subscribes `window.BSP.display.onMessage` (ignoring `genlock:*`
and `stage:message`), seeds from `display.getState()`, registers the bundled
faces with `installFontFaces` (`src/shared/display-fonts.ts`) against the media
origin, and scales a 1920×1080 stage to the window. It renders
`<ProgramSurface isExternalDisplay />`.

`src/renderer/components/display/ProgramSurface.tsx` does the painting: theme
section selection, `backgroundStyle()`, `videoSource()`, `fitScaleForVerse()`
from two `useLayoutEffect`s, `SlideTransitionContainer` / `SlideStage` for
slides, `resolveFxAnimation`, standby media when nothing is live, the alert
overlay, and `{state.blackout && <div className="program-blackout" />}`.

### 6. Browser / OBS display — `/display.html` → `src/display/browser-main.tsx`

The local HTTP server (`startHttpServer`) gates `/display.html`, `/`,
`/browser-display.html`, `/legacy-display.html` and `/remote.html` with
`isAuthorized`, then serves `browser-display.html` (the React entry), swapping
`?token=` for an HttpOnly cookie in `authorizedPageHeaders`.

Three credentials answer `isAuthorized`: the app's own launch token (its pages,
an OBS source), the short-lived invite the pairing barcode carries, and the key
a paired phone was given. A phone trades the invite once at
`POST /api/crew/pair`; `src/electron/crew-devices.cjs` keeps the SHA-256 of
each phone's key on disk, so a restart leaves the team paired, and from then on
that phone's page, REST calls and socket answer to its own key — the one the
Crew dock lists and can revoke. The pair response sets the cookie as well, so a
reload with no `?token=` still works.

That page takes the identical snapshot three ways: an immediate
`GET /api/display/state`, a 150 ms poll of the same endpoint for OBS, and a
WebSocket that receives the current state on connect and every broadcast after.
`applyPayload` accepts the `display:update` envelope or a bare state object.
It renders the same `ProgramSurface`, with the wrapper transparent in
lower-third so OBS can key it.

`/legacy-display.html` still serves the old flat `display.html` over its own
WebSocket, for debugging only — no live app path loads it.

### 7. Stage window — `stage-display.html` → `src/stage/main.tsx`

`createStageDisplayWindow()` loads the bundled stage entry and feeds it **two**
streams, both over IPC, and re-sends both on show, reload and crash recovery:

- `display:message` — the program state, same as the projector (`program`).
- `stage:message` — the retained `stageState` snapshot, folded by
  `reduceStage` in `src/stage/stage-state.ts`.

`StageSurface` (`src/stage/StageSurface.tsx`) renders `<ProgramSurface preview>`
for the program pane in every mode (hidden by CSS in confidence mode so a mode
switch does not remount a background video) and `<StageZones>` for the
confidence zones. A projected slide and the scene's own picture are read from
the program feed, not from stage state.

The stage state itself is produced by `src/renderer/hooks/useStageSync.ts`
(current scene, song cue, queue head, alerts) through `publishStage` in
`src/renderer/services/stage-bus.ts`. That applies the message locally with the
same reducer, then `stage:sendState`; `setStageState()` retains the snapshot
(transient kinds such as `message` are passed on but not retained), folds timer
commands into one clock via `setStageTimer()`, and `broadcastStageState()` sends
it to `stageAudience()` — stage and designer windows plus the operator window —
skipping the sender.

## Side paths

- **Phone remote.** `POST /api/display/project|step|wordstudy` call
  `showScene()`, which writes the main-process copy and sends
  `display:remote-project` so `App.tsx` adopts the scene into the store. Without
  that adoption the next full push would take the phone's verse down again.
- **NDI.** `createNdiFeedWindow()` loads the same `audience-display.html` and
  receives the per-feed transformed state; it is the only transport that does
  not get the untransformed snapshot. It is also the only transport that can be
  told to leave standby, the standby logo and blackout out (see
  `docs/issue-25-standby-outputs.md`): with `ndiSuppressBranding` on — on by
  default — blackout empties the feed rather than blacking it, so an overlay in
  OBS disappears instead of covering the production. The switch is
  `ndi:setSuppressBranding`, which persists the key and rebroadcasts, because a
  feed window repaints only when state is pushed. Stopping a feed — or quitting
  the app — sends transparent frames first (`ndi-blank-frame.cjs`, ~600 ms at
  the feed's rate) and only then destroys the sender, because an NDI receiver
  holds the last frame it was given: without the burst, OBS kept the last verse
  with nothing behind it. `stopFeed` is async for that reason, the IPCs await
  it, and `will-quit` holds the quit on `ndiService.destroy()` so the burst is
  not cut off.

## Verification

Use the display suite before changing output rendering:

```sh
npm run verify:display-all
```

It runs, in order:

- `typecheck`
- `verify:deck-read`
- `verify:display-fields`
- `verify:display-architecture`
- `verify:stage-architecture`
- `verify:port-fallback`
- `verify:window-resizing`
- `verify:display-stack`
- `verify:dist-audience-display`
- `verify:stage-display`
- `verify:deck-ipc`
- `verify:stage-layouts`
- `verify:stage-designer`
- `verify:song-arrange-ui`
- `verify:fonts-render`

For the broader pre-merge pass, `npm run verify:all` runs the Bible, import,
NDI (`verify:ndi` for bundling, `verify:ndi-feed-clean` for the clean-feed
switch, `verify:ndi-feed-blank` for the burst, and `verify:ndi-quit`, which
starts a feed, closes the main window and quits, and requires the app's own
teardown line to show that live feed blanked on a real quit), font, media,
slide-parity, song-arrange and live-scripture checks plus
`verify:remote-architecture`, `verify:remote-auth`, `verify:remote-books`,
`verify:audience-close` and `verify:shutdown`, and finishes with
`verify:display-all`.

`scripts/verify-display-architecture.cjs` asserts the internal window loads
`audience-display.html`, that `display.onMessage` / `display.getState` exist on
the bridge, that the audience entry renders `ProgramSurface` and does not open a
WebSocket, that `/display.html` serves the browser entry, and that the legacy
page stays reachable at `/legacy-display.html`. Its stage counterpart,
`scripts/verify-stage-architecture.cjs`, asserts the stage entry is a bundled,
typechecked input with `webSecurity` on, no iframe, no WebSocket and no legacy
page.

`verify:display-stack` (`scripts/verify-display-stack.cjs`) starts Vite, then
runs `verify:program-surface`, `verify:audience-display`,
`verify:display-parity`, `verify:operator-layout` and `verify:mode-switch`.

`verify:display-parity` captures each fixture twice — direct harness
(`program-surface-single.html`) and audience fixture
(`audience-display-fixture.html`) — and fails on mean drift above 2 or maximum
channel drift above 140. `verify:dist-audience-display` rebuilds and loads
`dist/audience-display-fixture.html` through `file://`, checking the verse text
rendered and measuring bright ink across the built surface: an empty page reads
0%, and a page whose stylesheet never loaded reads as a bare white sheet.

CI is split: `.github/workflows/verify.yml` runs the Node-only checks
(`typecheck`, `verify:deck-read`, `verify:bibles`, `verify:bible-import`,
`verify:fonts`, `verify:media`, `verify:slide-parity`, `verify:song-arrange`,
`test:live-scripture`, `verify:remote-auth`, `verify:shutdown`) and a renderer
build; `.github/workflows/ci.yml` adds `test`, `verify:display-fields` and, on
Windows, `verify:app-exit`. Everything that drives Electron and compares pixels
stays local.

Screenshots and JSON reports are written under `artifacts/`, which is ignored by
git.

## Current Fixture Coverage

Fixtures live in `src/renderer/components/display/programSurfaceFixtures.ts`:

- Bible Fullscreen
- Compare View
- Lower Third
- Song Credit
- Alert And Transcription
- Solid Background
- Transparent Background
- Image Background
- Scene Image Over Theme
- Projected PowerPoint Slide
- Video Background
- Theme Image Under Verse
- Theme Video Under Song
- Song Background Over Theme

`verify:display-parity` compares all fourteen. Its list is hard-coded in
`scripts/verify-display-parity.cjs`, so a fixture added here has to be added
there too; both harnesses otherwise pass the fixture state straight to
`ProgramSurface`, so a new case is comparable as soon as it is named. The
dev harness (`src/display/program-surface-harness.tsx`) renders the whole array
in one page; `verify:program-surface` asserts the exact count, then scrolls and
captures each fixture frame to require bright ink in it, so a new fixture fails
there as well and no fixture can mount without painting. Only that floor is
asserted: the projected slide's own design fills its frame near 100%, a dark
text-only fixture sits around 4%. `verify:audience-display` pins *Lower Third* by
name for its IPC-host check rather than relying on the fixture page's
positional fallback; it composites the capture over black and measures text ink
inside the band's own rect against a keyed-out ground, because the page paints
no background and a frame-wide average only measured the harness window.
`verify:stage-display` drives a program state through `display:message` to prove
the display feed paints in the stage program pane.

## Notes

- Pixel parity uses average drift as the primary gate because text antialiasing
  can create high single-pixel differences while the rendered layout still
  matches.
- The main process is plain CommonJS and unbundled: changes to
  `setDisplayState`, `broadcastDisplayState` or `transformDisplayStateForFeed`
  need an app restart, not a renderer reload.
- Production verification needs enough disk space to rebuild `dist/`; if the
  system is nearly full, `verify:dist-audience-display` may fail during asset
  copying before Electron launches.
