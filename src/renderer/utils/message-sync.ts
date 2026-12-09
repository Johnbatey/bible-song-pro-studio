/* =========================================================================
   message-sync — asking the Announce panel to open with a message, any window
   -------------------------------------------------------------------------
   A Queue row or a crew message loads text into Announce, and it did it the
   way the Bible dock and the Songs panel used to: with a window event, which
   stops at the window it is sent in. As soon as the Announce dock is popped
   out, the panel that would answer lives in another window and the text went
   nowhere — the operator pressed "To Announce" and nothing arrived.

   So the request goes both ways, exactly as a Bible move and a song move do:
   dispatched here in case the panel is a sibling, and handed to main to relay
   to the other windows, which dispatch it locally.
   ========================================================================= */
export type MessageDockSync = {
  title?: string;
  text?: string;
  type?: string;
  alertConfig?: unknown;
};

export const MESSAGE_SYNC_EVENT = 'bsp:sync-message';

/** A move is worth relaying only if it carries text to load. */
export function namesMessage(detail: MessageDockSync | null | undefined) {
  return Boolean(detail && (detail.text || detail.title));
}

export function requestMessageSync(detail: MessageDockSync) {
  if (!namesMessage(detail)) return;
  window.dispatchEvent(new CustomEvent(MESSAGE_SYNC_EVENT, { detail }));
  window.BSP?.dock?.relayMessageSync?.(detail);
}
