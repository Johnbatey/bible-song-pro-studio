# Issue #25 — standby branding reaches the NDI/OBS feed

**Resolved.** A single switch keeps standby, the standby logo and blackout off
the NDI feed, and it is on by default. This note keeps the diagnosis, records
what shipped, and says what was deliberately not built.

## The problem

- `standbyMedia` is one value in the renderer store (`showStandbyBrand` and
  `standbyMedia`), not per output.
- `App.tsx` sends both in the display payload; main broadcasts that payload to
  the projector, the stage displays and every NDI feed.
- `ProgramSurface.tsx` paints `standbyMedia` full-bleed whenever no scene is
  live, and `{state.blackout && <div className="program-blackout" />}` over
  whatever is. The audience display and the NDI output render that component,
  so any standby or blackout treatment was, by construction, identical on both.
- A church keying the NDI feed over a camera in OBS therefore got a waiting card
  or a black rectangle on top of its production — the one thing an overlay must
  never do. `showStandbyBrand: false` did not help: plain black is still opaque.

## What shipped

One global setting, `ndiSuppressBranding` in `src/electron/settings-service.cjs`
(**on by default**), surfaced in Settings → Output at the top of the NDI block
and named "Keep Standby, Logo and Blackout off the NDI Feed" in en/fr/es/pt.

It is applied where feeds are already rewritten rather than by forking the
renderer: `transformDisplayStateForFeed()` in `main.cjs` ends with
`applyStreamCleanliness()` from `src/electron/ndi-stream-state.cjs`, on **both**
of its exits (the content-filtered one and the normal one) and after the forced
`renderMode` ground, so a forced mode cannot paint a background back on.

With the switch on:

| State on the room's screens | What the NDI feed sends |
| --- | --- |
| Standby card, with or without the logo | nothing — no card, no ground; the window is transparent, so the frame is alpha |
| Blackout | nothing — blackout is stripped **and** the scene it was hiding is cleared, because a feed still carrying the verse would put on air what the operator just took down |
| Nothing live, no branding set | nothing |
| Live verse, song, slide or alert | unchanged, backgrounds included; standby and blackout fields are still cleared |

With the switch off, `applyStreamCleanliness()` returns the state it was given —
the same object, not a copy — so an install that never touches the switch behaves
exactly as before.

Flipping it takes effect immediately: `ndi:setSuppressBranding` persists the key
and calls `broadcastDisplayState()`, so an open feed drops its card at once.

## Consequences to know

- The default suits the common NDI use — an overlay keyed over camera. A church
  using the feed as its **full-frame program** source into OBS loses the black
  during standby and blackout (its source goes transparent); those users turn
  the switch off. That is why it is a switch and not unconditional behaviour.
- Blackout on the feed means *empty*, not *black*. That is the same thing as
  "nothing on air" for an overlay, and the opposite of what a program-mirroring
  feed wants, which is the trade-off the switch names.
- The projector is untouched: the room keeps its card and its black.

## What was considered and not built

- **Design 2 — transparent when idle everywhere.** `ProgramSurface` would drop
  its idle fill and the display window would have to allow alpha for the room
  too. The projector is the same window type, so the sanctuary would show the
  desktop through it — worse than black — and every install relying on the idle
  card would change behaviour at once.
- **Per-feed override.** The reported case is one feed; feed-level precedence
  (override or replace?) is more UI and more explanation for a setting most
  churches set once. The transform already has a per-feed seam if that changes.

## Verification

- `npm run verify:ndi-feed-clean` (`scripts/verify-ndi-feed-clean.cjs`) pins the
  branches in plain Node, with no Electron: switch off keeps standby and blackout
  intact and returns the same object; switch on empties standby, empties blackout
  over a live verse, and still carries a live verse or song with its backgrounds;
  no case mutates its input. It also reads `settings-service.cjs`, `main.cjs` and
  the renderer types, so a default flipped back to off, a transform exit that
  stops cleaning, or a second copy of the rule in main all fail the run.
- Checked by hand on a real feed window: with the switch off the feed painted the
  standby logo; with it on the same state left the window empty
  (`rgba(0,0,0,0)`); blackout over a live verse sent neither text nor a black
  layer; a live verse with no blackout still painted its lower third.
