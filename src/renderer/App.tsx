import { useEffect, useState } from 'react';
import { useAppStore } from './stores/appStore';
import { annotateTextWithStrongsSync, lookupStrongsEntry } from './services/lexicon-annotator';
import { TitleBar, toggleLogoHold } from './components/TitleBar';
import { UpdateBanner } from './components/UpdateBanner';
import { DockHost } from './components/dock/DockHost';
import { SettingsModal } from './components/SettingsModal';
import { SlideEditorModal } from './components/SlideEditorModal';
import { ThemeStudioModal } from './components/ThemeStudioModal';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { NoticeStack } from './components/NoticeStack';
import { WorkspaceBridge } from './components/dock/WorkspaceBridge';
import { StatusBar } from './components/StatusBar';
import { CrewChatCard } from './components/CrewChatCard';
import { ThemeTransitionOverlay } from './components/ThemeTransitionOverlay';
import { useBroadcastSync } from './hooks/useBroadcastSync';
import { useStageSync } from './hooks/useStageSync';
import { useOutputNotices } from './hooks/useOutputNotices';
import { useStoreSync } from './hooks/useStoreSync';
import { useBibleSyncBridge } from './hooks/useBibleSyncBridge';
import { useSongSyncBridge } from './hooks/useSongSyncBridge';
import { useMessageSyncBridge } from './hooks/useMessageSyncBridge';
import { refreshMediaLibrary } from './hooks/useMediaLibrary';
/* Flattening for the browser display lives in its own module: it is pure, it
   is the only description of what that page shows, and a check can call it
   there without pulling the store and the component tree in behind it. */
export { displayFieldsFor, backgroundFieldsFor } from './utils/display-fields';
import { displayFieldsFor, backgroundFieldsFor } from './utils/display-fields';
import { ensureTheme } from './utils/defaultTheme';
import { resolveEffectiveTheme } from './components/display/ProgramSurface';
import { resolveEffectiveOutputMode } from './utils/outputMode';
import { sanitizeForIpc } from './utils/sanitize-ipc';
import { setUiLocale as applyI18nLocale } from '../i18n';
import { applyTypingFont } from './utils/system-fonts';

