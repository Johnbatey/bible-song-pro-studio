/* =========================================================================
   useBibleSyncBridge — a dock move asked for in another window, delivered here
   -------------------------------------------------------------------------
   The other half of utils/bible-sync. Main hands the request to every window
   but the one that sent it, and this dispatches it as the panel's own event,
   so BiblePanel's listener is all that moves. Mounted by both entry points —
   the operator window and a popped-out dock — because either can be the one
   showing the panel.
   ========================================================================= */
import { useEffect } from 'react';
import { BIBLE_SYNC_EVENT, type BibleDockSync } from '../utils/bible-sync';

export function useBibleSyncBridge() {
  useEffect(() => {
    const off = window.BSP?.bible?.onSync?.((detail: BibleDockSync) => {
      if (!detail?.book || !detail?.chapter) return;
      window.dispatchEvent(new CustomEvent(BIBLE_SYNC_EVENT, { detail }));
    });
    return () => off?.();
  }, []);
}
