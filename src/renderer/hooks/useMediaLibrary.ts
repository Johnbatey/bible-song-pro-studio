/* =========================================================================
   useMediaLibrary — the imported media library, shared by every picker
   -------------------------------------------------------------------------
   The Media panel owned this list privately for as long as it was the only
   thing that needed it. It is not any more: the theme editor and the Songs
   panel both offer a background chosen from the library, and three components
   each holding their own copy is three answers to "what is imported" that
   drift the moment one of them imports something.

   So the list lives here, once, and a refresh reaches everyone holding it —
   import a clip in the Media panel and the picker open in the Themes panel
   already has it. Cached at module scope like useAssetBaseUrl, for the same
   reason: every pane asking separately would be a round trip each.

   The library's folders travel with the items, because the two are read from
   the same index and a sidebar that showed one without the other would be
   describing a library that does not exist.
   ========================================================================= */
import { useEffect, useState } from 'react';
import type { MediaFolder, MediaItem } from '../types';

let cached: MediaItem[] | null = null;
let cachedFolders: MediaFolder[] = [];
let inFlight: Promise<{ items: MediaItem[]; folders: MediaFolder[] }> | null = null;
const listeners = new Set<(items: MediaItem[], folders: MediaFolder[]) => void>();

async function load(): Promise<{ items: MediaItem[]; folders: MediaFolder[] }> {
  const result = await window.BSP?.media?.list().catch(() => null);
  /* A failed list is not an empty library — the library is simply unknown, and
     replacing it with [] would blank out pickers that were showing the truth a
     moment ago. Keep whatever we last knew. */
  if (!result?.ok) return { items: cached ?? [], folders: cachedFolders };
  return { items: result.items, folders: result.folders ?? [] };
}

/** Re-read the library and push it to every mounted consumer. */
export async function refreshMediaLibrary(): Promise<MediaItem[]> {
  inFlight = load();
  const { items, folders } = await inFlight;
  inFlight = null;
  cached = items;
  cachedFolders = folders;
  listeners.forEach((notify) => notify(items, folders));
  return items;
}

export function useMediaLibrary(): {
  items: MediaItem[];
  folders: MediaFolder[];
  refresh: () => Promise<MediaItem[]>;
} {
  const [items, setItems] = useState<MediaItem[]>(cached ?? []);
  const [folders, setFolders] = useState<MediaFolder[]>(cachedFolders);

  useEffect(() => {
    const notify = (nextItems: MediaItem[], nextFolders: MediaFolder[]) => {
      setItems(nextItems);
      setFolders(nextFolders);
    };
    listeners.add(notify);
    /* First mount anywhere fetches; later mounts ride the cache, and join any
       fetch already in flight rather than starting a second one. */
    if (cached === null) {
      if (inFlight) inFlight.then((next) => notify(next.items, next.folders));
      else void refreshMediaLibrary();
    }
    return () => { listeners.delete(notify); };
  }, []);

  return { items, folders, refresh: refreshMediaLibrary };
}