export function App() {
  const platform = useAppStore((s) => s.platform);
  const uiThemeMode = useAppStore((s) => s.uiThemeMode);
  const uiLocale = useAppStore((s) => s.uiLocale);
  const typingFont = useAppStore((s) => s.typingFont);

  useEffect(() => {
    applyTypingFont(typingFont);
  }, [typingFont]);

  useEffect(() => {
    const mode = uiThemeMode || 'dark';
    document.documentElement.setAttribute('data-ui-theme', mode);
    if (mode === 'light') {
      document.documentElement.setAttribute('data-bsp-surface', 'paper');
      document.body.classList.add('light-theme');
    } else {
      document.documentElement.removeAttribute('data-bsp-surface');
      document.body.classList.remove('light-theme');
    }
  }, [uiThemeMode]);

  useEffect(() => {
    applyI18nLocale(uiLocale);
    window.BSP?.i18n?.setLocale?.(uiLocale);
  }, [uiLocale]);

  useEffect(() => {
    async function init() {
      if (window.BSP) {
        const p = await window.BSP.platform();
        const status = await window.BSP.display.getStatus().catch(() => null);
        useAppStore.setState((state) => ({
          platform: p,
          isLoaded: true,
          display: status ? { ...state.display, outputStatus: status } : state.display,
        }));
      } else {
        useAppStore.setState({ platform: 'web', isLoaded: true });
      }
    }
    init();
  }, []);

  /* A verse sent from the phone remote reaches the projector from the main
     process, which means the operator window never saw it happen. Adopt it
     into the store so the program pane shows what is live and the next
     full-state push does not take it straight back down. */
  useEffect(() => {
    const unsubscribe = window.BSP?.display?.onRemoteProject?.((scene: any) => {
      useAppStore.getState().setCurrentScene(scene);
    });
    return unsubscribe;
  }, []);

  /* A note or a file from the media team's phones. The inbox itself lives in
     the Crew dock; this is the part an operator sees without opening it, and
     a file the phone sent has to appear in the Media dock's list without a
     remount. Nothing here projects — the message is a notification, and the
     operator decides what to do with it. */
  useEffect(() => {
    const off = window.BSP?.crew?.onMessage?.((message) => {
      const who = message.fromName || 'The crew';
      useAppStore.getState().notify({
        id: `crew-${message.id}`,
        text: message.attachment
          ? `${who} sent ${message.attachment.type === 'video' ? 'a video' : 'a photo'} — now in the Media dock`
          : `${who}: ${(message.text || '').slice(0, 90)}`,
        type: 'info',
        duration: 5,
        animation: 'slideDown',
      });
      if (message.attachment) void refreshMediaLibrary();
    });
    return off;
  }, []);

  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const isShortcutsOpen = useAppStore((s) => s.isShortcutsOpen);
  const closeShortcuts = useAppStore((s) => s.closeShortcuts);

  /* Global Keyboard Shortcuts (Spotlight, Cheat Sheet, Take, Settings, Output Mode, Studio Mode, Blackout, Logo, ESC, Next/Prev) */
  useEffect(() => {
    function handleGlobalKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isInput = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
      const isMod = e.metaKey || e.ctrlKey;

      // 1. Spotlight Command Palette (Cmd+K / Ctrl+K)
      if (isMod && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        setIsCommandPaletteOpen((prev) => !prev);
        return;
      }

      // 2. Keyboard Shortcuts Cheat Sheet: '?', 'Shift+/', 'Cmd+/', 'Ctrl+/', 'F1'
      const isShortcutsKey =
        e.key === '?' ||
        e.key === 'F1' ||
        (isMod && (e.key === '/' || e.code === 'Slash' || e.key === '?')) ||
        (e.shiftKey && (e.key === '/' || e.code === 'Slash'));

      if (isShortcutsKey) {
        if (isInput && !(isMod || e.key === 'F1')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        useAppStore.getState().toggleShortcuts();
        return;
      }

      // 3. Open Application Settings (Cmd+, / Ctrl+,)
      if (isMod && !e.shiftKey && (e.key === ',' || e.key === '<')) {
        e.preventDefault();
        e.stopPropagation();
        useAppStore.getState().openSettings();
        return;
      }

      // 4. Emergency Audience Blackout (Cmd+Shift+B / Ctrl+Shift+B)
      if (isMod && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        e.stopPropagation();
        const next = !useAppStore.getState().display.blackout;
        useAppStore.getState().setBlackout(next);
        useAppStore.getState().notify({
          id: `blackout-${Date.now()}`,
          text: next ? 'Emergency Blackout Active' : 'Blackout Deactivated',
          type: next ? 'warning' : 'info',
          duration: 3,
          animation: 'slideDown',
        });
        return;
      }

      // 5. Studio Mode Take / Transition (F5 / Cmd+T / Ctrl+T)
      if (e.key === 'F5' || (isMod && !e.shiftKey && e.key.toLowerCase() === 't')) {
        e.preventDefault();
        e.stopPropagation();
        useAppStore.getState().takeToProgram(true);
        return;
      }

      // 6. Toggle Output Mode: Fullscreen <-> Lower-Third (Cmd+D / Ctrl+D)
      if (isMod && !e.shiftKey && e.key.toLowerCase() === 'd' && !useAppStore.getState().isSlideEditorOpen) {
        e.preventDefault();
        e.stopPropagation();
        const current = useAppStore.getState().display.outputMode;
        const next = current === 'fullscreen' ? 'lowerThird' : 'fullscreen';
        useAppStore.getState().setOutputMode(next);
        useAppStore.getState().notify({
          id: `mode-toggle-${Date.now()}`,
          text: `Output Mode: ${next === 'fullscreen' ? 'Fullscreen' : 'Lower-Third'}`,
          type: 'info',
          duration: 2.5,
          animation: 'slideDown',
        });
        return;
      }

      // 7. Toggle Studio Mode: Basic <-> Studio (Cmd+M / Ctrl+M)
      if (isMod && !e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        e.stopPropagation();
        const current = useAppStore.getState().display.mode;
        const next = current === 'studio' ? 'basic' : 'studio';
        useAppStore.getState().setMode(next);
        useAppStore.getState().notify({
          id: `studio-toggle-${Date.now()}`,
          text: `Operating Mode: ${next === 'studio' ? 'Studio Mode (Live / Preview)' : 'Basic Mode (Direct)'}`,
          type: 'info',
          duration: 2.5,
          animation: 'slideDown',
        });
        return;
      }

      // 8. Launch Pro Slide Editor (Cmd+E / Ctrl+E)
      if (isMod && !e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        e.stopPropagation();
        useAppStore.getState().openSlideEditor();
        return;
      }

      // 9. Logo / Standby Hold (Cmd+L / Ctrl+L)
      if (isMod && !e.shiftKey && e.key.toLowerCase() === 'l') {
        if (isInput) return;
        e.preventDefault();
        e.stopPropagation();
        toggleLogoHold();
        return;
      }

      // 10. Escape (ESC) key
      if (e.key === 'Escape') {
        const store = useAppStore.getState();
        if (isCommandPaletteOpen) {
          e.preventDefault();
          setIsCommandPaletteOpen(false);
          return;
        }
        if (store.isShortcutsOpen) {
          e.preventDefault();
          store.closeShortcuts();
          return;
        }
        if (store.isSettingsOpen) {
          e.preventDefault();
          store.closeSettings();
          return;
        }
        if (store.isSlideEditorOpen) {
          e.preventDefault();
          store.closeSlideEditor();
          return;
        }
        if (store.isThemeStudioOpen) {
          e.preventDefault();
          store.closeThemeStudio();
          return;
        }
        // If no modal is open, ESC clears live program output (Standby screen)
        if (!isInput) {
          e.preventDefault();
          store.clearProgram();
          store.notify({
            id: `clear-${Date.now()}`,
            text: 'Live Output Cleared (Standby Active)',
            type: 'info',
            duration: 2.5,
            animation: 'slideDown',
          });
          return;
        }
      }

      // 11. Next & Previous Navigation (ArrowRight / Space / PageDown & ArrowLeft / PageUp)
      if (!isInput && !isMod) {
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ' || e.code === 'Space') {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('bsp:step-next'));
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('bsp:step-prev'));
          return;
        }
      }
    }
    // Listen in capture phase so focused panels cannot stop propagation before global shortcuts execute
    window.addEventListener('keydown', handleGlobalKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleGlobalKeyDown, { capture: true });
  }, [isCommandPaletteOpen]);

  /* Cmd+Shift+B and the remote blackout endpoint both land here, so all three
     ways of blacking out go through the same store field. */
  useEffect(() => {
    if (!window.BSP?.onBlackoutToggle) return;
    return window.BSP.onBlackoutToggle(() => useAppStore.getState().setBlackout());
  }, []);

  /* The phone's FS/LT buttons, for the same reason: the store decides what the
     audience screen is doing and pushes it outward, so the main process asks
     rather than writes. NDI's per-feed render modes are a separate setting and
     are never touched from here. */
  useEffect(() => {
    if (!window.BSP?.display?.onOutputMode) return;
    return window.BSP.display.onOutputMode((mode) => useAppStore.getState().setOutputMode(mode));
  }, []);

  /* FX from the phone lands in the same store the desk's FX panel writes, so a
     duration chosen on a phone is the duration the desk shows — and the value
     it pushes back is what the phone's buttons light up with. */
  useEffect(() => {
    if (!window.BSP?.display?.onFxSettings) return;
    return window.BSP.display.onFxSettings((patch) => useAppStore.getState().setFxSettings(patch));
  }, []);

  /* The phone's Strong's numbers are asked for here because this window is
     where the tagging table lives. Answering from anywhere else would be a
     second opinion about which word carries which number. */
  useEffect(() => {
    const bridge = window.BSP?.lexicon;
    if (!bridge?.onRemoteRequest || !bridge.replyRemoteRequest) return;
    return bridge.onRemoteRequest((request) => {
      if (!request || !request.id) return;
      if (request.kind === 'annotate') {
        const verses = Array.isArray(request.payload?.verses) ? request.payload.verses : [];
        bridge.replyRemoteRequest?.(request.id, verses.map((verse: { text?: string; book?: string }) => (
          annotateTextWithStrongsSync(String(verse?.text || ''), String(verse?.book || '')).map((token) => ({
            word: token.word,
            code: token.strongs?.strongs ?? null,
            entry: token.strongs ?? null,
          }))
        )));
        return;
      }
      if (request.kind === 'lookup') {
        bridge.replyRemoteRequest?.(request.id, lookupStrongsEntry(String(request.payload?.code || '')));
      }
    });
  }, []);

  useBroadcastSync();
  // Feeds the stage display's zones: current, next, song cue and messages.
  useStageSync();
  // Tells the desk when a monitor unplug takes an output down, and when it returns.
  useOutputNotices();
  useStoreSync();
  // Carries dock moves asked for in a popped-out window into this one's panels.
  useBibleSyncBridge();
  useSongSyncBridge();
  useMessageSyncBridge();

  useEffect(() => {
    if (!window.BSP?.display?.sendState) return;
    const sendState = () => {
      const state = useAppStore.getState();
      const isStudio = state.display.mode === 'studio';
      const rawTheme = ensureTheme((isStudio && state.liveTheme) ? state.liveTheme : state.activeTheme);
      const effectiveTheme = resolveEffectiveTheme(rawTheme, state.display.currentScene?.type) || rawTheme;
      const effectiveOutputMode = resolveEffectiveOutputMode(state.display.currentScene, state.display);
      window.BSP.display.sendState(sanitizeForIpc({
        scene: state.display.currentScene,
        outputMode: effectiveOutputMode,
        theme: effectiveTheme,
        /* Only a room announcement travels. Operator notices live in
           `state.notice` and are deliberately absent from this payload. */
        activeAlert: state.activeAlert,
        blackout: state.display.blackout,
        showStandbyBrand: state.showStandbyBrand,
        standbyMedia: state.standbyMedia,
        /* The logo screen holds what is on air: display surfaces must paint the
           logo instead of the scene, and NDI feeds must not carry it. */
        logoActive: state.logoActive,
        transcription: state.transcription.text,
        /* Only a program transport travels: a clip cued in preview has not
           reached the audience, and seeking it must not move what is on air. */
        videoTransport: state.display.videoTransport.target === 'program'
          ? state.display.videoTransport
          : null,
        fxAnimation: state.fxSettings,
        ...displayFieldsFor(effectiveTheme, effectiveOutputMode),
        ...backgroundFieldsFor(state.display.currentScene, effectiveTheme, effectiveOutputMode),
      })).then((nextState) => {
        useAppStore.getState().setOutputStatus({
          updatedAt: nextState?.updatedAt || Date.now(),
        });
      }).catch(() => {});
    };
    sendState();
    const unsubscribe = useAppStore.subscribe((state, prev) => {
      if (
        state.display.currentScene !== prev.display.currentScene ||
        state.display.mode !== prev.display.mode ||
        state.display.outputMode !== prev.display.outputMode ||
        state.display.bibleOutputMode !== prev.display.bibleOutputMode ||
        state.display.songOutputMode !== prev.display.songOutputMode ||
        state.activeTheme !== prev.activeTheme ||
        state.liveTheme !== prev.liveTheme ||
        state.fxSettings !== prev.fxSettings ||
        state.activeAlert !== prev.activeAlert ||
        state.display.blackout !== prev.display.blackout ||
        state.showStandbyBrand !== prev.showStandbyBrand ||
        state.standbyMedia !== prev.standbyMedia ||
        state.logoActive !== prev.logoActive ||
        state.transcription.text !== prev.transcription.text ||
        state.display.videoTransport !== prev.display.videoTransport ||
        // Opening the output window has to push current state at it, or the
        // display shows a stale background until something else changes.
        state.display.isExternalDisplayActive !== prev.display.isExternalDisplayActive
      ) {
        sendState();
      }
    });
    return unsubscribe;
  }, []);

  return (
    <div className="app-shell">
      <TitleBar />
      <UpdateBanner />
      <div className="app-body">
        <div className="app-main">
          <DockHost />
        </div>
      </div>
      <StatusBar />
      {/* The crew's line to the desk, from a button that is always there. */}
      <CrewChatCard />
      <SettingsModal />
      <SlideEditorModal />
      <ThemeStudioModal />
      <CommandPaletteModal isOpen={isCommandPaletteOpen} onClose={() => setIsCommandPaletteOpen(false)} />
      <KeyboardShortcutsModal isOpen={isShortcutsOpen} onClose={closeShortcuts} />
      <WorkspaceBridge />
      {/* One notification surface for the whole app. It reads activeAlert and
          the notice list out of the store itself. */}
      <NoticeStack />
      <ThemeTransitionOverlay />
    </div>
  );
}
