import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveFxTransition } from '../src/renderer/utils/fxTransition';

/* =========================================================================
   No fx fallback may name a fade again
   -------------------------------------------------------------------------
   The shipped takes are cuts: a verse and a slide advance arrive at once, and
   the fades are a look an operator chooses. The defaults were moved one by one,
   but the fallbacks used when a settings object is missing kept saying fade —
   PresentationPanel 0.5 s, useStageSync 0.4 s, projectScene, the queue, the
   stage's boot state. Each of those is a path where the old delay comes back
   without any setting saying so, and none of them show up in a store default.

   So the rule is enforced where the mistake is made: on the source. Every
   fallback that picks a transition names a cut (resolveFxTransition included,
   which covers a surface holding no transition at all), and the checked-in
   settings defaults are cuts. A chosen fade is still fine — an explicit
   `transition: { type: 'fade', duration: 0.15 }` on a scene is a look, not a
   fallback — which is why these patterns target the fallback spellings only.
   ========================================================================= */

const ROOT = process.cwd();
const SCANNED = ['src/renderer', 'src/stage'];

/** A fade chosen as a fallback for a missing value, in any of its spellings. */
const BANNED: { name: string; pattern: RegExp }[] = [
  { name: "transitionType || 'fade'", pattern: /\btransitionType\s*\|\|\s*['"]fade['"]/ },
  { name: "transitionType ?? 'fade'", pattern: /\btransitionType\s*\?\?\s*['"]fade['"]/ },
  { name: "type: ... || 'fade'", pattern: /\btype\s*:[^,\n]*\|\|\s*['"]fade['"]/ },
  { name: "transitionType: 'fade' (a default object)", pattern: /\btransitionType\s*:\s*['"]fade['"]/ },
];

/* Files where a fade is genuinely the answer, with the reason. Keep this empty
   unless something is a chosen look rather than a stand-in for a setting. */
const ALLOWED: Record<string, string> = {};

const ALLOWED_REASONS: { file: string; pattern: RegExp; why: string }[] = [];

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

const offences = files.flatMap((file) => {
  const rel = relative(ROOT, file).split('\\').join('/');
  if (ALLOWED[rel]) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  const found: { file: string; line: number; text: string; rule: string }[] = [];
  lines.forEach((text, index) => {
    if (ALLOWED_REASONS.some((entry) => entry.file === rel && entry.pattern.test(text))) return;
    for (const rule of BANNED) {
      if (rule.pattern.test(text)) {
        found.push({ file: rel, line: index + 1, text: text.trim(), rule: rule.name });
      }
    }
  });
  return found;
});

describe('fx fallbacks', () => {
  it('scans the surfaces that decide a transition', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.endsWith('PresentationPanel.tsx'))).toBe(true);
    expect(files.some((f) => f.endsWith('useStageSync.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('fxTransition.ts'))).toBe(true);
  });

  it('never falls back to a fade when the settings are missing', () => {
    const report = offences.map((o) => `${o.file}:${o.line} — ${o.rule}: ${o.text}`).join('\n');
    expect(report, `a fade is back as an fx fallback:\n${report}`).toBe('');
  });

  it('resolves a surface holding no transition to a cut, not a fade', () => {
    expect(resolveFxTransition(null).type).toBe('cut');
    expect(resolveFxTransition(undefined).type).toBe('cut');
    expect(resolveFxTransition({ duration: 0.6 })).toEqual({ type: 'cut', duration: 0, animateBackground: false });
    /* A stated fade is still honoured — the rule is about the missing case. */
    expect(resolveFxTransition({ transitionType: 'fade', duration: 0.5 }))
      .toEqual({ type: 'fade', duration: 0.5, animateBackground: false });
  });

  it('checks in the verse and slide defaults as cuts', () => {
    const store = readFileSync(resolve(ROOT, 'src/renderer/stores/appStore.ts'), 'utf8');
    for (const slice of ['fxSettings', 'slideFxSettings']) {
      const block = store.slice(store.indexOf(`${slice}: {`));
      const defaulted = /transitionType:\s*'(\w+)'/.exec(block.slice(0, 400));
      expect(defaulted?.[1], `${slice} ships a ${defaulted?.[1] ?? 'missing'} transition`).toBe('cut');
    }
  });

  it('boots the stage on a cut too', () => {
    const stage = readFileSync(resolve(ROOT, 'src/stage/stage-state.ts'), 'utf8');
    const block = stage.slice(stage.indexOf('fxAnimation: {'));
    expect(/transitionType:\s*'(\w+)'/.exec(block.slice(0, 200))?.[1]).toBe('cut');
  });
});

/* The allowlist must not become a place to park a fade back. */
describe('the allowlist', () => {
  it('names only files that exist, and says why', () => {
    for (const rel of Object.keys(ALLOWED)) {
      expect(statSync(join(ROOT, dirname(rel))).isDirectory()).toBe(true);
      expect(ALLOWED[rel].length).toBeGreaterThan(10);
    }
    for (const entry of ALLOWED_REASONS) {
      expect(entry.why.length).toBeGreaterThan(10);
      expect(statSync(resolve(ROOT, entry.file)).isFile()).toBe(true);
    }
  });
});
