/* =========================================================================
   <ImportConflictModal> — duplicate detection on song import
   -------------------------------------------------------------------------
   Shown when any imported songs have titles that match songs already in the
   library. Gives the operator a clear choice — skip, overwrite, or cancel —
   rather than silently dropping duplicates.
   ========================================================================= */
import type { Song } from '../types';
import { type } from '../styles/type';
import { useI18n } from '../../i18n/useI18n';
import { ModalShell } from './modal/ModalShell';

export type ConflictResolution = 'skip' | 'overwrite' | 'cancel';

export interface ImportConflict {
  /** The newly imported song. */
  incoming: Song;
  /** The matching song already in the library. */
  existing: Song;
}

interface ImportConflictModalProps {
  /** Songs that have no match — shown as a count. */
  freshCount: number;
  /** Songs that collide with existing titles. */
  conflicts: ImportConflict[];
  onResolve: (resolution: ConflictResolution) => void;
}

export function ImportConflictModal({ freshCount, conflicts, onResolve }: ImportConflictModalProps) {
  const { t } = useI18n();

  const total = freshCount + conflicts.length;

  return (
    <ModalShell
      size="md"
      title={t('import.dupTitle')}
      onClose={() => onResolve('cancel')}
      footer={
        <>
          <button type="button" className="bsp-modal__btn bsp-modal__btn--quiet" onClick={() => onResolve('cancel')}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="bsp-modal__btn bsp-modal__btn--secondary"
            onClick={() => onResolve('skip')}
            title={t('import.skipHint')}
          >
            {t('import.skipExisting')}
          </button>
          <button
            type="button"
            className="bsp-modal__btn bsp-modal__btn--primary"
            onClick={() => onResolve('overwrite')}
            title={t('import.overwriteHint')}
          >
            {t('import.overwriteExisting')}
          </button>
        </>
      }
    >
      <p style={styles.summary}>
        {t('import.dupSummary', { conflicts: conflicts.length, total })}
      </p>

      <div style={styles.listWrap}>
        {conflicts.map((c) => (
          <div key={c.existing.id} style={styles.conflictRow}>
            <span style={styles.conflictIcon} aria-hidden>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="8" cy="8" r="6.5" />
                <path d="M8 5v4" />
                <path d="M8 11h.01" />
              </svg>
            </span>
            <div style={styles.conflictInfo}>
              <span style={styles.conflictTitle}>{c.incoming.title}</span>
              {c.incoming.artist && (
                <span style={styles.conflictArtist}> · {c.incoming.artist}</span>
              )}
            </div>
          </div>
        ))}
      </div>

      {freshCount > 0 && (
        <p style={styles.freshNote}>{t('import.freshNote', { count: freshCount })}</p>
      )}
    </ModalShell>
  );
}

/* ── Inline styles for the body only; the shell draws the frame ── */
const styles: Record<string, React.CSSProperties> = {
  summary: {
    ...type.secondary,
    color: 'var(--text-secondary, rgba(255,255,255,0.7))',
    margin: 0,
    marginBottom: 12,
    lineHeight: 1.5,
  },
  listWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    maxHeight: 240,
    overflowY: 'auto',
    borderRadius: 'var(--bsp-r-field, 10px)',
    border: '1px solid var(--border-primary, rgba(255,255,255,0.1))',
    background: 'var(--bg-elevated, rgba(255,255,255,0.03))',
    padding: 4,
  },
  conflictRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 10px',
    borderRadius: 'var(--bsp-r-base, 4px)',
    background: 'transparent',
    transition: 'background 0.1s',
  },
  conflictIcon: {
    display: 'inline-flex',
    color: 'var(--tally-fault, #ff6b6b)',
    flexShrink: 0,
    opacity: 0.7,
  },
  conflictInfo: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  conflictTitle: {
    ...type.heading,
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--text-primary, #fff)',
  },
  conflictArtist: {
    ...type.caption,
    color: 'var(--text-dim, rgba(255,255,255,0.4))',
  },
  freshNote: {
    ...type.caption,
    margin: '12px 0 0',
    color: 'var(--text-dim)',
    lineHeight: 1.5,
  },
};
