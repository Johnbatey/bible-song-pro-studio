import { describe, it, expect, vi, beforeEach } from 'vitest';
import { importSlideVideo } from '../../src/renderer/utils/import-slide-video';
import type { MediaItem } from '../../src/renderer/types';

const clip = { name: 'loop.mp4', type: 'video/mp4' } as unknown as File;
const still = { name: 'x.png', type: 'image/png' } as unknown as File;

function item(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'm1',
    name: 'loop',
    type: 'video',
    size: 12,
    addedAt: 1,
    url: '/media/m1',
    sourcePath: '/vault/loop.mp4',
    ...overrides,
  };
}

function installBsp(overrides: { items?: MediaItem[]; importResult?: unknown } = {}) {
  const importFn = vi.fn(async () => overrides.importResult ?? { ok: true, items: [item()], errors: [] });
  const list = vi.fn(async () => ({ ok: true, items: overrides.items ?? [], folders: [] }));
  (window as any).BSP = { media: { pathForFile: () => '/vault/loop.mp4', list, import: importFn } };
  return { importFn, list };
}

describe('importSlideVideo', () => {
  beforeEach(() => {
    (window as any).BSP = undefined;
  });

  /* The library refuses a second entry for the same file, so the editor has to
     take the entry it already has — otherwise a clip imported in the Media
     panel can never become a slide background. */
  it('reuses the entry the library already holds instead of importing again', async () => {
    const { importFn } = installBsp({ items: [item()] });
    await expect(importSlideVideo(clip)).resolves.toEqual({ url: '/media/m1' });
    expect(importFn).not.toHaveBeenCalled();
  });

  it('imports a file the library does not have yet', async () => {
    const { importFn } = installBsp({ items: [] });
    await expect(importSlideVideo(clip)).resolves.toEqual({ url: '/media/m1' });
    expect(importFn).toHaveBeenCalledWith(['/vault/loop.mp4']);
  });

  /* A path this window and the library spell differently (a symlinked folder, a
     differently cased drive) still names one file: the refusal is answered by
     the name it was filed under. */
  it('answers with the existing entry when a refusal says it is already in the library', async () => {
    const existing = item({ id: 'm9', url: '/media/m9', sourcePath: '/other/loop.mp4' });
    installBsp({ items: [], importResult: { ok: false, items: [], errors: ['loop.mp4: already in the library'] } });
    const list = vi.fn()
      .mockResolvedValueOnce({ ok: true, items: [], folders: [] })
      .mockResolvedValue({ ok: true, items: [existing], folders: [] });
    (window as any).BSP.media.list = list;
    await expect(importSlideVideo(clip)).resolves.toEqual({ url: '/media/m9' });
  });

  it('reports the refusal when the file really cannot be filed', async () => {
    installBsp({ importResult: { ok: false, items: [], errors: ['loop.mp4: unsupported type'] } });
    await expect(importSlideVideo(clip)).resolves.toEqual({ error: 'loop.mp4: unsupported type' });
  });

  it('does not touch the library for something that is not a video', async () => {
    const { importFn } = installBsp();
    await expect(importSlideVideo(still)).resolves.toEqual({ error: 'That is not a video.' });
    expect(importFn).not.toHaveBeenCalled();
  });
});
