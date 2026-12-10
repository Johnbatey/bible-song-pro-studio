import { useState, useEffect } from 'react';
import { useI18n } from '../../i18n/useI18n';
import { ReleaseNotes, UpdateActions, UpdateProgress, useUpdateFlow } from './UpdatePrompt';

/* This console runs for a whole service, and sometimes a whole conference, so
   one check at startup would miss a release published while it is open. Two
   hours is well inside GitHub's unauthenticated rate limit even for a church
   where several machines share one address. */
const BACKGROUND_CHECK_MS = 2 * 60 * 60 * 1000;

export function UpdateBanner() {
  const { t } = useI18n();
  const flow = useUpdateFlow();
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    // Check 3 seconds after startup so it doesn't block initial rendering
    const startup = setTimeout(() => { void flow.check(); }, 3000);
    const poll = setInterval(() => { void flow.check(); }, BACKGROUND_CHECK_MS);
    return () => {
      clearTimeout(startup);
      clearInterval(poll);
    };
    // flow.check is stable (useCallback with no deps)
  }, [flow.check]);

  const info = flow.info;
  if (!info || !info.updateAvailable) {
    return null;
  }
  /* Dismissal is per version: if the feed moves on to another release, the
     banner comes back rather than staying silent for the session. */
  if (dismissedVersion && dismissedVersion === info.latestVersion) {
    return null;
  }

  return (
    <>
      <div style={styles.banner}>
        <div style={styles.content}>
          <span style={styles.badge}>{t('update.badge')}</span>
          <span style={styles.text}>
            {t('update.text', { version: info.latestVersion || '' })}
          </span>
        </div>
        <div style={styles.actions}>
          <button style={styles.updateBtn} onClick={() => setOpen(true)}>
            {t('update.whatsNew')}
          </button>
          <button
            style={styles.closeBtn}
            onClick={() => setDismissedVersion(info.latestVersion || '')}
            title={t('update.dismiss')}
          >
            ✕
          </button>
        </div>
      </div>

      {open && (
        <div style={styles.overlay} role="dialog" aria-modal="true">
          <div style={styles.dialog}>
            <div style={styles.dialogHead}>
              <div style={styles.dialogTitle}>
                {t('update.notesTitle', { version: info.latestVersion || '' })}
              </div>
              <button style={styles.dialogClose} onClick={() => setOpen(false)} title={t('update.later')}>
                ✕
              </button>
            </div>

            <ReleaseNotes notes={info.releaseNotes} style={styles.dialogNotes} />
            <UpdateProgress flow={flow} />
            <UpdateActions flow={flow} onClose={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  banner: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
    padding: '8px 16px',
    background: 'linear-gradient(90deg, #1e1b4b 0%, #31103f 50%, #431407 100%)',
    borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
    color: '#ffffff',
    fontSize: 13,
    fontFamily: 'var(--font-ui)',
    zIndex: 9999,
  },
  content: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  badge: {
    background: '#FF5500',
    color: '#ffffff',
    fontSize: 10,
    fontWeight: 800,
    padding: '2px 8px',
    borderRadius: 10,
    letterSpacing: '0.05em',
    flexShrink: 0,
  },
  text: {
    color: '#e2e8f0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    flexShrink: 0,
  },
  updateBtn: {
    background: '#ffffff',
    color: '#0f172a',
    border: 'none',
    borderRadius: 4,
    padding: '4px 12px',
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
    fontFamily: 'var(--font-ui)',
  },
  closeBtn: {
    background: 'transparent',
    color: '#94a3b8',
    border: 'none',
    cursor: 'pointer',
    fontSize: 14,
    padding: '2px 6px',
  },
  overlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(2, 6, 23, 0.72)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10000,
  },
  dialog: {
    width: 560,
    maxWidth: 'calc(100vw - 48px)',
    maxHeight: 'calc(100vh - 80px)',
    display: 'flex',
    flexDirection: 'column',
    gap: 14,
    padding: 20,
    borderRadius: 12,
    background: 'var(--panel-bg, #14161b)',
    border: '1px solid var(--settings-line, rgba(255,255,255,0.12))',
    boxShadow: '0 24px 60px rgba(0, 0, 0, 0.55)',
    color: 'var(--text-primary, #e2e8f0)',
    fontFamily: 'var(--font-ui)',
  },
  dialogHead: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  dialogTitle: {
    fontSize: 15,
    fontWeight: 800,
    letterSpacing: '-0.01em',
  },
  dialogClose: {
    background: 'transparent',
    color: 'var(--text-dim, #64748b)',
    border: 'none',
    cursor: 'pointer',
    fontSize: 15,
    padding: '2px 6px',
  },
  dialogNotes: {
    maxHeight: '46vh',
  },
};
