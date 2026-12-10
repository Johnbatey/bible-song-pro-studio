/* =========================================================================
   useMessageSyncBridge — a message move asked for in another window
   -------------------------------------------------------------------------
   The other half of utils/message-sync. Main hands the request to every window
   but the one that sent it, and this dispatches it as the panel's own event, so
   MessagePanel's listener is all that loads it. Mounted by both entry points —
   the operator window and a popped-out dock — because either can be the one
   showing Announce.
   ========================================================================= */
import { useEffect } from 'react';
import { MESSAGE_SYNC_EVENT, namesMessage, type MessageDockSync } from '../utils/message-sync';

export function useMessageSyncBridge() {
  useEffect(() => {
    const off = window.BSP?.dock?.onMessageSync?.((detail: MessageDockSync) => {
      if (!namesMessage(detail)) return;
      window.dispatchEvent(new CustomEvent(MESSAGE_SYNC_EVENT, { detail }));
    });
    return () => off?.();
  }, []);
}
