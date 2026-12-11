import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../../../i18n/useI18n';
import { ModalShell } from '../modal/ModalShell';

export interface WorkspacePromptRequest {
  title: string;
  /** The sentence under the title. One line — this is not a place to explain. */
  hint?: string;
  initialValue: string;
  confirmLabel: string;
  onConfirm: (name: string) => void;
}

interface WorkspaceNameDialogProps {
  request: WorkspacePromptRequest | null;
  onClose: () => void;
}

/**
 * The name box for saving, forking and renaming an arrangement.
 *
 * Electron's renderer has no `window.prompt` — it is one of the APIs Chromium
 * ships and Electron removes — so anything that needs a string from the
 * operator has to draw its own. That is no loss: a native prompt could not
 * have shown the placeholder, disabled Save on an empty name, or matched the
 * app at all.
 */
export function WorkspaceNameDialog({ request, onClose }: WorkspaceNameDialogProps) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();

  useEffect(() => {
    if (!request) return;
    setValue(request.initialValue);
    /* Focused and selected, so the common case — accept the suggestion, or type
       straight over it — is zero clicks either way. */
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 40);
    return () => window.clearTimeout(timer);
  }, [request]);

  if (!request) return null;

  const trimmed = value.trim();
  const canConfirm = trimmed.length > 0;

  const confirm = () => {
    if (!canConfirm) return;
    request.onConfirm(trimmed);
    onClose();
  };

  return (
    <ModalShell
      size="sm"
      title={request.title}
      subtitle={request.hint}
      onClose={onClose}
      autoFocus={false}
      footer={
        <>
          <button type="button" className="bsp-modal__btn bsp-modal__btn--secondary" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="bsp-modal__btn bsp-modal__btn--primary"
            disabled={!canConfirm}
            onClick={confirm}
          >
            {request.confirmLabel}
          </button>
        </>
      }
    >
      <div className="bsp-modal__field">
        <label className="bsp-modal__label" htmlFor={inputId}>{t('workspace.fieldLabel')}</label>
        <input
          ref={inputRef}
          id={inputId}
          className="bsp-modal__input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); confirm(); }
            if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          }}
          placeholder={t('workspace.placeholder')}
          maxLength={60}
          spellCheck={false}
        />
      </div>
    </ModalShell>
  );
}
