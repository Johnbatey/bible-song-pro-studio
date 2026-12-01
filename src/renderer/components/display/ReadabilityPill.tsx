import { useCallback, useState } from 'react';
import { useI18n } from '../../../i18n/useI18n';
import { formatNumber } from '../../../i18n';
import { READABLE_TEXT_PX, type VerseFit } from './ProgramSurface';

/**
 * The fit a ProgramSurface reported, deduped. These reports arrive inside the
 * surface's layout effect, which runs over every pass of the fit, so a new
 * state object from each measurement would re-render the pane for each one.
 */
export function useFitReport() {
  const [fit, setFit] = useState<VerseFit | null>(null);
  const report = useCallback((next: VerseFit | null) => {
    setFit((current) => {
      if (!next) return current === null ? current : null;
      if (
        current
        && current.mode === next.mode
        && Math.abs(current.textPx - next.textPx) < 0.05
        && Math.abs(current.scale - next.scale) < 0.001
      ) {
        return current;
      }
      return next;
    });
  }, []);
  return [fit, report] as const;
}

/** Whether a fitted verse is under its mode's floor, and why. */
export interface ReadabilityWarning {
  floor: number;
  /** The size the theme asked for, before auto-fit reduced it. */
  basePx: number;
  /** The theme set the verse under the floor, or auto-fit took it there. */
  cause: 'theme' | 'fit';
}

/**
 * The pill's whole judgement, kept apart from its markup so the branch can be
 * pinned without a pane: null when the verse is readable, otherwise the floor
 * and the cause. The floor is the output's own, not the pane's — the projection
 * is what the congregation reads — and undoing the fit gives the size the theme
 * asked for, which is what tells the two causes apart.
 */
export function readabilityWarning(fit: VerseFit | null): ReadabilityWarning | null {
  if (!fit) return null;
  const floor = fit.mode === 'lowerThird' ? READABLE_TEXT_PX.lowerThird : READABLE_TEXT_PX.fullscreen;
  if (fit.textPx >= floor) return null;
  /* The fit rounds its scale to three places, hence the tolerance: without it a
     theme sitting exactly on the floor could be reported as the fit's doing. */
  const basePx = fit.scale > 0 ? fit.textPx / fit.scale : 0;
  return {
    floor,
    basePx,
    cause: basePx > 0 && basePx < floor - 0.05 ? 'theme' : 'fit',
  };
}

/**
 * "Too small to read from the back", as both panes show it. The dock is a few
 * hundred pixels wide and the studio's canvas is scaled and can be zoomed out,
 * so neither can judge the projection by eye: the surface reports the size and
 * this quotes it. One pill, so the two panes cannot drift apart in wording,
 * number formatting or threshold — and the floor comes from the mode the
 * surface itself reported, so the pane cannot ask about a different one.
 */
export function ReadabilityPill({ fit }: { fit: VerseFit | null }) {
  const { t, locale } = useI18n();
  const warning = readabilityWarning(fit);
  if (!fit || !warning) return null;
  const detail = t(
    warning.cause === 'theme' ? 'theme.previewTooSmallTheme' : 'theme.previewTooSmallDetail',
    {
      px: formatNumber(fit.textPx, locale, 1),
      floor: formatNumber(warning.floor, locale),
    },
  );

  return (
    <span className="pv-hud-pill-warn" data-cause={warning.cause}>
      {/* The tooltip sits on the visible text, which is hidden from the
          accessibility tree: Chrome turns a title into the element's accessible
          description, and on the pill itself it would speak the whole sentence
          a second time over the hidden copy below. aria-hidden does not touch
          the tooltip, so a pointer still gets it. */}
      <span aria-hidden="true" title={detail}>
        {t('theme.previewTooSmall', { px: formatNumber(fit.textPx, locale) })}
      </span>
      <span className="pv-hud-pill-warn-sr">{detail}</span>
    </span>
  );
}
