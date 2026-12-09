/* =========================================================================
   useStoreSync — keep the operator window and popped-out docks on one store
   -------------------------------------------------------------------------
   Each BrowserWindow has its own Zustand instance. Persist already shares the
   library on disk; this hop carries the live slice (what is on Program, the
   theme being edited, the verse just taken) so a Bible panel in its own
   window can still drive the Output dock and OBS.
   ========================================================================= */
import { useEffect } from 'react';
import { useAppStore } from '../stores/appStore';
import { sanitizeForIpc } from '../utils/sanitize-ipc';

let applyingRemote = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function takeSnapshot() {
  const state = useAppStore.getState();
  return {
    scenes: state.scenes,
    presentationDecks: state.presentationDecks,
    songs: state.songs,
    /* The service queue is running state, like the scene on Program: a popped
       out Queue used to start empty and every drop stayed in that window. */
    queue: state.queue,
    themes: state.themes,
    activeTheme: state.activeTheme,
    verseHistory: state.verseHistory,
    currentBibleVersion: state.currentBibleVersion,
    showStandbyBrand: state.showStandbyBrand,
    logoActive: state.logoActive,
    songLinesPerSlide: state.songLinesPerSlide,
    display: state.display,
    liveScripture: state.liveScripture,
    transcription: state.transcription,
    activeAlert: state.activeAlert,
    uiThemeMode: state.uiThemeMode,
    /* Read by the panels themselves, so a popped-out dock that loses them
       behaves like a default install: the FX settings a Songs or Bible dock
       projects with, the double-click preference, and the UI language and
       font its own chrome is drawn in. */
    fxSettings: state.fxSettings,
    slideFxSettings: state.slideFxSettings,
    doubleClickToGoLive: state.doubleClickToGoLive,
    uiLocale: state.uiLocale,
    typingFont: state.typingFont,
    isWorkspaceLocked: state.isWorkspaceLocked,
  };
}

function applySnapshot(snapshot: ReturnType<typeof takeSnapshot>) {
  applyingRemote = true;
  useAppStore.setState({
    scenes: snapshot.scenes,
    presentationDecks: snapshot.presentationDecks,
    songs: snapshot.songs,
    queue: snapshot.queue,
    themes: snapshot.themes,
    activeTheme: snapshot.activeTheme,
    verseHistory: snapshot.verseHistory,
    currentBibleVersion: snapshot.currentBibleVersion,
    showStandbyBrand: snapshot.showStandbyBrand,
    logoActive: snapshot.logoActive,
    songLinesPerSlide: snapshot.songLinesPerSlide,
    display: snapshot.display,
    liveScripture: snapshot.liveScripture,
    transcription: snapshot.transcription,
    activeAlert: snapshot.activeAlert,
    uiThemeMode: snapshot.uiThemeMode,
    ...(snapshot.fxSettings !== undefined ? { fxSettings: snapshot.fxSettings } : {}),
    ...(snapshot.slideFxSettings !== undefined ? { slideFxSettings: snapshot.slideFxSettings } : {}),
    ...(snapshot.doubleClickToGoLive !== undefined ? { doubleClickToGoLive: snapshot.doubleClickToGoLive } : {}),
    ...(snapshot.uiLocale !== undefined ? { uiLocale: snapshot.uiLocale } : {}),
    ...(snapshot.typingFont !== undefined ? { typingFont: snapshot.typingFont } : {}),
    ...(snapshot.isWorkspaceLocked !== undefined ? { isWorkspaceLocked: snapshot.isWorkspaceLocked } : {}),
  });
  applyingRemote = false;
}

function flush() {
  if (applyingRemote) return;
  window.BSP?.store?.broadcast?.(sanitizeForIpc(takeSnapshot()));
}

export function useStoreSync() {
  useEffect(() => {
    if (!window.BSP?.store?.broadcast) return;

    const unsubStore = useAppStore.subscribe(() => {
      if (applyingRemote) return;
      window.clearTimeout(timer);
      timer = setTimeout(flush, 40);
    });

    const unsubRemote = window.BSP.store.onRemote?.((snapshot) => {
      if (!snapshot) return;
      applySnapshot(snapshot);
    });

    const unsubRequest = window.BSP.store.onSyncRequest?.(() => {
      window.clearTimeout(timer);
      flush();
    });

    /* A change made just before this window closes — a queue cleared, a song
       chosen — waited on the 40ms debounce and went with the renderer, so the
       operator window never heard it. The pending change is pushed on the way
       out. */
    const flushOnLeave = () => {
      window.clearTimeout(timer);
      flush();
    };
    window.addEventListener('beforeunload', flushOnLeave);
    window.addEventListener('pagehide', flushOnLeave);

    window.BSP.store.requestSync?.();

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeunload', flushOnLeave);
      window.removeEventListener('pagehide', flushOnLeave);
      unsubStore();
      unsubRemote?.();
      unsubRequest?.();
    };
  }, []);
}
