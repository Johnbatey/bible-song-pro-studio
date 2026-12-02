/**
 * Blanking the wire before an NDI sender goes away.
 *
 * An NDI receiver does not get a "source ended" message it can act on: when the
 * sender disappears, the receiver keeps the last frame it was given and holds it
 * indefinitely. That is how a verse stayed on OBS after the feed was switched
 * off, and after the whole app was closed — the stream was gone, but the picture
 * on it was not.
 *
 * The only way to clear it from this side is to send something worth holding
 * while the sender still exists: transparent BGRA frames, paced at the feed's own
 * rate for a short beat, then destroy. The last thing the receiver saw is empty
 * alpha, so an OBS key shows nothing and a full-frame consumer shows black —
 * either way, not the verse from ten minutes ago.
 *
 * Pure and dependency-free, so `scripts/verify-ndi-feed-blank.cjs` can pin the
 * frame contents and the pacing without a runtime or a receiver.
 */

/** How long a flush runs. Long enough for a 15–30 fps receiver to take one. */
const DEFAULT_BLANK_FLUSH_MS = 600;

/**
 * One transparent frame in the layout this app already sends: BGRA, every byte
 * zero, which is alpha 0. Preallocated once and reused for the whole flush —
 * at 1080p a frame is 8 MB and a flush is a dozen of them.
 */
function buildBlankFrame(width, height) {
  const w = Math.max(1, Math.round(Number(width) || 1920));
  const h = Math.max(1, Math.round(Number(height) || 1080));
  return Buffer.alloc(w * h * 4, 0);
}

/**
 * Sends blank frames through `send(buffer)` for `durationMs`, one per frame
 * interval, and reports how many went out. Stops early if the sender refuses a
 * frame (it has already been destroyed, or the library went away) rather than
 * spinning to the end.
 *
 * `wait` is injected so a test can count the pacing without spending the time.
 */
async function flushBlankFrames({
  width,
  height,
  fps,
  durationMs = DEFAULT_BLANK_FLUSH_MS,
  send,
  wait,
} = {}) {
  if (typeof send !== 'function') return 0;
  const frame = buildBlankFrame(width, height);
  const rate = Number(fps) > 0 ? Number(fps) : 30;
  const interval = Math.max(1000 / rate, 16);
  const frames = Math.max(1, Math.round(Math.max(Number(durationMs) || 0, interval) / interval));
  const pause = typeof wait === 'function' ? wait : (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let sent = 0;
  for (let i = 0; i < frames; i += 1) {
    let accepted = false;
    try {
      accepted = Boolean(send(frame));
    } catch {
      break;
    }
    if (!accepted) break;
    sent += 1;
    if (i < frames - 1) await pause(interval);
  }
  return sent;
}

module.exports = { DEFAULT_BLANK_FLUSH_MS, buildBlankFrame, flushBlankFrames };
