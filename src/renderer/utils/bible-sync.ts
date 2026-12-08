/* =========================================================================
   bible-sync — asking the Bible panel to move, from any window
   -------------------------------------------------------------------------
   "Show me that verse" is the Bible panel's own window event, and a window
   event only reaches the window it is dispatched in. The Live and Queue docks
   can be popped out into windows of their own, so their clicks were landing
   nowhere: the panel they were asking for lives in another window.

   Every request therefore goes both ways — dispatched here, in case the panel
   is a sibling, and relayed through main to the other windows, which dispatch
   it locally. The panel does not care which window asked.
   ========================================================================= */
export type BibleDockSync = {
  book?: string;
  chapter?: number;
  verse?: number;
  version?: string;
};

export const BIBLE_SYNC_EVENT = 'bsp:sync-bible';

export function requestBibleSync(detail: BibleDockSync) {
  if (!detail?.book || !detail?.chapter) return;
  window.dispatchEvent(new CustomEvent(BIBLE_SYNC_EVENT, { detail }));
  window.BSP?.bible?.relaySync?.(detail);
}
