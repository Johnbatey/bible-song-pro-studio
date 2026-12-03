import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { LiveScripturePanel } from '../../src/renderer/components/LiveScripturePanel';
import { useAppStore } from '../../src/renderer/stores/appStore';
import { cachedSecondaryVerse } from '../../src/renderer/utils/bible-secondary';
import type { BibleSearchResult } from '../../src/renderer/types';

const bestHit = {
  reference: 'John 3:16',
  text: 'For God so loved the world',
  version: 'KJV',
  book: 'John',
  chapter: 3,
  verse: 16,
} as unknown as BibleSearchResult;

const suggestion = {
  reference: 'John 3:17',
  text: 'For God sent not his Son into the world to condemn the world',
  version: 'KJV',
  book: 'John',
  chapter: 3,
  verse: 17,
} as unknown as BibleSearchResult;

function installBridge(search: ReturnType<typeof vi.fn>) {
  (window as unknown as { BSP: unknown }).BSP = {
    bible: {
      getVersions: async () => [],
      getChapter: async () => [],
      getBooks: async () => [],
      search,
    },
    settings: {
      get: async () => ({ ok: true, settings: { sttEngine: 'local' } }),
      onUpdated: () => () => {},
      set: async () => ({ ok: true }),
    },
    stt: {
      status: async () => ({ state: 'idle' }),
      onEvent: () => () => {},
      start: async () => ({ ok: true }),
      stop: async () => ({ ok: true }),
      sendAudio: () => {},
    },
    ai: {
      status: async () => ({ engines: {} }),
      warmup: async () => {},
    },
    lexicon: { detect: async () => null },
    session: { addEntry: async () => {} },
  };
}

/* A Dual suggestion is on screen before anyone takes it, so its comparison
   lookup finishes while it waits. Clicking it must therefore put a complete
   scene on air in one pass — the assertion below reads the projected scene
   synchronously, before any attach callback could run. */
describe('LiveScripturePanel Dual suggestion', () => {
  beforeEach(() => {
    const { display, liveScripture } = useAppStore.getState();
    useAppStore.setState({
      bibleDualVersion: true,
      bibleSecondaryVersion: 'ASV',
      display: { ...display, currentScene: null, previewScene: null, mode: 'basic' },
      liveScripture: {
        ...liveScripture,
        detectionMode: 'bible',
        bestHit,
        suggestions: [bestHit, suggestion],
      },
    });
  });

  it('projects a scene already carrying secondaryVerse on the first pass', async () => {
    const search = vi.fn(async ({ versionId, query }: { versionId: string; query: string }) => {
      if (versionId !== 'ASV') return [];
      return [{ text: `ASV ${query}`, reference: query, version: 'ASV' }];
    });
    installBridge(search);

    render(<LiveScripturePanel />);

    // The candidate is on screen, so the panel has prefetched its comparison.
    await waitFor(() => {
      expect(cachedSecondaryVerse('ASV', 'John 3:17')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /John 3:17/ }));

    const scene = useAppStore.getState().display.currentScene;
    expect(scene?.content.reference).toBe('John 3:17 (KJV)');
    expect(scene?.content.secondaryVerse).toEqual({
      text: 'ASV John 3:17',
      reference: 'John 3:17 (ASV)',
      version: 'ASV',
    });
  });
});
