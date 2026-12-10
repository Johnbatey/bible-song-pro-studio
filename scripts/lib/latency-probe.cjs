'use strict';

/* =========================================================================
   The display-side probe shared by verify:media-latency and verify:text-latency
   -------------------------------------------------------------------------
   It is installed in the audience display *before* the click and records three
   moments: the pushed state arriving, the item's mark appearing in the DOM, and
   the item being FULLY VISIBLE.

   That last distinction is the whole point. A take can sit in the DOM for the
   length of a fade while the operator sees nothing of it, so a reading taken at
   commit — or from a presented video frame or a decoded background — calls a
   fade instant. Visibility here is read from what the browser is compositing:
   every layer from the item up to the program surface at full opacity, none of
   them running an opacity animation, the item inside the frame (so a slide from
   off-screen is not counted), a clip's frame presented and a picture decoded.

   The marker is whatever identifies the take on the display: a media URL for a
   clip or picture, or a phrase of the text for a verse.
   ========================================================================= */

const probe = (marker, surfaceSelector = '.program-surface') => `(() => {
  const marker = ${JSON.stringify(marker)};
  const reading = { marker, stateAt: 0, appliedAt: 0, visibleAt: 0, via: '', handedAt: 0 };
  window.__bspLatency = reading;
  /* The moment the pushed state lands in this page, so the click-to-screen
     wait can be split into transport and rendering rather than guessed at.
     The display page receives its state on onMessage, one message per push. */
  try {
    window.BSP.display.onMessage((msg) => {
      if (!msg) return;
      /* Latest push wins until a take is fully visible: the display draws the
         frame it was given last, and the one before it can arrive after the
         probe is armed. When the frame was handed over, so the page can tell a
         frame still in flight from the one this click asked for. */
      if ((msg.type === 'display:update' || msg.scene !== undefined) && !reading.visibleAt) {
        reading.stateAt = Date.now();
        reading.handedAt = typeof msg.sentAt === 'number' ? msg.sentAt : 0;
      }
    });
  } catch { /* a page without the bridge is not this probe's host */ }
  /* The program surface on the audience display; the confidence area on the
     stage, which draws no .program-surface of its own. */
  const surface = () => document.querySelector(${JSON.stringify(surfaceSelector)});
  const bySrc = (selector, read) => {
    const root = surface();
    if (!root) return null;
    return Array.from(root.querySelectorAll(selector))
      .find((el) => (read(el) || '').includes(marker)) || null;
  };
  const video = () => bySrc('video', (el) => el.currentSrc || el.src);
  const image = () => bySrc('img', (el) => el.src);
  /* A picture is a CSS background on one of the surface's own layers, so the
     layer that carries the url is the item for the purposes of opacity. */
  const layer = () => {
    const root = surface();
    if (!root) return null;
    return Array.from(root.querySelectorAll('[style]'))
      .find((el) => (el.getAttribute('style') || '').includes(marker)) || null;
  };
  /* Text is the deepest element carrying the phrase: the verse itself, not the
     wrapper that holds every line of it. */
  const text = () => {
    const root = surface();
    if (!root) return null;
    const hits = Array.from(root.querySelectorAll('*'))
      .filter((el) => (el.textContent || '').includes(marker));
    if (!hits.length) return null;
    const deepest = hits.find((el) => !Array.from(el.children)
      .some((child) => (child.textContent || '').includes(marker)));
    return deepest || hits[hits.length - 1];
  };
  const item = () => video() || image() || layer() || text();
  /* Matched on the resolved item rather than on outerHTML, whose entities would
     miss a phrase containing an ampersand or a quote. */
  const arrived = () => Boolean(item());
  const animatesOpacity = (animation) => {
    try {
      const frames = animation.effect && animation.effect.getKeyframes
        ? animation.effect.getKeyframes() : [];
      return frames.some((frame) => frame.opacity !== undefined);
    } catch { return false; }
  };
  const fullyVisible = (node, root) => {
    if (!node) return false;
    for (let el = node; el && el !== document.body; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (Number(style.opacity) < 0.995) return false;
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      const running = el.getAnimations ? el.getAnimations() : [];
      if (running.some((animation) => animation.playState === 'running' && animatesOpacity(animation))) return false;
      if (el === root) break;
    }
    /* Inside the frame: a slide from off-screen is not on screen yet. */
    const box = node.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return false;
    if (box.right <= 0 || box.bottom <= 0 || box.left >= innerWidth || box.top >= innerHeight) return false;
    return true;
  };
  const via = (node) => {
    if (!node) return 'unknown';
    if (node.tagName === 'VIDEO') return 'video';
    if (node.tagName === 'IMG') return 'image';
    if (/url\\(/.test(node.getAttribute('style') || '')) return 'layer';
    return 'text';
  };
  /* Two frames after the state is right is the first frame that can draw it. */
  const settle = () => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!reading.visibleAt) reading.visibleAt = Date.now();
      });
    });
  };
  const tick = () => {
    if (reading.visibleAt) return;
    if (!arrived()) { requestAnimationFrame(tick); return; }
    const node = item();
    const root = surface();
    if (!reading.appliedAt) {
      reading.appliedAt = Date.now();
      reading.via = via(node);
    }
    if (!fullyVisible(node, root)) { requestAnimationFrame(tick); return; }
    if (reading.settling) return;
    reading.settling = true;
    if (node.tagName === 'VIDEO') {
      /* Presented, not merely decoded: the frame the screen shows. */
      if (typeof node.requestVideoFrameCallback === 'function') {
        node.requestVideoFrameCallback(settle);
        return;
      }
      settle();
      return;
    }
    if (node.tagName === 'IMG' && typeof node.decode === 'function') {
      node.decode().then(settle).catch(settle);
      return;
    }
    /* A background layer paints when its image can be decoded. */
    const url = /url\\(["']?([^"')]+)["']?\\)/.exec(node.getAttribute('style') || '');
    if (url) {
      const picture = new Image();
      picture.src = url[1];
      if (typeof picture.decode === 'function') {
        picture.decode().then(settle).catch(settle);
        return;
      }
    }
    settle();
  };
  /* Arm the reading for one click. Everything stamped before this call belongs
     to an earlier push — the clear before a take, a marker still in the DOM —
     and reading it as this click's push is what made a transport number come
     out negative. The watching loop is restarted, because it stops once it has
     seen a take fully visible. */
  window.__bspArm = () => {
    reading.stateAt = 0;
    reading.handedAt = 0;
    reading.appliedAt = 0;
    reading.visibleAt = 0;
    reading.settling = false;
    reading.via = '';
    requestAnimationFrame(tick);
    return true;
  };
  requestAnimationFrame(tick);
  return true;
})()`;

const READING = 'window.__bspLatency || null';

module.exports = { probe, READING };
