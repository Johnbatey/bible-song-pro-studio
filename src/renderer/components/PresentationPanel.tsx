import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../stores/appStore';
import { SHIPPED_SLIDE_FX } from '../utils/fxDefaults';
import { SlideCanvas } from './SlideCanvas';
import { NativeSlideBoard, NATIVE_BOARD_W, slideElementsFor } from './NativeSlideBoard';
import { useDeckPreview } from '../hooks/useDeckPreview';
import { useDeckPackage } from '../hooks/useDeckPackage';
import { ensureModifierSlideParsed } from '../slide-engine/parser/presentation';
import { state as engineState } from '../slide-engine/state';
import { projectNativeSlide, projectParsedSlide } from '../utils/slide-projection';
import type { PresentationDeck, PresentationSlide, Scene, SlideBackground, SlideProjection } from '../types';
import type { ParsedSlide, SlideSizeEmu } from '../slide-engine/state';
import type { ParsedShape } from '../slide-engine/parser/slide-parser';
import { CustomDropdown } from './CustomDropdown';
import { useBarPosition, MoveBarButton } from '../hooks/useBarPosition';
import { usePptxImport } from '../hooks/usePptxImport';
import { Block, BlockButton } from './Block';
import { TallyBadge } from './TallyBadge';
import { FxAnimationPopover } from './FxAnimationPopover';
import { isFocusedDock } from './dock/dockFocus';
import { useI18n } from '../../i18n/useI18n';

/** Card-shaped view of a deck. */
interface SlideItem {
  id: string;
  title: string;
  pagesCount: number;
  bg: string;
  subtitle?: string;
}

/** Whether a card is wholly inside the dock body that scrolls it. */
function cardFullyVisible(el: HTMLElement): boolean {
  let node = el.parentElement;
  while (node) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') break;
    node = node.parentElement;
  }
  if (!node) return true;
  const card = el.getBoundingClientRect();
  const box = node.getBoundingClientRect();
  return card.top >= box.top - 1 && card.bottom <= box.bottom + 1;
}

const CARD_BACKGROUNDS = [
  'linear-gradient(135deg, #f97316 0%, #7c2d12 100%)',
  'linear-gradient(135deg, #ea580c 0%, #c2410c 100%)',
  'linear-gradient(135deg, #065f46 0%, #022c22 100%)',
  'linear-gradient(135deg, #1e3a8a 0%, #0f172a 100%)',
];

