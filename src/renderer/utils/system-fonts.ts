/**
 * System Fonts Utility
 * Discovers and lists every font family on this computer that can really be
 * drawn with (Mac / Windows / Linux), alongside the app's bundled faces.
 */

export interface FontOptionItem {
  value: string;
  label: string;
  isSystemFont?: boolean;
}

export const BUNDLED_FONTS = [
  'Inter',
  'Poppins',
  'Montserrat',
  'Roboto',
  'Oswald',
  'Bebas Neue',
  'Playfair Display',
  'Crimson Pro',
  'Lora',
  'Cinzel',
];

const COMMON_PC_FONTS = [
  'Aptos',
  'Arial',
  'Arial Black',
  'Baskerville',
  'Big Caslon',
  'Bodoni 72',
  'Bradley Hand',
  'Brush Script MT',
  'Calibri',
  'Cambria',
  'Candara',
  'Century Gothic',
  'Chalkboard',
  'Chalkduster',
  'Comic Sans MS',
  'Consolas',
  'Copperplate',
  'Courier New',
  'Didot',
  'Futura',
  'Garamond',
  'Geneva',
  'Georgia',
  'Gill Sans',
  'Helvetica',
  'Helvetica Neue',
  'Impact',
  'Lucida Console',
  'Lucida Grande',
  'Monaco',
  'Optima',
  'Outfit',
  'Palatino',
  'Papyrus',
  'Rockwell',
  'Segoe UI',
  'SF Pro Display',
  'SF Pro Text',
  'Tahoma',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana',
  'Zapfino',
];

/*
 * Does this computer draw with this family?
 *
 * `document.fonts.check` cannot answer that. Chromium answers true for a name
 * that does not exist — measured on this Mac, `document.fonts.check('12px
 * "NoSuchFontZzz"')` is true — so the font list came to hold every name the
 * scanner offered, including ones that do nothing when chosen. Measuring text
 * does answer it: a family the platform does not know falls back, so its
 * measured width is exactly the width with no family named at all.
 *
 * A canvas is needed; where there is none (a test environment), nothing is
 * hidden and every name is kept.
 */
const PROBE_SAMPLE = 'Wmqg 123 Rg';
const PROBE_FAMILY = '__bsp_font_probe__';
let probeContext: CanvasRenderingContext2D | null | undefined;

function measureWith(family: string | null): number | null {
  if (probeContext === undefined) {
    try {
      probeContext = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    } catch {
      probeContext = null;
    }
  }
  if (!probeContext) return null;
  const named = family ? `"${family.replace(/"/g, '')}", ` : '';
  probeContext.font = `24px ${named}${PROBE_FAMILY}`;
  return probeContext.measureText(PROBE_SAMPLE).width;
}

/**
 * Can this computer draw this family?
 *
 * Two answers, and either one is enough. A width that differs from the fallback
 * proves the family was used. When the widths match, the family may still be
 * real and simply be the platform's default face (Times New Roman is a common
 * one), so a local FontFace load is asked as well: it rejects when the
 * platform has no such face. A name that does not exist fails both.
 */
export async function fontRenders(family: string): Promise<boolean> {
  const fallback = measureWith(null);
  if (fallback === null) return true;
  const named = measureWith(family);
  if (named !== null && Math.abs(named - fallback) > 0.01) return true;
  try {
    const face = new FontFace('__bsp_font_load__', `local("${family.replace(/"/g, '')}")`);
    await face.load();
    return true;
  } catch {
    return false;
  }
}

let cachedFonts: FontOptionItem[] | null = null;

/**
 * Applies the user-selected typing font to the document root as --font-typing.
 * When set, every text field, textarea, input, and typing surface in the app
 * uses this font.
 */
export function applyTypingFont(fontFamily?: string): void {
  if (typeof document === 'undefined') return;
  const font = fontFamily?.trim();
  if (font && font !== 'default' && font !== 'inherit') {
    document.documentElement.style.setProperty(
      '--font-typing',
      `"${font.replace(/"/g, '')}", var(--font-ui), system-ui, sans-serif`
    );
  } else {
    document.documentElement.style.setProperty('--font-typing', 'var(--font-ui)');
  }
}

export async function fetchInstalledSystemFonts(): Promise<FontOptionItem[]> {
  if (cachedFonts && cachedFonts.length > 0) {
    return cachedFonts;
  }

  const fontMap = new Map<string, boolean>();

  // Mark bundled fonts first. They are the app's own faces, loaded from files
  // that ship with it, so they are offered without a measurement.
  BUNDLED_FONTS.forEach((f) => fontMap.set(f, false));

  // 1. Electron native IPC font scanner (reads each font file's family name)
  if (typeof window !== 'undefined' && window.BSP?.fonts?.getSystemFonts) {
    try {
      const nativeFonts = await window.BSP.fonts.getSystemFonts();
      if (Array.isArray(nativeFonts)) {
        for (const fontName of nativeFonts) {
          if (fontName && !fontMap.has(fontName)) {
            fontMap.set(fontName, true);
          }
        }
      }
    } catch (e) {
      console.warn('[SystemFonts] Native font scan fallback:', e);
    }
  }

  // 2. Window Font Access API (queryLocalFonts), where the platform offers it
  if (typeof window !== 'undefined' && 'queryLocalFonts' in window && typeof (window as any).queryLocalFonts === 'function') {
    try {
      const localFonts = await (window as any).queryLocalFonts();
      if (Array.isArray(localFonts)) {
        for (const f of localFonts) {
          if (f.family && !fontMap.has(f.family)) {
            fontMap.set(f.family, true);
          }
        }
      }
    } catch (e) {
      console.warn('[SystemFonts] Local font access query fallback:', e);
    }
  }

  // 3. Common system fonts, kept only when this computer really draws them
  for (const font of COMMON_PC_FONTS) {
    if (!fontMap.has(font)) fontMap.set(font, true);
  }

  const result: FontOptionItem[] = [];
  const notDrawn: string[] = [];
  for (const [name, isSystemFont] of fontMap) {
    /* A name the platform does not draw with is left out: choosing it would
       change nothing, and a picker of names that do nothing is the bug this
       list had. The count is reported rather than silently dropped. */
    if (isSystemFont && !(await fontRenders(name))) {
      notDrawn.push(name);
      continue;
    }
    result.push({ value: name, label: name, isSystemFont });
  }
  if (notDrawn.length > 0) {
    console.info(`[SystemFonts] ${notDrawn.length} name(s) on disk are not drawn by this computer and were left out`);
  }

  // Sort: bundled fonts top, system fonts sorted alphabetically
  result.sort((a, b) => {
    const aBundled = BUNDLED_FONTS.includes(a.value);
    const bBundled = BUNDLED_FONTS.includes(b.value);
    if (aBundled && !bBundled) return -1;
    if (!aBundled && bBundled) return 1;
    return a.value.localeCompare(b.value);
  });

  cachedFonts = result;
  return result;
}
