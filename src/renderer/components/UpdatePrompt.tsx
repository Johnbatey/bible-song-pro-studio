import { useSyncExternalStore, type CSSProperties } from 'react';
import type { UpdateCheckResult, UpdateStatusEvent } from '../types';
import { useI18n } from '../../i18n/useI18n';

/** Where the download has got to, as the main process reports it. */
export type UpdatePhase = 'idle' | 'downloading' | 'downloaded' | 'error';

interface UpdateState {
  info: UpdateCheckResult | null;
  phase: UpdatePhase;
  percent: number | null;
  error: string | null;
  busy: boolean;
  checking: boolean;
}

export interface UpdateFlow extends UpdateState {
  check: () => Promise<UpdateCheckResult | null>;
  download: () => Promise<void>;
  install: () => Promise<void>;
}

const INITIAL_STATE: UpdateState = {
  info: null,
  phase: 'idle',
  percent: null,
  error: null,
  busy: false,
  checking: false,
};

/* One store for the whole window. The banner and the Settings check both read
   it, so neither can offer a download the other has already started, and the
   progress one of them is showing is the progress the other sees. */
let state: UpdateState = INITIAL_STATE;
const listeners = new Set<() => void>();
let subscribedToStatus = false;
let inFlightCheck: Promise<UpdateCheckResult | null> | null = null;

