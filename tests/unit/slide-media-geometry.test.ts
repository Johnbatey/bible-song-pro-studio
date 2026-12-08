import { describe, it, expect } from 'vitest';
import {
  MEDIA_BOARD_W,
  MEDIA_BOARD_H,
  mediaBoxPercents,
  naturalRatio,
  picturePlacement,
} from '../../src/renderer/utils/slide-media-geometry';

/* The percentages mean nothing until they are turned back into board pixels:
   70% of the width and 70% of the height are different numbers of pixels, so
   "70 x 70" is not a square. Every assertion here goes through pixels. */
const px = (box: { width: number; height: number }) => ({
  w: (box.width / 100) * MEDIA_BOARD_W,
  h: (box.height / 100) * MEDIA_BOARD_H,
});

describe('mediaBoxPercents', () => {
  it('places a portrait picture at its own shape', () => {
    const box = mediaBoxPercents({ w: 360, h: 640 });
    const { w, h } = px(box);
    expect(h / w).toBeCloseTo(640 / 360, 2);
  });

  it('places a 4:3 still at 4:3', () => {
    const box = mediaBoxPercents({ w: 640, h: 480 });
    expect(px(box).h / px(box).w).toBeCloseTo(0.75, 2);
  });

  it('fits inside the slide instead of overflowing it', () => {
    for (const natural of [{ w: 360, h: 640 }, { w: 640, h: 480 }, { w: 1000, h: 1000 }, { w: 4000, h: 500 }]) {
      const box = mediaBoxPercents(natural);
      expect(box.width).toBeLessThanOrEqual(70.1);
      expect(box.height).toBeLessThanOrEqual(70.1);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
    }
  });

  it('centres what it places', () => {
    const box = mediaBoxPercents({ w: 360, h: 640 });
    expect(box.x + box.width / 2).toBeCloseTo(50, 0);
    expect(box.y + box.height / 2).toBeCloseTo(50, 0);
  });

  it('does not depend on the order of the source dimensions', () => {
    const portrait = px(mediaBoxPercents({ w: 360, h: 640 }));
    const landscape = px(mediaBoxPercents({ w: 640, h: 360 }));
    expect(portrait.h / portrait.w).toBeCloseTo(640 / 360, 2);
    expect(landscape.h / landscape.w).toBeCloseTo(360 / 640, 2);
  });
});

describe('naturalRatio', () => {
  it('reports height over width', () => {
    expect(naturalRatio({ w: 360, h: 640 })).toBeCloseTo(1.778, 2);
  });

  it('has nothing to say about a missing or empty size', () => {
    expect(naturalRatio(null)).toBeNull();
    expect(naturalRatio({ w: 0, h: 640 })).toBeNull();
  });
});

describe('picturePlacement', () => {
  it('arrives at its own shape, contained, with its size recorded', () => {
    const placement = picturePlacement({ w: 360, h: 640 });
    expect(placement.mediaFit).toBe('contain');
    expect(placement.mediaNatural).toEqual({ w: 360, h: 640 });
    expect(px(placement).h / px(placement).w).toBeCloseTo(640 / 360, 2);
  });

  it('falls back to a plain box when the picture could not be measured', () => {
    const placement = picturePlacement(null);
    expect(placement).toMatchObject({ x: 20, y: 15, width: 60, height: 70, mediaFit: 'contain' });
    expect(placement.mediaNatural).toBeUndefined();
  });
});
