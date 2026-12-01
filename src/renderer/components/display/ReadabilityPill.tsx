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
  if (!fit) return null;
  /* The floor is the output's own, not the pane's: the projection is what the
     congregation reads. */
  const floor = fit.mode === 'lowerThird' ? READABLE_TEXT_PX.lowerThird : READABLE_TEXT_PX.fullscreen;
  if (fit.textPx >= floor) return null;
  return (
    <span
      className="pv-hud-pill-warn"
      title={t('theme.previewTooSmallDetail', {
        px: formatNumber(fit.textPx, locale, 1),
        floor: formatNumber(floor, locale),
      })}
    >
      {t('theme.previewTooSmall', { px: formatNumber(fit.textPx, locale) })}
    </span>
  );
}
