import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveFxTransition } from '../src/renderer/utils/fxTransition';
import {
  SHIPPED_FADE_DURATIONS,
  SHIPPED_FX_TYPE,
  SHIPPED_SLIDE_FX,
  SHIPPED_VERSE_FX,
} from '../src/renderer/utils/fxDefaults';

/* =========================================================================
   No fx fallback may name a fade again
   -------------------------------------------------------------------------
   The shipped takes are cuts: a verse and a slide advance arrive at once, and
   the fades are a look an operator chooses. The defaults were moved one by one,
   but the fallbacks used when a settings object is missing kept saying fade —
   PresentationPanel 0.5 s, useStageSync 0.4 s, projectScene, the queue, the
   stage's boot state, StageZones' last-resort transition. Each of those is a
   path where the old delay comes back without any setting saying so, and none
   of them show up in a store default.

   So the rule is enforced where the mistake is made: on the source. Every
   fallback that picks a transition names a cut (resolveFxTransition included,
   which covers a surface holding no transition at all), and the checked-in
   settings defaults are cuts. A fade is caught in either spelling — the settings
   spelling (`transitionType: 'fade'`) and the plain default object a scene uses
   (`{ type: 'fade', duration: 0.4 }`), including where the object is spread over
   several lines.

   A chosen fade is still fine: the cards that appear with a deliberate 0.15 s
   fade take the explicit exemption below, which has to say why. A look someone
   asked for is not a stand-in for a setting, and the exemption is per line so it
   cannot cover the next fallback written into the same file.
   ========================================================================= */

const ROOT = process.cwd();
const SCANNED = ['src/renderer', 'src/stage'];

/* The one module allowed to name the shipped transition: everything else reads
   it from there, so a fallback cannot hold a look of its own. */
const SHIPPED_CONSTANTS = 'src/renderer/utils/fxDefaults.ts';

