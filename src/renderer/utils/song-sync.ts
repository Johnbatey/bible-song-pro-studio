/* =========================================================================
   song-sync — asking the Songs panel to show a song, from any window
   -------------------------------------------------------------------------
   A Queue click takes the Songs panel with it, and it did it the way the Bible
   dock used to: with a window event, which stops at the window it is sent in.
   As soon as the Queue or the Songs dock is popped out, the panel that would
   answer lives in another window and the click went nowhere.

   So the request goes both ways, exactly as a Bible move does: dispatched here
   in case the panel is a sibling, and handed to main to relay to the other
   windows, which dispatch it locally. The panel does not care which window
   asked.
   ========================================================================= */
export type SongDockSync = {
  songId?: string;
  slideId?: string;
  linesPerSlide?: number | 'auto';
  songTitle?: string;
  text?: string;
};

export const SONG_SYNC_EVENT = 'bsp:sync-song';

/** A move is worth relaying only if it names something to find the song by. */
export function namesSong(detail: SongDockSync | null | undefined) {
  return Boolean(detail && (detail.songId || detail.songTitle || detail.text));
}

export function requestSongSync(detail: SongDockSync) {
  if (!namesSong(detail)) return;
  window.dispatchEvent(new CustomEvent(SONG_SYNC_EVENT, { detail }));
  window.BSP?.dock?.relaySongSync?.(detail);
}
