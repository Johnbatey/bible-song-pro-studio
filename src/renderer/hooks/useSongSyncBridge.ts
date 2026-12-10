/* =========================================================================
   useSongSyncBridge — a song move asked for in another window, delivered here
   -------------------------------------------------------------------------
   The other half of utils/song-sync. Main hands the request to every window
   but the one that sent it, and this dispatches it as the Songs panel's own
   event, so SongsPanel's listener is all that moves. Mounted by both entry
   points — the operator window and a popped-out dock — because either can be
   the one showing the panel.
   ========================================================================= */
import { useEffect } from 'react';
import { SONG_SYNC_EVENT, namesSong, type SongDockSync } from '../utils/song-sync';

export function useSongSyncBridge() {
  useEffect(() => {
    const off = window.BSP?.dock?.onSongSync?.((detail: SongDockSync) => {
      if (!namesSong(detail)) return;
      window.dispatchEvent(new CustomEvent(SONG_SYNC_EVENT, { detail }));
    });
    return () => off?.();
  }, []);
}
