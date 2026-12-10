/* =========================================================================
   import-slide-video — a clip becomes a slide background, once
   -------------------------------------------------------------------------
   The library refuses to hold the same file twice: one entry per file keeps
   relink, remove and "is this on air" unambiguous. That refusal used to surface
   in the editor as a dead end — pick a clip the Media panel already imported and
   the editor answered "already in the library" and set no background. That is
   most clips, because the operator imports media first and styles slides after.

   So a refusal that says the library already has this file is not a failure: the
   existing entry is the answer, and it is what the background should point at.
   ========================================================================= */
import { refreshMediaLibrary } from '../hooks/useMediaLibrary';
import type { MediaItem } from '../types';

export type SlideVideoImport = { url: string } | { error: string };

/* The same file can be spelled two ways — a trailing slash, a backslash on
   Windows — without being two files. */
const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');

function findByPath(items: MediaItem[] | undefined, filePath: string): MediaItem | null {
  if (!items) return null;
  const wanted = norm(filePath);
  return items.find((item) => item.sourcePath && norm(item.sourcePath) === wanted) || null;
}

export async function importSlideVideo(file: File): Promise<SlideVideoImport> {
  if (!file || !file.type.startsWith('video/')) return { error: 'That is not a video.' };

  const filePath = window.BSP?.media?.pathForFile?.(file) || '';
  if (!filePath) {
    return { error: 'Could not read that file. Choose it from a folder on this computer.' };
  }

  const known = await window.BSP.media.list().catch(() => null);
  const already = findByPath(known?.items, filePath);
  if (already) return { url: already.url };

  const result = await window.BSP.media.import([filePath]).catch(() => null);
  const item = result?.ok ? result.items?.[0] : null;
  if (item) {
    void refreshMediaLibrary();
    return { url: item.url };
  }

  /* A path this window and the library disagree on — a symlinked folder, a
     differently cased drive — still names one file, so a refusal that says it is
     already here is answered by the name it was filed under. */
  if (/already in the library/i.test((result?.errors || []).join(' '))) {
    const fresh = await window.BSP.media.list().catch(() => null);
    const matching = findByPath(fresh?.items, filePath)
      || (fresh?.items || []).find((candidate) => candidate.name === file.name.replace(/\.[^.]+$/, ''));
    if (matching) return { url: matching.url };
  }

  return { error: result?.errors?.[0] || 'Could not import that video.' };
}