/** A fade where a transition is being chosen, in any of its spellings. */
const BANNED: { name: string; pattern: RegExp; exceptFile?: string }[] = [
  { name: "transitionType || 'fade'", pattern: /\btransitionType\s*\|\|\s*['"]fade['"]/g },
  { name: "transitionType ?? 'fade'", pattern: /\btransitionType\s*\?\?\s*['"]fade['"]/g },
  { name: "type: ... || 'fade'", pattern: /\btype\s*:[^,\n]*\|\|\s*['"]fade['"]/g },
  /* Any transition literal outside the shipped constants — a cut copied into a
     fallback is the same duplication that let four copies drift to a fade, so
     the look is only allowed to exist where it is defined. */
  {
    name: "transitionType: '<literal>' (shipped constants only)",
    pattern: /\btransitionType\s*:\s*['"][a-z][a-z-]*['"]/g,
    exceptFile: SHIPPED_CONSTANTS,
  },
  /* The plain object a scene carries, with its time: `{ type: 'fade', duration:
     0.5 }`. Newlines between the members are covered, so a default written over
     several lines is caught too. */
  { name: "type: 'fade' with a duration (a default object)", pattern: /\btype\s*:\s*['"]fade['"]\s*,\s*duration\s*:/g },
];

/* Fades that are chosen looks rather than a stand-in for a missing setting.
   Every entry is a reason this line is not a fallback. */
const ALLOWED_LINES: { file: string; pattern: RegExp; why: string }[] = [
  {
    file: 'src/renderer/components/BiblePanel.tsx',
    pattern: /transition:\s*\{\s*type:\s*'fade',\s*duration:\s*0\.15\s*\}/,
    why: 'a word-study card appears with a deliberate 150 ms fade — a chosen look, not a default',
  },
  {
    file: 'src/renderer/components/LiveScripturePanel.tsx',
    pattern: /transition:\s*\{\s*type:\s*'fade',\s*duration:\s*0\.15\s*\}/,
    why: 'a newly detected verse is marked on the card with a deliberate 150 ms fade',
  },
  {
    file: 'src/renderer/components/WordStudyCard.tsx',
    pattern: /transition:\s*\{\s*type:\s*'fade',\s*duration:\s*0\.15\s*\}/,
    why: 'the word-study card itself is shown with a deliberate 150 ms fade',
  },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry) && !entry.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

const files = SCANNED.flatMap((dir) => walk(resolve(ROOT, dir)));

interface Offence {
  file: string;
  line: number;
  rule: string;
  text: string;
}

function scanFile(file: string): Offence[] {
  const rel = relative(ROOT, file).split('\\').join('/');
  const source = readFileSync(file, 'utf8');
  const lines = source.split('\n');
  const found: Offence[] = [];

  for (const rule of BANNED) {
    if (rule.exceptFile === rel) continue;
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) {
      if (match[0].length === 0) break;
      const line = source.slice(0, match.index).split('\n').length;
      const text = lines[line - 1].trim();
      const exempt = ALLOWED_LINES.some(
        (entry) => entry.file === rel && (entry.pattern.test(lines[line - 1]) || entry.pattern.test(match![0])),
      );
      if (!exempt) found.push({ file: rel, line, rule: rule.name, text });
    }
  }
  return found;
}

const offences = files.flatMap(scanFile);

describe('fx fallbacks', () => {
  it('scans the surfaces that decide a transition', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.endsWith('PresentationPanel.tsx'))).toBe(true);
    expect(files.some((f) => f.endsWith('useStageSync.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('fxTransition.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('StageZones.tsx'))).toBe(true);
  });

  it('never falls back to a fade when the settings are missing', () => {
    const report = offences.map((o) => `${o.file}:${o.line} — ${o.rule}: ${o.text}`).join('\n');
    expect(report, `a fade is back as an fx fallback:\n${report}`).toBe('');
  });

  /* The rule has to read the source, not one shape of it: a fade default spread
     over several lines, or the object sitting in the else of a ternary, is the
     same mistake as `|| 'fade'`. */
  it('catches both spellings on real text', () => {
    const probe = `
      const a = settings || { type: 'fade', duration: 0.5 };
      const b = {
        type: 'fade',
        duration: 0.4,
      };
      const c = { transitionType: 'fade', duration: 0.8 };
    `;
    const hits = BANNED.flatMap((rule) => {
      const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
      return pattern.test(probe) ? [rule.name] : [];
    });
    /* Both spellings, including the object spread over several lines. */
    expect(hits).toContain("transitionType: '<literal>' (shipped constants only)");
    expect(hits).toContain("type: 'fade' with a duration (a default object)");
  });

  it('resolves a surface holding no transition to a cut, not a fade', () => {
    expect(resolveFxTransition(null).type).toBe('cut');
    expect(resolveFxTransition(undefined).type).toBe('cut');
    expect(resolveFxTransition({ duration: 0.6 })).toEqual({ type: 'cut', duration: 0, animateBackground: false });
    /* A stated fade is still honoured — the rule is about the missing case. */
    expect(resolveFxTransition({ transitionType: 'fade', duration: 0.5 }))
      .toEqual({ type: 'fade', duration: 0.5, animateBackground: false });
  });

  it('keeps the shipped look in one place, and it is a cut', () => {
    expect(SHIPPED_FX_TYPE).toBe('cut');
    expect(SHIPPED_VERSE_FX).toEqual({
      transitionType: 'cut',
      duration: 0.8,
      animateBackground: false,
      stageDisplayFxEnabled: true,
    });
    expect(SHIPPED_SLIDE_FX).toEqual({
      transitionType: 'cut',
      duration: 0.5,
      animateBackground: false,
      stageDisplayFxEnabled: true,
    });
    /* The kept fade times are the old defaults, which is what the migration
       compares profiles against. */
    expect(SHIPPED_FADE_DURATIONS).toEqual({ verse: 0.8, slide: 0.5 });
  });

  it('has the store, the migration and the stage read those constants', () => {
    const store = readFileSync(resolve(ROOT, 'src/renderer/stores/appStore.ts'), 'utf8');
    expect(store).toContain('fxSettings: shippedVerseFx(),');
    expect(store).toContain('slideFxSettings: shippedSlideFx(),');
    expect(store).toContain('isOldDefault(saved.fxSettings, SHIPPED_FADE_DURATIONS.verse)');
    expect(store).toContain('isOldDefault(saved.slideFxSettings, SHIPPED_FADE_DURATIONS.slide)');

    const stage = readFileSync(resolve(ROOT, 'src/stage/stage-state.ts'), 'utf8');
    const block = stage.slice(stage.indexOf('fxAnimation: {'));
    expect(block.slice(0, 200)).toContain('transitionType: SHIPPED_FX_TYPE');
  });

  it('hides the duration while the shipped cut is selected, and resets to the shipped fade', () => {
    const popover = readFileSync(resolve(ROOT, 'src/renderer/components/FxAnimationPopover.tsx'), 'utf8');
    expect(popover).toContain('isSlidesMode ? SHIPPED_SLIDE_FX.duration : SHIPPED_VERSE_FX.duration');
    expect(popover).toContain('const isCut = activeFxSettings.transitionType === SHIPPED_FX_TYPE;');
    expect(popover).toMatch(/\{isCut \? \(/);
    /* The dead 0.4 s reset the panel used to carry whatever the surface shipped. */
    expect(popover).not.toMatch(/duration:\s*0\.4/);
    expect(popover).not.toMatch(/reset to 0\.4s/);
  });
});

/* The exemptions must not become a place to park a fade back. */
describe('the fade exemptions', () => {
  it('name files that exist, and say why', () => {
    for (const entry of ALLOWED_LINES) {
      expect(statSync(resolve(ROOT, entry.file)).isFile()).toBe(true);
      expect(entry.why.length).toBeGreaterThan(20);
      /* An exemption that matches nothing is dead weight and hides the next
         edit, so it has to match the line it was written for. */
      const source = readFileSync(resolve(ROOT, entry.file), 'utf8');
      expect(source.split('\n').some((line) => entry.pattern.test(line)), `${entry.file}: exemption matches no line`).toBe(true);
    }
  });

  it('only cover the chosen fades, never a fallback in the same file', () => {
    const exemptedFiles = new Set(ALLOWED_LINES.map((entry) => entry.file));
    const fallbackInExemptedFile = files
      .filter((file) => exemptedFiles.has(relative(ROOT, file).split('\\').join('/')))
      .flatMap(scanFile)
      .map((o) => `${o.file}:${o.line} — ${o.rule}`);
    expect(fallbackInExemptedFile.join('\n')).toBe('');
  });
});
