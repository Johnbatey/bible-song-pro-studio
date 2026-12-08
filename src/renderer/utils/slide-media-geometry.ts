/* =========================================================================
   slide-media-geometry — where a picture lands on a slide
   -------------------------------------------------------------------------
   Element geometry is percent of the slide, and the board is 16:9, so a
   source's own shape has to be converted through pixels before it can be
   written back as percentages. A 360x640 portrait dropped into a 60x70% box
   is not that picture scaled: 60% of 1280 is 768 and 70% of 720 is 504, which
   is a landscape frame made out of a portrait photograph. The picture then
   arrived stretched, and the operator's first act was to undo the import.

   These helpers are the only place that conversion happens, so an import, a
   "reset to natural size" and a resize handle cannot disagree about it.
   ========================================================================= */

export const MEDIA_BOARD_W = 1280;
export const MEDIA_BOARD_H = 720;

export interface NaturalSize {
  w: number;
  h: number;
}

/** A picture's own pixel size, read without adding it to the document. */
export function measureImageSize(url: string): Promise<NaturalSize | null> {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = (value: NaturalSize | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    img.onload = () => finish(
      img.naturalWidth > 0 && img.naturalHeight > 0
        ? { w: img.naturalWidth, h: img.naturalHeight }
        : null,
    );
    img.onerror = () => finish(null);
    /* A missing file must not hold up an import: the caller falls back to a
       plain box and the operator sees the file is broken in the library. */
    setTimeout(() => finish(null), 4000);
    img.src = url;
  });
}

/** A clip's own pixel size, read from its metadata without showing it. */
export function measureVideoSize(url: string): Promise<NaturalSize | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;
    const finish = (value: NaturalSize | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => finish(
      video.videoWidth > 0 && video.videoHeight > 0
        ? { w: video.videoWidth, h: video.videoHeight }
        : null,
    );
    video.onerror = () => finish(null);
    /* Same rule as a still: a broken file must not hold up the import. */
    setTimeout(() => finish(null), 4000);
    video.src = url;
  });
}

export interface MediaBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The box a picture should arrive in: its own shape, fitted inside the slide
 * and centred. Percentages of the board, rounded as the editor stores them.
 */
export function mediaBoxPercents(
  natural: NaturalSize,
  maxWidthPct = 70,
  maxHeightPct = 70,
): MediaBox {
  const slackW = (maxWidthPct / 100) * MEDIA_BOARD_W;
  const slackH = (maxHeightPct / 100) * MEDIA_BOARD_H;

  /* One scale for both axes — that is the whole point. */
  const k = Math.min(slackW / natural.w, slackH / natural.h);
  const pxW = natural.w * k;
  const pxH = natural.h * k;

  const width = (pxW / MEDIA_BOARD_W) * 100;
  const height = (pxH / MEDIA_BOARD_H) * 100;
  const round = (n: number) => Math.round(n * 10) / 10;

  return {
    x: round((100 - width) / 2),
    y: round((100 - height) / 2),
    width: round(width),
    height: round(height),
  };
}

/**
 * The geometry an imported picture arrives with. Kept here rather than inline
 * in the toolbar so the placement can be tested without a file dialog.
 */
export function picturePlacement(natural: NaturalSize | null): MediaBox & {
  mediaFit: 'contain';
  mediaNatural?: NaturalSize;
} {
  if (!natural) {
    /* Unreadable source: a plain box, still 'contain', so whatever does load
       letterboxes instead of stretching. */
    return { x: 20, y: 15, width: 60, height: 70, mediaFit: 'contain' };
  }
  return { ...mediaBoxPercents(natural), mediaFit: 'contain', mediaNatural: natural };
}

/** A picture's height/width ratio in its own pixels, for a locked resize. */
export function naturalRatio(natural?: NaturalSize | null): number | null {
  if (!natural || natural.w <= 0 || natural.h <= 0) return null;
  return natural.h / natural.w;
}