function publish(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function applyStatus(status: UpdateStatusEvent) {
  if (!status) return;
  if (status.state === 'downloading') {
    publish({ phase: 'downloading', percent: typeof status.percent === 'number' ? status.percent : null });
  } else if (status.state === 'downloaded') {
    publish({ phase: 'downloaded', percent: 100 });
  } else if (status.state === 'error') {
    publish({ phase: 'error', error: status.message || 'Update failed' });
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  /* The main process streams progress whether or not anyone is listening, so
     the event subscription is made once, on the first consumer. */
  if (!subscribedToStatus) {
    const onStatus = window.BSP?.updates?.onStatus;
    if (onStatus) {
      subscribedToStatus = true;
      onStatus(applyStatus);
    }
  }
  return () => { listeners.delete(listener); };
}

const getSnapshot = () => state;

async function checkForUpdates(): Promise<UpdateCheckResult | null> {
  const api = window.BSP?.updates;
  if (!api?.check) return null;
  /* The banner's startup check and a Settings click in the same second are one
     question, not two trips to GitHub. */
  if (inFlightCheck) return inFlightCheck;

  publish({ checking: true, error: null });
  inFlightCheck = (async () => {
    try {
      const res = await api.check();
      /* Read before publishing: a new version in the feed means the file on
         disk is the wrong one, so "ready to install" no longer stands. */
      const differentVersion = Boolean(res?.latestVersion) && res?.latestVersion !== state.info?.latestVersion;
      publish({ info: res, error: res?.ok ? null : res?.error || 'Update check failed' });
      /* A finished download outlives a re-check; a check never interrupts a
         download that is running. */
      if ((!res?.updateAvailable || differentVersion) && state.phase !== 'downloading') {
        publish({ phase: 'idle', percent: null });
      }
      return res;
    } catch (err: any) {
      publish({ error: err?.message || String(err) });
      return null;
    } finally {
      publish({ checking: false });
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}

async function downloadUpdate() {
  const api = window.BSP?.updates;
  if (!api?.download) return;
  /* Two surfaces, one download: the second click is a no-op while the first is
     still running or has already finished. */
  if (state.busy || state.phase === 'downloading') return;

  publish({ busy: true, error: null, phase: 'downloading', percent: 0 });
  try {
    const res = await api.download();
    if (res?.ok) publish({ phase: 'downloaded', percent: 100 });
    else publish({ phase: 'error', error: res?.error || 'Update failed' });
  } catch (err: any) {
    publish({ phase: 'error', error: err?.message || String(err) });
  } finally {
    publish({ busy: false });
  }
}

async function installUpdate() {
  const api = window.BSP?.updates;
  if (!api?.install) return;
  publish({ busy: true });
  try {
    const res = await api.install();
    if (!res?.ok) publish({ phase: 'error', error: res?.error || 'Could not start the installer' });
  } catch (err: any) {
    publish({ phase: 'error', error: err?.message || String(err) });
  } finally {
    publish({ busy: false });
  }
}

export function useUpdateFlow(): UpdateFlow {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { ...snapshot, check: checkForUpdates, download: downloadUpdate, install: installUpdate };
}

/**
 * Release bodies are GitHub-flavoured Markdown. The notes this project writes
 * use headings, `-` bullets and section lines ending in a colon, so those are
 * what this renders rather than pulling in a Markdown parser for four
 * characters of syntax.
 */
export function ReleaseNotes({ notes, style }: { notes?: string; style?: CSSProperties }) {
  const lines = String(notes || '').replace(/\r\n?/g, '\n').split('\n');
  if (!lines.some((line) => line.trim())) {
    return <div style={{ ...styles.notes, ...style }}>—</div>;
  }
  return (
    <div style={{ ...styles.notes, ...style }}>
      {lines.map((raw, index) => {
        const line = raw.trim();
        if (!line) return <div key={index} style={{ height: 8 }} />;
        if (/^#{1,6}\s/.test(line)) {
          return <div key={index} style={styles.notesHeading}>{line.replace(/^#{1,6}\s+/, '')}</div>;
        }
        if (/^[-*•]\s+/.test(line)) {
          return (
            <div key={index} style={styles.notesBullet}>
              <span aria-hidden style={styles.notesDot}>•</span>
              <span>{line.replace(/^[-*•]\s+/, '')}</span>
            </div>
          );
        }
        if (line.endsWith(':')) {
          return <div key={index} style={styles.notesHeading}>{line}</div>;
        }
        return <div key={index} style={styles.notesLine}>{line}</div>;
      })}
    </div>
  );
}

export function UpdateProgress({ flow }: { flow: UpdateFlow }) {
  const { t } = useI18n();
  if (flow.phase === 'error') {
    return (
      <div style={{ ...styles.progressText, color: '#fca5a5' }}>
        {t('update.failed', { error: flow.error || '' })}
      </div>
    );
  }
  if (flow.phase !== 'downloading' && flow.phase !== 'downloaded') return null;

  return (
    <div style={styles.progressWrap}>
      <div style={styles.progressTrack}>
        <div
          style={{
            ...styles.progressFill,
            width: `${Math.max(0, Math.min(100, flow.percent ?? 0))}%`,
          }}
        />
      </div>
      <div style={styles.progressText}>
        {flow.phase === 'downloading'
          ? (flow.percent == null
            ? t('update.preparing')
            : t('update.downloading', { percent: Math.round(flow.percent) }))
          : t('update.downloadReady')}
      </div>
    </div>
  );
}

export function UpdateActions({ flow, onClose }: { flow: UpdateFlow; onClose?: () => void }) {
  const { t } = useI18n();
  const manual = flow.info?.installMode === 'manual';
  const releaseUrl = flow.info?.releaseUrl;

  return (
    <div style={styles.actionWrap}>
      <div style={styles.actionRow}>
        {flow.phase === 'downloaded' ? (
          <button style={styles.primaryBtn} onClick={flow.install} disabled={flow.busy}>
            {manual ? t('update.openInstaller') : t('update.restartInstall')}
          </button>
        ) : (
          <button
            style={styles.primaryBtn}
            onClick={flow.download}
            disabled={flow.busy || flow.phase === 'downloading'}
          >
            {t('update.download')}
          </button>
        )}
        {releaseUrl && (
          <button
            style={styles.secondaryBtn}
            onClick={() => { void window.BSP?.openExternal?.(releaseUrl); }}
          >
            {t('update.releasePage')}
          </button>
        )}
        {onClose && (
          <button style={styles.secondaryBtn} onClick={onClose}>
            {t('update.later')}
          </button>
        )}
      </div>
      {manual && <div style={styles.hint}>{t('update.manualHint')}</div>}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  notes: {
    fontSize: 12.5,
    lineHeight: 1.7,
    color: 'var(--text-primary, #e2e8f0)',
    overflowY: 'auto',
    paddingRight: 6,
  },
  notesHeading: {
    fontSize: 13,
    fontWeight: 800,
    marginTop: 4,
    letterSpacing: '-0.01em',
  },
  notesLine: {
    color: 'var(--text-secondary, #94a3b8)',
  },
  notesBullet: {
    display: 'flex',
    gap: 8,
    color: 'var(--text-secondary, #94a3b8)',
    paddingLeft: 2,
  },
  notesDot: {
    color: '#FF5500',
    flexShrink: 0,
  },
  progressWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    background: 'rgba(255, 255, 255, 0.12)',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
    transition: 'width 0.2s linear',
  },
  progressText: {
    fontSize: 11.5,
    color: 'var(--text-secondary, #94a3b8)',
  },
  actionWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  actionRow: {
    display: 'flex',
    gap: 8,
    flexWrap: 'wrap',
  },
  primaryBtn: {
    background: '#FF5500',
    color: '#ffffff',
    border: 'none',
    borderRadius: 6,
    padding: '7px 16px',
    fontSize: 12.5,
    fontWeight: 700,
    cursor: 'pointer',
    fontFamily: 'var(--font-ui)',
  },
  secondaryBtn: {
    background: 'transparent',
    color: 'var(--text-secondary, #94a3b8)',
    border: '1px solid var(--settings-line, rgba(255,255,255,0.14))',
    borderRadius: 6,
    padding: '7px 14px',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'var(--font-ui)',
  },
  hint: {
    fontSize: 11.5,
    lineHeight: 1.5,
    color: 'var(--text-dim, #64748b)',
  },
};
