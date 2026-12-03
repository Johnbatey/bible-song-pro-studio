import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from '../../src/renderer/stores/appStore';
import type { Scene } from '../../src/renderer/types';

function bibleScene(id: string): Scene {
  return {
    id,
    name: 'John 3:16',
    type: 'bible',
    content: {
      text: 'For God so loved the world',
      reference: 'John 3:16 (KJV)',
      version: 'KJV',
    },
  };
}

const comparison = { text: 'For God so loved the world', reference: 'John 3:16 (ASV)', version: 'ASV' };

/* Live sends a detected verse before the lookup for the comparison
   translation finishes, so the result is attached afterwards. These pin the
   two properties that make that safe: it lands on the scene that is on screen,
   and a late result for a replaced scene is dropped. */
describe('attachSecondaryVerse', () => {
  beforeEach(() => {
    const { display } = useAppStore.getState();
    useAppStore.setState({
      scenes: [],
      display: { ...display, currentScene: null, previewScene: null },
    });
  });

  it('adds the comparison translation to the scene already on screen', () => {
    useAppStore.getState().projectScene(bibleScene('live-1'), { direct: true });

    useAppStore.getState().attachSecondaryVerse('live-1', comparison);

    const scene = useAppStore.getState().display.currentScene;
    expect(scene?.content.secondaryVerse).toEqual(comparison);
    expect(useAppStore.getState().display.previewScene?.content.secondaryVerse).toEqual(comparison);
  });

  it('drops a late result for a scene that has been replaced', () => {
    const store = useAppStore.getState();
    store.projectScene(bibleScene('live-1'), { direct: true });
    store.projectScene(bibleScene('live-2'), { direct: true });

    useAppStore.getState().attachSecondaryVerse('live-1', comparison);

    const scene = useAppStore.getState().display.currentScene;
    expect(scene?.id).toBe('live-2');
    expect(scene?.content.secondaryVerse).toBeUndefined();
  });
});
