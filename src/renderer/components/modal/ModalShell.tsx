/* =========================================================================
   <ModalShell> — the one shape for a centred pop-up
   -------------------------------------------------------------------------
   Every dialog in the app is the same object: a scrim, a card, a header that
   carries the title and a close button, the body, then a footer that carries
   the actions. Before this file each dialog drew its own scrim, its own
   corner radius, its own header rule and its own button sizes, so two pop-ups
   never looked like they came from the same product.

   Rules held here:
   - Escape closes, and a click on the scrim closes. A click inside does not.
   - The card grows with its content up to the viewport, then the body scrolls.
     The header and the footer never scroll away, so the close button and the
     action are always where the operator last saw them.
   - The first control inside the card takes focus when it opens, unless the
     card passes `autoFocus={false}` (the palette focuses its own input).

   Widths: sm 440 (one field), md 560 (a short list or a question), lg 720
   (a table), xl 920 (a two-column workspace). Pick by the work inside.
   ========================================================================= */
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

interface ModalShellProps {
  /** The line at the top left. One sentence, no full stop. */
  title: React.ReactNode;
  /** Optional second line: what the dialog is for, in plain words. */
  subtitle?: React.ReactNode;
  size?: ModalSize;
  /** Called by Escape, by the close button, and by a click on the scrim. */
  onClose: () => void;
  /** Right-aligned actions. Use `.bsp-modal__btn` classes on the buttons. */
  footer?: React.ReactNode;
  children: React.ReactNode;
  /** A note that sits at the far left of the footer, above the actions. */
  footerNote?: React.ReactNode;
  /** Set false when the caller draws its own close affordance in the header. */
  showClose?: boolean;
  /** Set false when the body holds its own autofocused control. */
  autoFocus?: boolean;
  /** Extra class on the card, for the rare dialog with a fixed height. */
  className?: string;
  bodyClassName?: string;
  bodyStyle?: React.CSSProperties;
  /** Extra scrim class, for a dialog that must stack above another one. */
  scrimClassName?: string;
  /** Fixed card height, in px. Leave unset to size from the content. */
  height?: number;
  /** Extra attributes on the card, for a script that has to find this dialog. */
  cardProps?: React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>;
}

export function ModalShell({
  title,
  subtitle,
  size = 'md',
  onClose,
  footer,
  children,
  footerNote,
  showClose = true,
  autoFocus = true,
  className,
  bodyClassName,
  bodyStyle,
  scrimClassName,
  height,
  cardProps,
}: ModalShellProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  /* Escape closes. Registered on the window so it works before the pointer
     has entered the card, which is the state the dialog opens in. */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  /* Focus the first thing the operator can type in, else the first control.
     Without this, Enter goes to the console behind the scrim. */
  useEffect(() => {
    if (!autoFocus) return;
    const card = cardRef.current;
    if (!card) return;
    const target =
      card.querySelector<HTMLElement>('input:not([type="hidden"]), textarea, select') ??
      card.querySelector<HTMLElement>('button, [tabindex]:not([tabindex="-1"])');
    target?.focus();
  }, [autoFocus]);

  return createPortal(
    <div
      className={`bsp-modal-scrim ${scrimClassName ?? ''}`.trim()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={cardRef}
        {...cardProps}
        className={`bsp-modal bsp-modal--${size} ${className ?? ''}`.trim()}
        style={height ? { height } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="bsp-modal__head">
          <div className="bsp-modal__heading">
            <div className="bsp-modal__title" id={titleId}>{title}</div>
            {subtitle ? <div className="bsp-modal__sub">{subtitle}</div> : null}
          </div>
          {showClose && (
            <button
              type="button"
              className="bsp-modal__close"
              onClick={onClose}
              aria-label="Close"
              title="Close"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <path d="M3 3l10 10M13 3L3 13" />
              </svg>
            </button>
          )}
        </div>

        <div className={`bsp-modal__body ${bodyClassName ?? ''}`.trim()} style={bodyStyle}>
          {children}
        </div>

        {footer !== undefined && (
          <div className="bsp-modal__foot">
            {footerNote ? <div className="bsp-modal__note">{footerNote}</div> : null}
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