/** Thumbnail for Page 2 project slides: measures card width dynamically for 16:9 aspect fit. */
function ProjectSlideThumb({
  slide,
  slideSizeEmu,
  fallbackTitle,
  fallbackSubtitle,
  fallbackBg,
}: {
  slide: PresentationSlide | ParsedSlide;
  slideSizeEmu?: SlideSizeEmu | null;
  fallbackTitle?: string;
  fallbackSubtitle?: string;
  fallbackBg?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  /* No guessed width: the board is measured before the first paint and then
     drawn once, at the size the card actually is. Starting at a guessed 210px
     and correcting in an effect painted the slide twice — a card several
     hundred pixels wide showed a shrunken board for a frame, then every layer
     re-laid out at its real size. That double paint is the flicker on open. */
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const measure = () => {
      const w = Math.round(node.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const aspect = slideSizeEmu && slideSizeEmu.cx > 0 ? slideSizeEmu.cy / slideSizeEmu.cx : 9 / 16;
  const height = Math.max(90, Math.round(width * aspect));
  const isParsed = 'parsed' in slide && (slide as ParsedSlide).parsed;
  const isNative = !isParsed && 'body' in slide;

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: height,
        background: '#090a0f',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderBottom: '1px solid var(--block-line)',
      }}
    >
      {isParsed && width > 0 ? (
        <SlideCanvas
          slide={slide as ParsedSlide}
          slideSizeEmu={slideSizeEmu}
          width={width}
          dynamicAutofit
        />
      ) : isNative && width > 0 ? (
        /* The same board the editor draws and the display projects, shrunk to
           the card. A card that showed its own summary of the slide would go
           on disagreeing with both. */
        <NativeSlideBoard
          elements={slideElementsFor(slide as PresentationSlide)}
          background={(slide as PresentationSlide).background}
          width={width}
          boardHeight={Math.round(NATIVE_BOARD_W * aspect)}
          videoBackground="still"
        />
      ) : (
        <div
          style={{
            width: '100%',
            height: '100%',
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            background: fallbackBg || '#0C0B0B',
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 700, color: '#ffffff' }}>{fallbackTitle}</div>
          {fallbackSubtitle && (
            <div
              style={{
                fontSize: 11,
                color: 'rgba(255,255,255,0.7)',
                marginTop: 4,
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {fallbackSubtitle}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Card thumbnail: the deck's actual first slide once it scrolls into view. */
function CardThumb({ deck, fallback, caption }: { deck?: PresentationDeck; fallback: string; caption?: string }) {
  const { ref, preview } = useDeckPreview(deck);
  const [width, setWidth] = useState(0);

  /* Same rule as the project's own slides: measured before paint, drawn once. */
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const w = Math.round(node.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);

  const firstNativeSlide = deck?.slides?.[0];

  return (
    <div ref={ref} style={{ ...styles.cardThumb, background: (preview || firstNativeSlide) ? '#000' : fallback }}>
      {preview && width > 0 ? (
        <SlideCanvas
          slide={preview.slide}
          slideSizeEmu={preview.slideSizeEmu}
          width={width}
          dynamicAutofit
        />
      ) : firstNativeSlide && width > 0 ? (
        <NativeSlideBoard
          elements={slideElementsFor(firstNativeSlide)}
          background={firstNativeSlide.background}
          width={width}
          videoBackground="still"
        />
      ) : (
        <div style={styles.cardTitleOverlay}>{caption}</div>
      )}
    </div>
  );
}

export function PresentationPanel() {
  const { t } = useI18n();
  const slideLabel = (num: number) => t('pres.slideNumber', { num });
  const openSlideEditor = useAppStore((s) => s.openSlideEditor);
  const presentationDecks = useAppStore((s) => s.presentationDecks);
  const addPresentationDeck = useAppStore((s) => s.addPresentationDeck);
  const updatePresentationDeck = useAppStore((s) => s.updatePresentationDeck);
  const deletePresentationDeck = useAppStore((s) => s.deletePresentationDeck);

  const currentScene = useAppStore((s) => s.display.currentScene);
  const previewScene = useAppStore((s) => s.display.previewScene);
  const projectScene = useAppStore((s) => s.projectScene);
  const cutToScene = useAppStore((s) => s.cutToScene);
  const clearProgram = useAppStore((s) => s.clearProgram);
  const setPreviewScene = useAppStore((s) => s.setPreviewScene);
  const isStudio = useAppStore((s) => s.display.mode) === 'studio';
  /* The fallback is the shipped look, not the one it replaced: a slide that
     arrives here without settings must still cut. */
  const slideFxSettings = useAppStore((s) => s.slideFxSettings) || SHIPPED_SLIDE_FX;

  /* Page navigation state: null = Decks List (Page 1), string = Open Project View (Page 2) */
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [cardZoom, setCardZoom] = useState<number>(1.0);
  const { position: barPosition, move: moveBar } = useBarPosition('bsp_slidesBarPosition');
  const [activeMenu, setActiveMenu] = useState<{ id: string; x: number; y: number; btnRect?: DOMRect } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [deckMenuPos, setDeckMenuPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const [isFxPopoverOpen, setIsFxPopoverOpen] = useState(false);
  const fxButtonRef = useRef<HTMLButtonElement | null>(null);
  const { inputRef, pick: pickPptx, onInputChange, status, clearStatus } = usePptxImport();

  /* Auto-close floating context menu on click outside, scroll, resize or escape key */
  useEffect(() => {
    if (!activeMenu) return;
    function handleGlobalClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setActiveMenu(null);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setActiveMenu(null);
      }
    }
    function handleScrollResize() {
      setActiveMenu(null);
    }

    window.addEventListener('mousedown', handleGlobalClick);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScrollResize, true);
    window.addEventListener('resize', handleScrollResize);
    return () => {
      window.removeEventListener('mousedown', handleGlobalClick);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScrollResize, true);
      window.removeEventListener('resize', handleScrollResize);
    };
  }, [activeMenu]);

  /* Measured, not guessed. The menu is mounted hidden at the deck's own button,
     then placed against its real width and height: the old 185px estimate put
     the last row of a taller menu — a long translation pushed the labels to two
     lines — past the bottom of the window, where it could not be reached. */
  useLayoutEffect(() => {
    if (!activeMenu) {
      setDeckMenuPos(null);
      return;
    }
    const el = menuRef.current;
    if (!el) return;
    const margin = 8;
    /* One cap, used both to place the menu and to size it. */
    const maxHeight = Math.min(360, Math.round(window.innerHeight * 0.72));
    const h = Math.min(el.offsetHeight || 0, maxHeight);
    const w = el.offsetWidth || 175;
    const anchorTop = activeMenu.btnRect ? activeMenu.btnRect.top : activeMenu.y;
    const anchorBottom = activeMenu.btnRect ? activeMenu.btnRect.bottom : activeMenu.y;
    const anchorRight = activeMenu.btnRect ? activeMenu.btnRect.right : activeMenu.x;
    const spaceBelow = window.innerHeight - anchorBottom - margin;
    const spaceAbove = anchorTop - margin;
    const top = spaceBelow >= h || spaceBelow >= spaceAbove
      ? Math.max(margin, Math.min(anchorBottom + 4, window.innerHeight - h - margin))
      : Math.max(margin, anchorTop - h - 4);
    const left = Math.max(margin, Math.min(anchorRight - w, window.innerWidth - w - margin));
    setDeckMenuPos({ top, left, maxHeight });
  }, [activeMenu]);

  const selectedDeck = presentationDecks.find((d) => d.id === selectedDeckId) || null;

  /* If a deck was open on Page 2 and gets deleted externally, return to Page 1 */
  useEffect(() => {
    if (selectedDeckId && !selectedDeck) {
      setSelectedDeckId(null);
    }
  }, [selectedDeckId, selectedDeck]);

  /* Open PowerPoint package if selected deck is a .pptx file */
  const isPptxSelected = selectedDeck?.sourceType === 'pptx' && Boolean(selectedDeck.sourcePath);
  const pkg = useDeckPackage(selectedDeck, Boolean(selectedDeckId && isPptxSelected));

  const presentations: SlideItem[] = presentationDecks.map((deck, index) => ({
    id: deck.id,
    title: deck.title || t('pres.untitled'),
    pagesCount: deck.slides?.length ?? 0,
    bg: deck.slides?.[0]?.background?.type === 'color' || deck.slides?.[0]?.background?.type === 'gradient'
      ? String(deck.slides[0].background?.value || CARD_BACKGROUNDS[index % CARD_BACKGROUNDS.length])
      : CARD_BACKGROUNDS[index % CARD_BACKGROUNDS.length],
    subtitle: deck.slides?.[0]?.title || deck.slides?.[0]?.body || '',
  }));

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');

  const [renameDeckTarget, setRenameDeckTarget] = useState<{ id: string; title: string } | null>(null);
  const [renameTitleInput, setRenameTitleInput] = useState('');

  function handleCreateNew(val: string) {
    if (val === 'manual') {
      setNewProjectTitle(t('pres.newDeck'));
      setIsCreateModalOpen(true);
    } else if (val === 'import') {
      clearStatus();
      pickPptx();
    }
  }

  function handleConfirmCreateProject() {
    const title = newProjectTitle.trim() || t('pres.newDeck');
    const isDark = useAppStore.getState().uiThemeMode !== 'light';
    const bg: SlideBackground = isDark
      ? { type: 'color', value: '#ffffff' }
      : { type: 'color', value: '#0C0B0B' };
    const textColor = isDark ? '#000000' : '#ffffff';

    const newDeck: PresentationDeck = {
      id: `deck-${Date.now()}`,
      title,
      slides: [
        {
          id: `slide-${Date.now()}`,
          title: t('pres.defaultWelcome'),
          body: title,
          label: slideLabel(1),
          notes: '',
          transition: 'fade',
          durationMs: 3000,
          hidden: false,
          buildCount: 0,
          buildStep: 0,
          background: bg,
          elements: [
            {
              id: `text-${Date.now()}`,
              type: 'text',
              content: title,
              x: 10,
              y: 35,
              width: 80,
              height: 30,
              fontSize: 48,
              color: textColor,
              fontWeight: 700,
              textAlign: 'center',
            },
          ],
        },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    addPresentationDeck(newDeck);
    setIsCreateModalOpen(false);
    setSelectedDeckId(newDeck.id);
  }

  function handleEditSlide(id: string) {
    setActiveMenu(null);
    openSlideEditor(id);
  }

  function handleDeleteSlide(id: string) {
    deletePresentationDeck(id);
    setActiveMenu(null);
    if (selectedDeckId === id) setSelectedDeckId(null);
  }

  function handleDuplicateDeck(deckId: string) {
    const target = presentationDecks.find((d) => d.id === deckId);
    if (!target) return;
    const newDeck: PresentationDeck = {
      ...target,
      id: `deck-${Date.now()}`,
      title: `${target.title} ${t('pres.copySuffix')}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    addPresentationDeck(newDeck);
    setActiveMenu(null);
  }

  function handleRenameDeck(deckId: string) {
    const target = presentationDecks.find((d) => d.id === deckId);
    if (!target) return;
    setRenameDeckTarget({ id: target.id, title: target.title });
    setRenameTitleInput(target.title || '');
    setActiveMenu(null);
  }

  function handleConfirmRenameProject() {
    if (!renameDeckTarget) return;
    const newTitle = renameTitleInput.trim();
    if (newTitle) {
      updatePresentationDeck(renameDeckTarget.id, { title: newTitle, updatedAt: Date.now() });
    }
    setRenameDeckTarget(null);
  }

  function handleAddSlideToDeck() {
    if (!selectedDeck) return;
    const count = (selectedDeck.slides?.length || 0) + 1;
    const newSlide: PresentationSlide = {
      id: `slide-${Date.now()}`,
      title: slideLabel(count),
      body: t('pres.defaultSlideBody'),
      label: slideLabel(count),
      notes: '',
      transition: 'fade',
      durationMs: 3000,
      hidden: false,
      buildCount: 0,
      buildStep: 0,
    };
    const updatedDeck = {
      ...selectedDeck,
      slides: [...(selectedDeck.slides || []), newSlide],
      updatedAt: Date.now(),
    };
    updatePresentationDeck(selectedDeck.id, updatedDeck);
  }

  function getSlideParagraphCount(slide: PresentationSlide | ParsedSlide): number {
    if (!slide) return 1;
    if ('shapes' in slide || 'parsed' in slide) {
      const pSlide = slide as ParsedSlide;
      const shapes = (pSlide.shapes as ParsedShape[]) || [];
      let max = 1;
      shapes.forEach((shape) => {
        if (shape.paragraphs && shape.paragraphs.length > max) {
          max = shape.paragraphs.length;
        }
      });
      return max;
    }
    if ('body' in slide) {
      const pSlide = slide as PresentationSlide;
      if (pSlide.body) {
        const lines = pSlide.body.split('\n').filter((l) => l.trim().length > 0);
        return Math.max(1, lines.length);
      }
    }
    return 1;
  }

  /* Builds a presentation Scene for a given slide within a deck */
  function buildSlideScene(
    deck: any,
    slide: PresentationSlide | ParsedSlide,
    index: number,
    customReveal?: number
  ): { scene: Scene; text: string } {
    const sceneId = `deck-${deck.id}-slide-${index}`;
    let text = '';
    let bg: Scene['background'];
    let projection: SlideProjection;

    if ('body' in slide) {
      const pSlide = slide as PresentationSlide;
      text = pSlide.body || pSlide.title || pSlide.label || slideLabel(index + 1);
      projection = projectNativeSlide(pSlide, deck);
      if (pSlide.background) {
        const b = pSlide.background as SlideBackground;
        bg = {
          type: b.type === 'color' ? 'solid' : b.type === 'gradient' ? 'gradient' : b.type === 'image' ? 'image' : b.type === 'video' ? 'video' : 'solid',
          color: b.type === 'color' ? b.value : undefined,
          gradient: b.type === 'gradient' ? b.value : undefined,
          mediaUrl: (b.type === 'image' || b.type === 'video') ? b.value : undefined,
        };
      }
    } else if ('shapes' in slide || 'parsed' in slide) {
      const pSlide = slide as ParsedSlide;
      const shapes = (pSlide.shapes as ParsedShape[]) || [];
      const runs: string[] = [];
      shapes.forEach((shape) => {
        shape.paragraphs?.forEach((p) => {
          p?.forEach((r) => {
            if (r?.text?.trim()) runs.push(r.text.trim());
          });
        });
      });
      text = runs.join('\n') || slideLabel(index + 1);
      projection = projectParsedSlide(pSlide, pkg.slideSizeEmu);
    } else {
      text = slideLabel(index + 1);
      projection = { kind: 'native', elements: [] };
    }

    const activeReveal = customReveal !== undefined ? customReveal : (progressiveReveal ? revealStep : undefined);
    projection.revealCount = activeReveal;

    const scene: Scene = {
      id: sceneId,
      name: t('pres.sceneName', { deck: deck.title, num: index + 1 }),
      type: 'presentation',
      content: {
        text,
        slide: projection,
        slideId: String(index),
        revealCount: activeReveal,
        slides: deck.slides?.map((s: any, idx: number) => ({
          id: s.id || String(idx),
          text: s.body || s.title || s.label || slideLabel(idx + 1),
          notes: s.notes || '',
        })),
      },
      background: bg,
      transition: {
        type: slideFxSettings.transitionType,
        duration: slideFxSettings.duration,
        animateBackground: slideFxSettings.animateBackground,
      },
      animateBackground: slideFxSettings.animateBackground,
    };

    return { scene, text };
  }

  /* A card under the pointer is a card about to be taken: parse it on hover,
     not on the click, so the take that follows finds the work already done. It
     waits for the pointer to settle first — a sweep across the grid must not
     start a parse per card it crosses, which on the icon slides would be
     seconds of work for a click that never came. The engine parses each slide
     once however many callers ask, so this cannot duplicate the background
     queue's work on the same slide. */
  const prewarmTimer = useRef<number | null>(null);
  const cancelPrewarm = useCallback(() => {
    if (prewarmTimer.current === null) return;
    clearTimeout(prewarmTimer.current);
    prewarmTimer.current = null;
  }, []);
  useEffect(() => cancelPrewarm, [cancelPrewarm]);
  const prewarmSlide = useCallback((index: number) => {
    cancelPrewarm();
    if (!isPptxSelected) return;
    const slide = pkg.slides[index];
    if (!slide || slide.parsed) return;
    prewarmTimer.current = window.setTimeout(() => {
      prewarmTimer.current = null;
      void ensureModifierSlideParsed(index)
        .then(() => pkg.refresh())
        .catch(() => { /* the take reports a parse that really failed */ });
    }, 120);
  }, [cancelPrewarm, isPptxSelected, pkg]);

  /* Projects a slide live onto Program / Output display */
  function handleProjectSlide(
    slide: PresentationSlide | ParsedSlide,
    index: number,
    direct = false,
    customReveal?: number
  ) {
    if (!selectedDeck) return;

    /* An imported deck parses slide 1 at once and fills the rest from an idle
       queue. A slide the queue has not reached yet carries no shapes, so taking
       it now would paint an empty slide on the projector and fill it in behind
       the operator's back. Parse that one slide first — one slide, tens of
       milliseconds — and take the record it produces. Slides already parsed,
       which is every slide after the queue has caught up, are untouched. */
    if (isPptxSelected && !(slide as ParsedSlide).parsed) {
      void ensureModifierSlideParsed(index)
        .then(() => {
          pkg.refresh();
          handleProjectSlide(engineState.slides[index] || slide, index, direct, customReveal);
        })
        .catch((err) => console.warn('[PresentationPanel] Slide parse failed before take:', err));
      return;
    }

    const { scene } = buildSlideScene(selectedDeck, slide, index, customReveal);

    /* A designed slide only paints in fullscreen. Leaving lower-third on would
       show `content.text` (often just the slide title) on the projector while
       Program looked fine — the LIVE lamp lied. */
    if (useAppStore.getState().display.outputMode === 'lowerThird') {
      useAppStore.getState().setOutputMode('fullscreen');
    }

    /* Re-clicking the live slide takes Program down (standby), same idea as
       the queue play/pause toggle. */
    const goesLive = direct || !isStudio;
    if (goesLive && isSlideLive(index) && customReveal === undefined) {
      clearProgram();
      return;
    }

    if (direct || !isStudio) {
      cutToScene(scene);
    } else {
      projectScene(scene);
    }
  }

  /* A slide is recognised in a scene two ways: by the id this panel stamps on
     it, and — for scenes that came back from the queue or a saved session
     with their own id — by the deck title and slide number it carries. Both
     surfaces ask the same question, so the match lives in one place. */
  function sceneShowsSlide(scene: Scene | null, index: number) {
    if (!selectedDeck || !scene) return false;
    if (scene.id === `deck-${selectedDeck.id}-slide-${index}`) return true;
    if (scene.content?.reference === selectedDeck.title && scene.content?.slideId === String(index)) return true;
    return false;
  }

  function isSlideLive(index: number) {
    return sceneShowsSlide(currentScene, index);
  }

  /* Studio only, and never at the same time as live. In Basic mode a take sets
     Preview and Program to the same scene so the deck can step from it — a
     CUED badge there would be labelling the slide the operator is already
     looking at on the projector. */
  function isSlideCued(index: number) {
    if (!isStudio || isSlideLive(index)) return false;
    return sceneShowsSlide(previewScene, index);
  }

  const renderZoomPill = (
    <div className="zoombar-pill" style={{ margin: '0 4px' }}>
      <input
        type="range"
        min={0.5}
        max={1.8}
        step={0.05}
        value={cardZoom}
        onChange={(e) => setCardZoom(parseFloat(e.target.value))}
        title={t('pres.zoomAdjustThumbnails')}
      />

      <span className="zoombar-val">
        {Math.round(cardZoom * 100)}%
      </span>

      <div className="zoombar-divider" />

      <button
        type="button"
        className="zoombar-fit"
        data-active={Math.abs(cardZoom - 1.0) < 0.01 || undefined}
        onClick={() => setCardZoom(1.0)}
        title={t('pres.zoomResetThumbnails')}
      >
        {t('pres.zoomFit')}
      </button>
    </div>
  );

  /* Page 1 Toolbar */
  const page1Toolbar = (
    <div className="blk blk--bar">
      <CustomDropdown
        value="create"
        options={[
          { value: 'create', label: t('pres.createNew') },
          {
            value: 'manual',
            label: t('pres.createManual'),
            icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>,
          },
          {
            value: 'import',
            label: t('pres.importPresentation'),
            icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>,
          },
          {
            value: 'ai',
            label: t('pres.generateAi'),
            icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l1.912 5.813a2 2 0 0 0 1.275 1.275L21 12l-5.813 1.912a2 2 0 0 0-1.275 1.275L12 21l-1.912-5.813a2 2 0 0 0-1.275-1.275L3 12l5.813-1.912a2 2 0 0 0 1.275-1.275L12 3z"/></svg>,
          },
        ]}
        onChange={handleCreateNew}
        buttonStyle={{ background: 'var(--chrome-control)', border: '1px solid var(--border-primary)', height: 34, padding: '0 14px', borderRadius: 6, fontWeight: 700, color: 'var(--text-primary)' }}
      />
      <input
        ref={inputRef}
        type="file"
        accept=".pptx"
        onChange={onInputChange}
        style={{ display: 'none' }}
      />

      <div style={styles.searchBox}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-secondary)" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input
          placeholder={t('pres.searchProjects')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={styles.searchInput}
        />
      </div>

      {renderZoomPill}

      <MoveBarButton
        position={barPosition}
        onMove={moveBar}
        label={t('dock.presentation')}
        style={styles.moveBarBtn}
      />
    </div>
  );

  /* Page 2 Toolbar */
  const page2Toolbar = (
    <div className="blk blk--bar">
      <div style={styles.searchBox}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-secondary)" strokeWidth="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input
          placeholder={t('pres.searchSlides')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={styles.searchInput}
        />
      </div>

      {renderZoomPill}

      <button
        style={styles.addSlideBtn}
        onClick={handleAddSlideToDeck}
        title={t('pres.addSlideTooltip')}
      >
        {t('pres.addSlide')}
      </button>

      {/* Slide Animation FX Button */}
      <button
        ref={fxButtonRef}
        type="button"
        onClick={() => setIsFxPopoverOpen((v) => !v)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 32,
          height: 32,
          padding: 0,
          borderRadius: 6,
          background: isFxPopoverOpen ? 'rgba(255, 85, 0, 0.18)' : 'var(--chrome-control, #27272a)',
          border: isFxPopoverOpen ? '1px solid #FF5500' : '1px solid var(--border-primary, rgba(255, 255, 255, 0.12))',
          color: isFxPopoverOpen ? 'var(--accent, #FF5500)' : 'var(--text-secondary, #d4d4d8)',
          cursor: 'pointer',
          transition: 'all 0.15s ease',
          flexShrink: 0,
        }}
        title="Slide Animation FX"
      >
        <span style={{ fontFamily: "'Georgia', serif", fontStyle: 'italic', fontSize: 15, fontWeight: 900, lineHeight: 1 }}>
          fx
        </span>
      </button>

      <FxAnimationPopover
        isOpen={isFxPopoverOpen}
        onClose={() => setIsFxPopoverOpen(false)}
        anchorRef={fxButtonRef}
        workspaceLabel="Slides"
        mode="slides"
      />

      <MoveBarButton
        position={barPosition}
        onMove={moveBar}
        label={t('dock.presentation')}
        style={styles.moveBarBtn}
      />
    </div>
  );

  /* Compute slides list for Page 2 */
  const page2SlidesList: Array<{ slide: PresentationSlide | ParsedSlide; index: number; title: string; subtitle: string }> = (() => {
    if (!selectedDeck) return [];

    if (isPptxSelected && pkg.slides.length > 0) {
      return pkg.slides.map((s, idx) => {
        let snippet = slideLabel(idx + 1);
        const shapes = (s.shapes as ParsedShape[]) || [];
        const textRuns: string[] = [];
        shapes.forEach((shp) => {
          shp.paragraphs?.forEach((p) => {
            p?.forEach((r) => {
              if (r?.text?.trim()) textRuns.push(r.text.trim());
            });
          });
        });
        if (textRuns.length > 0) snippet = textRuns.slice(0, 3).join(' ');
        return {
          slide: s,
          index: idx,
          title: slideLabel(idx + 1),
          subtitle: snippet,
        };
      });
    }

    return (selectedDeck.slides || []).map((s: any, idx: number) => ({
      slide: s,
      index: idx,
      title: s.title || s.label || slideLabel(idx + 1),
      subtitle: s.body || s.notes || '',
    }));
  })();

  const filteredPage2Slides = page2SlidesList.filter((item) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      item.title.toLowerCase().includes(q) ||
      item.subtitle.toLowerCase().includes(q) ||
      String(item.index + 1) === q
    );
  });

  /* Step through the open deck.
     Position comes from whichever slide is live or cued, so the controls follow the
     deck even when the operator jumped by clicking a card. When nothing of
     this deck is live yet, stepping starts from slide 0. */
  const lastStepPos = useRef(-1);

  const [progressiveReveal, setProgressiveReveal] = useState(false);
  const [revealStep, setRevealStep] = useState(1);

  function stepSlide(delta: 1 | -1) {
    const list = filteredPage2Slides;
    if (list.length === 0) return;
    const livePos = list.findIndex((entry) => isSlideLive(entry.index));
    const cuedPos = list.findIndex((entry) => isSlideCued(entry.index));
    const currentActivePos = isStudio && cuedPos >= 0 ? cuedPos : (livePos >= 0 ? livePos : lastStepPos.current);

    if (progressiveReveal && currentActivePos >= 0 && currentActivePos < list.length) {
      const currentTarget = list[currentActivePos];
      const maxParagraphs = getSlideParagraphCount(currentTarget.slide);

      if (maxParagraphs > 1) {
        if (delta === 1 && revealStep < maxParagraphs) {
          const nextStep = revealStep + 1;
          setRevealStep(nextStep);
          handleProjectSlide(currentTarget.slide, currentTarget.index, false, nextStep);
          return;
        } else if (delta === -1 && revealStep > 1) {
          const nextStep = revealStep - 1;
          setRevealStep(nextStep);
          handleProjectSlide(currentTarget.slide, currentTarget.index, false, nextStep);
          return;
        }
      }
    }

    let nextPos: number;
    if (currentActivePos < 0) {
      nextPos = 0;
    } else {
      nextPos = Math.min(list.length - 1, Math.max(0, currentActivePos + delta));
      if (nextPos === currentActivePos) return;
    }
    lastStepPos.current = nextPos;
    const target = list[nextPos];
    const initialStep = delta === -1 && progressiveReveal ? getSlideParagraphCount(target.slide) : 1;
    setRevealStep(initialStep);
    handleProjectSlide(target.slide, target.index, false, progressiveReveal ? initialStep : undefined);
  }

  const containerRef = useRef<HTMLDivElement>(null);
  const slideCardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  /* Forward and backward keyboard navigation for Pro Slides (ArrowRight/ArrowDown/PageDown & ArrowLeft/ArrowUp/PageUp) */
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || !selectedDeck) return;
      if (useAppStore.getState().isSlideEditorOpen) return;
      if (!isFocusedDock(containerRef.current)) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;

      if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'PageDown') {
        event.preventDefault();
        stepSlide(1);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'PageUp') {
        event.preventDefault();
        stepSlide(-1);
      }
    }

    const handleStepNext = () => {
      if (useAppStore.getState().isSlideEditorOpen) return;
      const activeScene = useAppStore.getState().display.currentScene;
      const isFocused = isFocusedDock(containerRef.current);
      if (selectedDeck && (isFocused || activeScene?.type === 'presentation' || activeScene?.id?.startsWith('slide-') || activeScene?.id?.startsWith('pptx-'))) {
        stepSlide(1);
      }
    };

    const handleStepPrev = () => {
      if (useAppStore.getState().isSlideEditorOpen) return;
      const activeScene = useAppStore.getState().display.currentScene;
      const isFocused = isFocusedDock(containerRef.current);
      if (selectedDeck && (isFocused || activeScene?.type === 'presentation' || activeScene?.id?.startsWith('slide-') || activeScene?.id?.startsWith('pptx-'))) {
        stepSlide(-1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('bsp:step-next', handleStepNext);
    window.addEventListener('bsp:step-prev', handleStepPrev);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('bsp:step-next', handleStepNext);
      window.removeEventListener('bsp:step-prev', handleStepPrev);
    };
  }, [selectedDeck, filteredPage2Slides, currentScene, previewScene, isStudio, slideFxSettings]);

  /* Follow the slide that is on Program (or cued in Studio) — once per change of
     target, and only when that card is out of view.

     This used to scroll smoothly on every render that followed a scene change,
     including a re-click of the card already under the pointer. In a long deck
     that slid the whole grid ~115px across ~270ms under the operator's hand on
     every click, which reads exactly like the dock flickering. A card that is
     already on screen has nothing to follow, and the one that is not needs no
     animation — so this moves instantly and only when it must. */
  const followedTarget = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedDeck) {
      followedTarget.current = null;
      return;
    }
    const live = filteredPage2Slides.find((e) => isSlideLive(e.index));
    const cued = isStudio ? filteredPage2Slides.find((e) => isSlideCued(e.index)) : undefined;
    const target = live || cued;
    if (!target) {
      followedTarget.current = null;
      return;
    }

    const key = `${live ? 'live' : 'cued'}:${target.index}`;
    const el = slideCardRefs.current.get(target.index);
    if (!el || key === followedTarget.current) return;
    followedTarget.current = key;
    if (cardFullyVisible(el)) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [currentScene, previewScene, selectedDeck, filteredPage2Slides, isStudio]);

  const cardMinW = Math.max(120, Math.round(210 * cardZoom));
  const dynamicGridStyle: React.CSSProperties = {
    ...styles.gridContainer,
    gridTemplateColumns: `repeat(auto-fill, minmax(${cardMinW}px, 1fr))`,
  };
  const dynamicProjectSlidesGridStyle: React.CSSProperties = viewMode === 'list'
    ? {
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '10px 12px',
        overflowY: 'auto',
      }
    : {
        ...styles.projectSlidesGrid,
        gridTemplateColumns: `repeat(auto-fill, minmax(${cardMinW}px, 1fr))`,
      };

  return (
    <div ref={containerRef} className="blk-col" style={styles.container}>
      {/* Top Bar */}
      {barPosition === 'top' && (!selectedDeck ? page1Toolbar : page2Toolbar)}

      {/* PAGE 1: PROJECTS GRID VIEW */}
      {!selectedDeck ? (
        <Block className="blk-fill" title={t('pres.projects')} subtitle={`${presentations.length}`} bodyStyle={dynamicGridStyle}>
          {status && (
            <div
              style={{
                ...styles.importStatus,
                color: status.level === 'error' ? '#f87171' : status.level === 'done' ? '#4ade80' : 'var(--text-dim)',
              }}
              onClick={clearStatus}
            >
              {status.text}
            </div>
          )}
          {presentations.length === 0 && (
            <div style={styles.emptyState}>
              {t('pres.emptyDecks').split('{action}')[0]}
              <strong>{t('pres.emptyDecksAction')}</strong>
              {t('pres.emptyDecks').split('{action}')[1] || ''}
            </div>
          )}
          {presentations
            .filter((p) => p.title.toLowerCase().includes(searchQuery.toLowerCase()))
            .map((item) => (
              <div
                key={item.id}
                style={styles.card}
                draggable
                onDragStart={(e) => {
                  const deck = presentationDecks.find((d) => d.id === item.id);
                  if (!deck || !deck.slides || deck.slides.length === 0) return;
                  const firstSlide = deck.slides[0];
                  const { scene, text } = buildSlideScene(deck, firstSlide, 0);
                  const queuePayload = {
                    reference: deck.title,
                    text: text || deck.title,
                    type: 'slide' as const,
                    source: 'Manual' as const,
                    scene,
                    slideId: '0',
                  };
                  e.dataTransfer.setData('application/bsp-queue-item', JSON.stringify(queuePayload));
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => setSelectedDeckId(item.id)}
                onDoubleClick={() => handleEditSlide(item.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setActiveMenu({
                    id: item.id,
                    x: e.clientX,
                    y: e.clientY,
                  });
                }}
                title={t('pres.cardTooltip')}
              >
                <CardThumb
                  deck={presentationDecks.find((d) => d.id === item.id)}
                  fallback={item.bg}
                  caption={item.subtitle}
                />

                <div style={styles.cardFooter}>
                  <div>
                    <div style={styles.cardTitle}>{item.title}</div>
                    <div style={styles.cardSubtitle}>{item.pagesCount} {item.pagesCount === 1 ? t('pres.page') : t('pres.pages')}</div>
                  </div>

                  <button
                    style={styles.moreBtn}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (activeMenu?.id === item.id) {
                        setActiveMenu(null);
                      } else {
                        const rect = e.currentTarget.getBoundingClientRect();
                        setActiveMenu({
                          id: item.id,
                          x: rect.right,
                          y: rect.bottom,
                          btnRect: rect,
                        });
                      }
                    }}
                  >
                    •••
                  </button>
                </div>
              </div>
            ))}
        </Block>
      ) : (
        /* PAGE 2: PROJECT SLIDES VIEW */
        <Block
          className="blk-fill"
          title={<>{t('pres.projectLabel')} <span style={{ color: 'var(--accent)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }} title={t('pres.renameProject')} onClick={() => handleRenameDeck(selectedDeck.id)}>{selectedDeck.title} <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg></span></>}
          subtitle={page2SlidesList.length === 1
            ? t('pres.slide', { count: page2SlidesList.length })
            : t('pres.slides', { count: page2SlidesList.length })}
          tools={(
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <BlockButton onClick={() => setSelectedDeckId(null)}>{t('pres.backToProjects')}</BlockButton>
              <BlockButton
                icon
                onClick={() => stepSlide(-1)}
                disabled={filteredPage2Slides.length === 0}
                title={t('pres.prevSlide')}
                aria-label={t('pres.prevSlide')}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </BlockButton>
              <BlockButton
                icon
                onClick={() => stepSlide(1)}
                disabled={filteredPage2Slides.length === 0}
                title={t('pres.nextSlide')}
                aria-label={t('pres.nextSlide')}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </BlockButton>
              <BlockButton onClick={() => handleEditSlide(selectedDeck.id)}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                  {t('pres.openEditor')}
                </span>
              </BlockButton>

              {/* View Mode Toggle (Grid vs Teleprompter List) */}
              <div style={{ display: 'inline-flex', background: 'var(--chrome-control, rgba(255,255,255,0.06))', borderRadius: 6, padding: 2, border: '1px solid var(--border-primary, rgba(255,255,255,0.1))', marginLeft: 2 }}>
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  style={{
                    padding: '3px 7px',
                    borderRadius: 4,
                    border: 'none',
                    background: viewMode === 'grid' ? 'var(--accent, #FF5500)' : 'transparent',
                    color: viewMode === 'grid' ? '#ffffff' : 'var(--text-secondary, #a1a1aa)',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                  title="Grid View (16:9 Thumbnails)"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="3" width="7" height="7" />
                    <rect x="14" y="3" width="7" height="7" />
                    <rect x="14" y="14" width="7" height="7" />
                    <rect x="3" y="14" width="7" height="7" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  style={{
                    padding: '3px 7px',
                    borderRadius: 4,
                    border: 'none',
                    background: viewMode === 'list' ? 'var(--accent, #FF5500)' : 'transparent',
                    color: viewMode === 'list' ? '#ffffff' : 'var(--text-secondary, #a1a1aa)',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                  title="List View (Teleprompter Reader)"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="8" y1="6" x2="21" y2="6" />
                    <line x1="8" y1="12" x2="21" y2="12" />
                    <line x1="8" y1="18" x2="21" y2="18" />
                    <line x1="3" y1="6" x2="3.01" y2="6" />
                    <line x1="3" y1="12" x2="3.01" y2="12" />
                    <line x1="3" y1="18" x2="3.01" y2="18" />
                  </svg>
                </button>
              </div>

              {/* Line-by-Line Progressive Reveal Toggle */}
              <button
                type="button"
                onClick={() => {
                  const nextMode = !progressiveReveal;
                  setProgressiveReveal(nextMode);
                  setRevealStep(1);
                  const activeSlide = filteredPage2Slides.find(
                    (entry) => isSlideLive(entry.index) || (isStudio && isSlideCued(entry.index))
                  );
                  if (activeSlide) {
                    handleProjectSlide(activeSlide.slide, activeSlide.index, false, nextMode ? 1 : undefined);
                  }
                }}
                style={{
                  padding: '3px 8px',
                  borderRadius: 4,
                  border: progressiveReveal ? '1px solid var(--accent, #FF5500)' : '1px solid var(--block-line, #27272a)',
                  background: progressiveReveal ? 'rgba(255, 85, 0, 0.15)' : 'transparent',
                  color: progressiveReveal ? 'var(--accent, #FF5500)' : 'var(--text-secondary, #a1a1aa)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 11,
                  fontWeight: 600,
                  transition: 'all 0.15s ease',
                }}
                title={progressiveReveal ? "Line-by-Line reveal active: Press Arrow Right/Down to reveal bullets one by one" : "Enable Line-by-Line progressive bullet reveal"}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 6h16" />
                  <path d="M4 12h10" />
                  <path d="M4 18h6" />
                </svg>
                <span>Line-by-Line</span>
              </button>
            </div>
          )}
          bodyStyle={dynamicProjectSlidesGridStyle}
        >
          {pkg.status && isPptxSelected && (
            <div style={styles.pptxStatusNote}>
              {pkg.status.text}
            </div>
          )}

          {filteredPage2Slides.length === 0 && (
            <div style={styles.emptyState}>
              {t('pres.emptySlides').split('{action}')[0]}
              <strong>{t('pres.emptySlidesAction')}</strong>
              {t('pres.emptySlides').split('{action}')[1] || ''}
            </div>
          )}

          {filteredPage2Slides.map(({ slide, index, title, subtitle }) => {
            const live = isSlideLive(index);
            const cued = isSlideCued(index);
            const slideBg = 'background' in slide && slide.background ? (slide.background as SlideBackground) : null;
            const fallbackBg = slideBg && (slideBg.type === 'color' || slideBg.type === 'gradient')
              ? String(slideBg.value)
              : CARD_BACKGROUNDS[index % CARD_BACKGROUNDS.length];

            if (viewMode === 'list') {
              return (
                <div
                  key={('id' in slide && slide.id) ? slide.id : `slide-${index}`}
                  ref={(el) => {
                    if (el) slideCardRefs.current.set(index, el);
                    else slideCardRefs.current.delete(index);
                  }}
                  /* No glass-accent here: its backdrop-filter gives the card a
                     new compositing layer at the moment of the click, which
                     re-rasterises the thumbnail under the pointer. The inline
                     border and glow say LIVE on their own. */
                  className="card card-hover"
                  draggable
                  onPointerEnter={() => prewarmSlide(index)}
                  onPointerLeave={cancelPrewarm}
                  onDragStart={(e) => {
                    if (!selectedDeck) return;
                    const { scene, text } = buildSlideScene(selectedDeck, slide, index);
                    const queuePayload = {
                      reference: `${selectedDeck.title} - Slide ${index + 1}`,
                      text: text || `${selectedDeck.title} - Slide ${index + 1}`,
                      type: 'slide' as const,
                      source: 'Manual' as const,
                      scene,
                      slideId: String(index),
                    };
                    e.dataTransfer.setData('application/bsp-queue-item', JSON.stringify(queuePayload));
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 12px',
                    borderRadius: 6,
                    background: live ? 'rgba(255, 85, 0, 0.12)' : cued ? 'rgba(34, 197, 94, 0.08)' : 'var(--block-bg, #161514)',
                    border: live
                      ? '1px solid var(--border-accent, #FF5500)'
                      : cued
                      ? '1px solid var(--tally-preview, #22c55e)'
                      : '1px solid var(--block-line, #27272a)',
                    boxShadow: live ? '0 0 10px rgba(244, 98, 31, 0.3)' : undefined,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                    gap: 12,
                  }}
                  onClick={() => {
                    if (progressiveReveal) setRevealStep(1);
                    handleProjectSlide(slide, index, false, progressiveReveal ? 1 : undefined);
                  }}
                  onDoubleClick={() => {
                    if (progressiveReveal) setRevealStep(1);
                    handleProjectSlide(slide, index, true, progressiveReveal ? 1 : undefined);
                  }}
                  title={isStudio ? t('pres.slideTooltipStudio') : t('pres.slideTooltipBasic')}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 4,
                        background: live ? '#FF5500' : cued ? '#22c55e' : 'var(--bg-hover, rgba(255,255,255,0.06))',
                        color: (live || cued) ? '#ffffff' : 'var(--text-secondary)',
                        fontSize: 12,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {index + 1}
                    </div>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 650, color: live ? '#FF5500' : 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {title}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    {(live || cued) && <TallyBadge state={live ? 'live' : 'cued'} />}

                    {isStudio && (
                      <button
                        className="btn btn-sm btn-ghost"
                        style={styles.miniActionBtn}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleProjectSlide(slide, index, false);
                        }}
                      >
                        {t('pres.stage')}
                      </button>
                    )}

                    <button
                      className={`btn btn-sm ${live ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ ...styles.miniActionBtn, background: live ? '#FF5500' : undefined }}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleProjectSlide(slide, index, true);
                      }}
                    >
                      {live ? t('panel.takeDown') : t('panel.goLive')}
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={('id' in slide && slide.id) ? slide.id : `slide-${index}`}
                ref={(el) => {
                  if (el) slideCardRefs.current.set(index, el);
                  else slideCardRefs.current.delete(index);
                }}
                className="card card-hover"
                draggable
                onPointerEnter={() => prewarmSlide(index)}
                onPointerLeave={cancelPrewarm}
                onDragStart={(e) => {
                  if (!selectedDeck) return;
                  const { scene, text } = buildSlideScene(selectedDeck, slide, index);
                  const queuePayload = {
                    reference: `${selectedDeck.title} - Slide ${index + 1}`,
                    text: text || `${selectedDeck.title} - Slide ${index + 1}`,
                    type: 'slide' as const,
                    source: 'Manual' as const,
                    scene,
                    slideId: String(index),
                  };
                  e.dataTransfer.setData('application/bsp-queue-item', JSON.stringify(queuePayload));
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                style={{
                  ...styles.projectSlideCard,
                  background: live ? 'rgba(255, 85, 0, 0.06)' : 'var(--block-bg)',
                  borderColor: live
                    ? 'var(--border-accent, #FF5500)'
                    : cued
                    ? 'var(--tally-preview)'
                    : 'var(--block-line)',
                  boxShadow: live
                    ? '0 0 12px rgba(244, 98, 31, 0.4)'
                    : cued
                    ? '0 0 10px rgba(34, 197, 94, 0.28)'
                    : undefined,
                }}
                onClick={() => {
                  if (progressiveReveal) setRevealStep(1);
                  handleProjectSlide(slide, index, false, progressiveReveal ? 1 : undefined);
                }}
                onDoubleClick={() => {
                  if (progressiveReveal) setRevealStep(1);
                  handleProjectSlide(slide, index, true, progressiveReveal ? 1 : undefined);
                }}
                title={isStudio
                  ? t('pres.slideTooltipStudio')
                  : t('pres.slideTooltipBasic')}
              >
                {/* Slide Preview Miniature */}
                <div style={{ position: 'relative', width: '100%' }}>
                  <ProjectSlideThumb
                    slide={slide}
                    slideSizeEmu={pkg.slideSizeEmu}
                    fallbackTitle={title}
                    fallbackSubtitle={subtitle}
                    fallbackBg={fallbackBg}
                  />

                  {/* Index Badge */}
                  <div style={styles.slideIndexBadge}>{index + 1}</div>

                  {/* Tally. LIVE is unchanged — same corner, same size; CUED is
                      its green twin, so Studio's staged slide is as easy to
                      find as the one already on the screen. */}
                  {(live || cued) && <TallyBadge state={live ? 'live' : 'cued'} />}
                </div>

                {/* Footer Info */}
                <div style={styles.projectSlideFooter}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={styles.projectSlideTitle}>{title}</div>
                  </div>

                  <div style={{ display: 'flex', gap: 4 }}>
                    {isStudio && (
                      <button
                        className="btn btn-sm btn-ghost"
                        style={styles.miniActionBtn}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleProjectSlide(slide, index, false);
                        }}
                      >
                        {t('pres.stage')}
                      </button>
                    )}
                    <button
                      className={`btn btn-sm ${live ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ ...styles.miniActionBtn, background: live ? '#FF5500' : undefined }}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleProjectSlide(slide, index, true);
                      }}
                    >
                      {live ? t('panel.takeDown') : t('panel.goLive')}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </Block>
      )}

      {/* Bottom Bar */}
      {barPosition === 'bottom' && (!selectedDeck ? page1Toolbar : page2Toolbar)}

      {/* Project Creation Modal */}
      {isCreateModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
          onClick={() => setIsCreateModalOpen(false)}
        >
          <div
            style={{
              width: 420,
              maxWidth: '90vw',
              background: '#161414',
              border: '1px solid var(--block-line, #262628)',
              borderRadius: 6,
              padding: 24,
              boxShadow: '0 20px 50px rgba(0,0,0,0.8)',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              color: '#ffffff',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{t('pres.createModalTitle')}</div>
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', fontSize: 18 }}
              >
                ✕
              </button>
            </div>

            <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>
              {t('pres.createModalDesc')}
            </div>

            <input
              type="text"
              value={newProjectTitle}
              onChange={(e) => setNewProjectTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleConfirmCreateProject();
              }}
              autoFocus
              placeholder={t('pres.createModalPlaceholder')}
              style={{
                width: '100%',
                padding: '10px 14px',
                background: '#111010',
                border: '1px solid var(--block-line, #262628)',
                borderRadius: 6,
                color: '#ffffff',
                fontSize: 14,
                outline: 'none',
                boxSizing: 'border-box',
              }}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                style={{
                  padding: '8px 16px',
                  background: 'transparent',
                  border: '1px solid var(--block-line, #262628)',
                  borderRadius: 6,
                  color: '#ffffff',
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={handleConfirmCreateProject}
                style={{
                  padding: '8px 18px',
                  background: 'var(--accent, #FF5500)',
                  border: 'none',
                  borderRadius: 6,
                  color: '#ffffff',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  boxShadow: '0 2px 10px rgba(244, 98, 31, 0.4)',
                }}
              >
                {t('pres.createProject')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Project Rename Modal */}
      {renameDeckTarget && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
          onClick={() => setRenameDeckTarget(null)}
        >
          <div
            style={{
              width: 420,
              maxWidth: '90vw',
              background: '#161414',
              border: '1px solid var(--block-line, #262628)',
              borderRadius: 6,
              padding: 24,
              boxShadow: '0 20px 50px rgba(0,0,0,0.8)',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              color: '#ffffff',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{t('pres.renameModalTitle')}</div>
              <button
                type="button"
                onClick={() => setRenameDeckTarget(null)}
                style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', fontSize: 18 }}
              >
                ✕
              </button>
            </div>

            <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>
              {t('pres.renameModalDesc')}
            </div>

            <input
              type="text"
              value={renameTitleInput}
              onChange={(e) => setRenameTitleInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleConfirmRenameProject();
                if (e.key === 'Escape') setRenameDeckTarget(null);
              }}
              autoFocus
              placeholder={t('pres.renameModalPlaceholder')}
              style={{
                width: '100%',
                padding: '10px 14px',
                background: '#111010',
                border: '1px solid var(--block-line, #262628)',
                borderRadius: 6,
                color: '#ffffff',
                fontSize: 14,
                outline: 'none',
                boxSizing: 'border-box',
              }}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 8 }}>
              <button
                type="button"
                onClick={() => setRenameDeckTarget(null)}
                style={{
                  padding: '8px 16px',
                  background: 'transparent',
                  border: '1px solid var(--block-line, #262628)',
                  borderRadius: 6,
                  color: '#ffffff',
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={handleConfirmRenameProject}
                style={{
                  padding: '8px 18px',
                  background: 'var(--accent, #FF5500)',
                  border: 'none',
                  borderRadius: 6,
                  color: '#ffffff',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  boxShadow: '0 2px 10px rgba(244, 98, 31, 0.4)',
                }}
              >
                {t('pres.saveName')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Project Context Menu (Portalled to document.body to prevent clipping under chrome bar) */}
      {activeMenu && (() => {
        const activeDeck = presentationDecks.find((d) => d.id === activeMenu.id);
        if (!activeDeck) return null;

        /* First paint is a hidden pass at the anchor; the layout effect above
           measures it and hands back the placed position. */
        const menuW = 175;
        const margin = 8;
        const top = deckMenuPos
          ? deckMenuPos.top
          : (activeMenu.btnRect ? activeMenu.btnRect.bottom + 4 : activeMenu.y + 4);
        const left = deckMenuPos
          ? deckMenuPos.left
          : Math.max(margin, Math.min(
              activeMenu.btnRect ? activeMenu.btnRect.right - menuW : activeMenu.x,
              window.innerWidth - menuW - margin,
            ));

        return createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              top,
              left,
              visibility: deckMenuPos ? 'visible' : 'hidden',
              maxHeight: deckMenuPos ? deckMenuPos.maxHeight : Math.min(360, Math.round(window.innerHeight * 0.72)),
              overflowY: 'auto',
              zIndex: 99999,
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-primary)',
              borderRadius: 6,
              boxShadow: 'var(--shadow-lg, 0 12px 36px rgba(0, 0, 0, 0.4))',
              padding: 4,
              display: 'flex',
              flexDirection: 'column',
              minWidth: 175,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              style={styles.menuItem}
              onClick={() => {
                setActiveMenu(null);
                setSelectedDeckId(activeDeck.id);
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.8 }}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              <span>{t('pres.menuViewSlides')}</span>
            </button>
            <button
              style={styles.menuItem}
              onClick={() => handleEditSlide(activeDeck.id)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.8 }}><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
              <span>{t('pres.menuEditDesign')}</span>
            </button>
            <button
              style={styles.menuItem}
              onClick={() => handleRenameDeck(activeDeck.id)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.8 }}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              <span>{t('pres.menuRename')}</span>
            </button>
            <button
              style={styles.menuItem}
              onClick={() => handleDuplicateDeck(activeDeck.id)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, opacity: 0.8 }}><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              <span>{t('pres.menuDuplicate')}</span>
            </button>
            <button
              style={{ ...styles.menuItem, color: 'var(--tally-fault)' }}
              onClick={() => handleDeleteSlide(activeDeck.id)}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: 'var(--tally-fault)' }}><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
              <span>{t('pres.menuDelete')}</span>
            </button>
          </div>,
          document.body
        );
      })()}
    </div>
  );
}


const styles: Record<string, React.CSSProperties> = {
  container: {
    height: '100%',
    minHeight: 0,
    fontFamily: 'var(--font-ui)',
  },
  backBtn: {
    padding: '0 10px',
    height: 30,
    fontSize: 12,
    fontWeight: 600,
  },
  editorActionBtn: {
    height: 30,
    padding: '0 10px',
    background: '#202024',
    border: '1px solid var(--block-line)',
    borderRadius: 6,
    color: '#ffffff',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    flexShrink: 0,
  },
  addSlideBtn: {
    height: 30,
    padding: '0 10px',
    background: 'var(--accent, #FF5500)',
    border: 'none',
    borderRadius: 6,
    color: '#ffffff',
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
    flexShrink: 0,
  },
  moveBarBtn: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    height: 34,
    background: 'transparent',
    border: 'none',
    borderRadius: 6,
    color: 'var(--text-primary)',
    cursor: 'pointer',
    flexShrink: 0,
    padding: 0,
    marginLeft: 'auto',
  },
  importStatus: {
    gridColumn: '1 / -1',
    padding: '8px 12px',
    fontSize: 12,
    background: 'var(--block-active)',
    border: '1px solid var(--block-line)',
    borderRadius: 6,
    cursor: 'pointer',
  },
  pptxStatusNote: {
    gridColumn: '1 / -1',
    padding: '8px 12px',
    fontSize: 12,
    color: 'var(--text-dim)',
    background: 'var(--block-active)',
    border: '1px solid var(--block-line)',
    borderRadius: 6,
  },
  emptyState: {
    gridColumn: '1 / -1',
    padding: '32px 16px',
    textAlign: 'center',
    color: 'var(--text-dim)',
    fontSize: 13,
  },
  searchBox: {
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    height: 34,
    padding: '0 12px',
    background: 'var(--chrome-control)',
    border: '1px solid var(--border-primary)',
    borderRadius: 6,
  },
  searchInput: {
    flex: 1,
    background: 'transparent',
    border: 'none',
    color: 'var(--text-primary)',
    fontSize: 12,
    outline: 'none',
  },
  gridToggleBtn: {
    width: 28,
    height: 28,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    border: 'none',
    borderRadius: 4,
    color: 'var(--text-primary)',
    cursor: 'pointer',
  },
  gridContainer: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
    gridAutoRows: 'max-content',
    gap: 14,
    alignContent: 'start',
  },
  projectSlidesGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
    gridAutoRows: 'max-content',
    gap: 14,
    alignContent: 'start',
  },
  card: {
    background: 'var(--block-bg)',
    border: '1px solid var(--block-line)',
    borderRadius: 6,
    overflow: 'hidden',
    cursor: 'pointer',
    transition: 'border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease',
  },
  cardThumb: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    minHeight: 110,
    overflow: 'hidden',
  },
  cardTitleOverlay: {
    fontSize: 11,
    fontWeight: 800,
    color: '#ffffff',
    textShadow: '0 1px 4px rgba(0,0,0,0.8)',
  },
  cardFooter: {
    padding: '10px 12px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    background: 'var(--block-bg)',
    borderTop: '1px solid var(--block-line)',
  },
  cardTitle: {
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--text-primary)',
  },
  cardSubtitle: {
    fontSize: 11,
    color: 'var(--text-dim)',
    marginTop: 2,
  },
  moreBtn: {
    background: 'transparent',
    border: 'none',
    color: 'var(--text-secondary)',
    fontSize: 14,
    fontWeight: 700,
    cursor: 'pointer',
    padding: '2px 6px',
  },
  contextMenu: {
    position: 'absolute',
    bottom: 'calc(100% + 4px)',
    right: 0,
    zIndex: 100,
    background: 'var(--bg-secondary)',
    border: '1px solid var(--border-primary)',
    borderRadius: 6,
    boxShadow: 'var(--shadow-lg, 0 10px 30px rgba(0, 0, 0, 0.4))',
    padding: 4,
    display: 'flex',
    flexDirection: 'column',
    minWidth: 140,
  },
  menuItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '8px 12px',
    background: 'transparent',
    border: 'none',
    borderRadius: 4,
    color: 'var(--text-primary)',
    fontSize: 12,
    fontWeight: 500,
    textAlign: 'left',
    cursor: 'pointer',
  },
  projectSlideCard: {
    background: 'var(--block-bg)',
    border: '1px solid var(--block-line)',
    borderRadius: 6,
    padding: 0,
    overflow: 'hidden',
    cursor: 'pointer',
    transition: 'border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease',
  },
  projectSlideThumbBox: {
    position: 'relative',
    width: '100%',
    aspectRatio: '16 / 9',
    background: '#090a0f',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderBottom: '1px solid var(--block-line)',
  },
  nativeSlideThumbInner: {
    padding: 12,
    textAlign: 'center',
    width: '100%',
  },
  nativeSlideThumbTitle: {
    fontSize: 13,
    fontWeight: 700,
    color: 'var(--text-primary)',
  },
  nativeSlideThumbSubtitle: {
    fontSize: 11,
    color: 'var(--text-dim)',
    marginTop: 4,
    display: '-webkit-box',
    WebkitLineClamp: 2,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
  },
  slideIndexBadge: {
    position: 'absolute',
    top: 6,
    left: 6,
    background: 'rgba(0, 0, 0, 0.75)',
    color: '#ffffff',
    fontSize: 10,
    fontWeight: 700,
    padding: '2px 6px',
    borderRadius: 4,
    border: '1px solid rgba(255, 255, 255, 0.15)',
  },
  projectSlideFooter: {
    padding: '8px 10px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  projectSlideTitle: {
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--text-primary)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  projectSlideSubtitle: {
    fontSize: 10,
    color: 'var(--text-dim)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    marginTop: 2,
  },
  miniActionBtn: {
    fontSize: 11,
    padding: '3px 7px',
  },
};

