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

  /* Undoing the fit gives the size the theme asked for, which is what decides
     the remedy: a Font Size already under the floor needs raising, while one
     that was above it was only brought down because the passage is long. The
     pill knows both numbers, so it names the cause it can prove instead of
     offering both remedies and leaving the operator to work out which one
     applies. The fit rounds its scale to three places, hence the tolerance. */
  const basePx = fit.scale > 0 ? fit.textPx / fit.scale : 0;
  const themeTooSmall = basePx > 0 && basePx < floor - 0.05;
  const detail = t(
    themeTooSmall ? 'theme.previewTooSmallTheme' : 'theme.previewTooSmallDetail',
    {
      px: formatNumber(fit.textPx, locale, 1),
      floor: formatNumber(floor, locale),
    },
  );

  return (
    <span className="pv-hud-pill-warn" title={detail}>
      {/* The pill is a few characters wide by design, but it is the only place
          this explanation exists: the sentence is also in the DOM, for the
          screen readers and keyboard-driven reading the tooltip never reaches. */}
      <span aria-hidden="true">
        {t('theme.previewTooSmall', { px: formatNumber(fit.textPx, locale) })}
      </span>
      <span className="pv-hud-pill-warn-sr">{detail}</span>
    </span>
  );
}
