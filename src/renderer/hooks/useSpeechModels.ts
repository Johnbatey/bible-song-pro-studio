import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalModelChoice, TranscriptionStatus } from '../types';

/**
 * The on-device speech models, as one list with one download flow.
 *
 * The Live dock's engine row, the Live Scripture settings pane and the
 * Preferences AI tab all offer the same recognisers, and they used to offer
 * different ones: the transformer catalogue only, so Parakeet — a second
 * runtime with its own 640 MB fetch — could be reached from none of them. A
 * user could not choose the engine that measures best on real speech.
 *
 * So the list, the download (with its cancel) and the pick live here, once.
 */

/** The catalogue key of the Parakeet entry; the other engines have their own. */

export interface DownloadState {
  phase: 'idle' | 'checking' | 'downloading' | 'unpacking' | 'done' | 'cancelled' | 'error';
  received: number;
  total: number;
  error: string;
}

const IDLE_DOWNLOAD: DownloadState = { phase: 'idle', received: 0, total: 0, error: '' };

export function useSpeechModels() {
  const [status, setStatus] = useState<TranscriptionStatus | null>(null);
  const [download, setDownload] = useState<DownloadState>(IDLE_DOWNLOAD);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  /** A plain-words line for the operator: a broken download, a missing model. */
  const [notice, setNotice] = useState('');
  const pollRef = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    const next = await window.BSP?.ai?.status?.().catch(() => null);
    if (!next) return null;
    setStatus(next as TranscriptionStatus);
    if (next.parakeetDownload) {
      setDownload({
        phase: next.parakeetDownload.phase as DownloadState['phase'],
        received: next.parakeetDownload.received || 0,
        total: next.parakeetDownload.total || 0,
        error: next.parakeetDownload.error || '',
      });
    }
    return next as TranscriptionStatus;
  }, []);

  useEffect(() => {
    refresh();
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [refresh]);

  /* Everything an operator can pick, whichever runtime runs it. */
  const models: LocalModelChoice[] = status?.catalogue?.length
    ? status.catalogue
    : (status?.engines?.onnx?.models || []);

  const activeKey = status?.activeEngine === 'parakeet'
    ? (models.find((model) => model.engine === 'parakeet')?.key || 'parakeet-tdt-0.6b-v3')
    : (status?.engines?.onnx?.modelKey || 'moonshine-base');

  const progressPct = download.total > 0
    ? Math.min(100, Math.round((download.received / download.total) * 100))
    : 0;

  /**
   * Fetch the chosen model. Parakeet is asked about once — it is 465 MB down
   * and 640 MB on disk — and then reports real progress, which the caller
   * draws. Interpreted here so the two screens cannot drift apart.
   */
  const downloadModel = useCallback(async (model: LocalModelChoice): Promise<{ ok: boolean; error?: string }> => {
    if (busyKey) return { ok: false, error: 'A download is already running.' };
    setNotice('');
    /* Already on disk: this button is "load it now", not "download it again". */
    if (model.downloaded) {
      setBusyKey(model.key);
      try {
        const warm = await window.BSP?.ai?.warmup?.({ engine: model.engine === 'parakeet' ? 'parakeet' : 'onnx' }).catch((err) => ({ ok: false, error: String(err) }));
        await refresh();
        if (!warm?.ok) {
          const error = warm?.error || 'The model could not be loaded.';
          setNotice(error);
          return { ok: false, error };
        }
        return { ok: true };
      } finally {
        setBusyKey(null);
      }
    }
    if (model.engine === 'parakeet') {
      const accepted = window.confirm(
        'Download Parakeet TDT 0.6B v3?\n\n'
        + 'About 465 MB to download and 640 MB on disk. Downloaded once, then it runs fully offline.\n\n'
        + 'Licence: CC-BY-4.0 (NVIDIA).',
      );
      if (!accepted) return { ok: false, error: 'cancelled' };
    }
    setBusyKey(model.key);
    const poll = window.setInterval(() => { void refresh(); }, 700);
    pollRef.current = poll;
    try {
      const result = model.engine === 'parakeet'
        ? await window.BSP?.ai?.downloadParakeet?.().catch((err) => ({ ok: false, error: String(err) }))
        : await window.BSP?.ai?.warmup?.({ engine: 'onnx' }).catch((err) => ({ ok: false, error: String(err) }));
      await refresh();
      if (result?.ok) return { ok: true };
      if (result && (result as { cancelled?: boolean }).cancelled) {
        setNotice('The download was cancelled. Nothing was kept.');
        return { ok: false, error: 'cancelled' };
      }
      const error = result?.error || 'The model could not be downloaded.';
      setNotice(error);
      return { ok: false, error };
    } finally {
      window.clearInterval(poll);
      pollRef.current = null;
      setBusyKey(null);
      await refresh();
    }
  }, [busyKey, refresh]);

  /** Stop a Parakeet fetch where it is. The archive and any half folder go. */
  const cancelDownload = useCallback(async () => {
    const result = await window.BSP?.ai?.cancelParakeetDownload?.().catch(() => null);
    await refresh();
    if (result && result.ok === false && result.error) setNotice(result.error);
    return result;
  }, [refresh]);

  /**
   * Choose a model, in the app and in the settings file.
   *
   * The choice is saved only when the engine can actually run: a saved
   * Parakeet whose folder is gone would be a pick the app cannot honour, and
   * the operator is told why here rather than at the next service.
   */
  const selectModel = useCallback(async (model: LocalModelChoice): Promise<{ ok: boolean; error?: string }> => {
    setNotice('');
    if (model.engine === 'parakeet') {
      const result = await window.BSP?.ai?.setEngine?.('parakeet').catch(() => null);
      if (!result?.ok) {
        const error = result?.error || 'Parakeet could not be selected.';
        setNotice(error);
        await refresh();
        return { ok: false, error };
      }
      await window.BSP?.settings?.set?.({ sttEngine: 'local', sttLocalEngine: 'parakeet' }).catch(() => null);
      await refresh();
      return { ok: true };
    }
    await window.BSP?.ai?.setEngine?.('onnx').catch(() => null);
    await window.BSP?.ai?.setLocalModel?.(model.key).catch(() => null);
    await window.BSP?.settings?.set?.({ sttLocalModel: model.key, sttLocalEngine: 'onnx' }).catch(() => null);
    await refresh();
    return { ok: true };
  }, [refresh]);

  return {
    status,
    models,
    activeKey,
    download,
    progressPct,
    busyKey,
    notice,
    setNotice,
    refresh,
    downloadModel,
    cancelDownload,
    selectModel,
    /** The engine that is open now, and the folder it came from. */
    loaded: status?.loaded || null,
    /** The operator's pick when it could not run, in the service's own words. */
    fallback: status?.lastFallback || null,
  };
}
