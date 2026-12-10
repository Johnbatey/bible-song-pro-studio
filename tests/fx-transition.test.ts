import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveFxTransition } from '../src/renderer/utils/fxTransition';

/* The settings keep the choice in `transitionType` and a scene keeps it in
   `type`. Every surface used to read only the scene's spelling, so a Cut chosen
   in the fx popover looked like "no transition" and became a fade of the
   duration slider — content that was meant to appear at once instead arrived
   over that many seconds. */

describe('resolveFxTransition', () => {
  it("reads the settings' spelling of the choice", () => {
    expect(resolveFxTransition({ transitionType: 'slide-left', duration: 0.8 }))
      .toEqual({ type: 'slide-left', duration: 0.8, animateBackground: false });
  });

  it("reads a scene's spelling of the same choice", () => {
    expect(resolveFxTransition({ type: 'zoom', duration: 0.3 }))
      .toEqual({ type: 'zoom', duration: 0.3, animateBackground: false });
  });

  it('prefers the scene over the settings when it carries both', () => {
    expect(resolveFxTransition({ type: 'cut', transitionType: 'fade', duration: 2 }).type).toBe('cut');
  });

  it('gives a cut no duration, whatever the slider says', () => {
    expect(resolveFxTransition({ transitionType: 'cut', duration: 2.5 })).toEqual({
      type: 'cut',
      duration: 0,
      animateBackground: false,
    });
  });

  it('keeps the operator duration for a transition that has one', () => {
    expect(resolveFxTransition({ transitionType: 'fade', duration: 1.2 }).duration).toBe(1.2);
  });

  it('keeps a duration of zero, which is the operator asking for no wait', () => {
    expect(resolveFxTransition({ transitionType: 'fade', duration: 0 }).duration).toBe(0);
  });

  it('falls back to the surface default only when no time was stated', () => {
    expect(resolveFxTransition({ transitionType: 'fade' }).duration).toBe(0.4);
    /* Nothing stated is the shipped look: the app cuts by default, so a surface
       holding no transition must not fall back to a dissolve. */
    expect(resolveFxTransition(null)).toEqual({ type: 'cut', duration: 0, animateBackground: false });
    expect(resolveFxTransition({ type: 'fade' }, 0.25).duration).toBe(0.25);
    expect(resolveFxTransition({ transitionType: 'fade', duration: Number.NaN }).duration).toBe(0.4);
  });

  it('carries the motion-background flag through', () => {
    expect(resolveFxTransition({ transitionType: 'fade', duration: 0.5, animateBackground: true }).animateBackground)
      .toBe(true);
  });
});

describe('every surface reads the transition through it', () => {
  const surfaces = [
    'src/renderer/components/display/ProgramSurface.tsx',
    'src/stage/StageZones.tsx',
  ];

  it.each(surfaces)('%s resolves typed settings instead of defaulting to a fade', (file) => {
    const source = readFileSync(resolve(process.cwd(), file), 'utf8');
    expect(source).toContain('resolveFxTransition(');
    /* The reading that made Cut a fade. */
    expect(source).not.toMatch(/transition\?\.type/);
  });
});
