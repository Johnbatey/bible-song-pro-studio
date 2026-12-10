import { useCallback, useEffect, useRef } from 'react';
import { DockviewReact, type DockviewApi, type DockviewReadyEvent, type DockviewTheme } from 'dockview-react';
import { useAppStore } from '../../stores/appStore';
import { DOCK_COMPONENTS, DOCKS, getDockTitle, type DockId } from './docks';
import { getDockApi, setDockApi, toggleDock, openDock } from './dockController';
import { DockTab } from './DockTab';
import { DockEmptyState } from './DockEmptyState';
import { useI18n } from '../../../i18n/useI18n';

const LAYOUT_KEY = 'bsp_dockLayout';

/**
 * Colours come from the app's own tokens via the .bsp-dock class in global.css;
 * this object only carries the behavioural bits dockview reads in JS.
 */
const BSP_THEME: DockviewTheme = {
  name: 'bsp',
  className: 'bsp-dock',
  colorScheme: 'dark',
  gap: 4,
  dndPanelOverlay: 'group',
};

/**
 * Reproduces the fixed layout the app shipped with, so a first run (or a reset)
 * lands somewhere familiar rather than on an empty grid.
 */
const DEFAULT_LAYOUT_JSON = {
  grid: {
    root: {
      type: 'branch',
      data: [
        {
          type: 'branch',
          data: [
            {
              type: 'branch',
              data: [
                {
                  type: 'leaf',
                  data: {
                    views: ['transcript'],
                    activeView: 'transcript',
                    id: '1',
                  },
                  size: 291.3333333333333,
                },
                {
                  type: 'leaf',
                  data: {
                    views: ['bible', 'songs'],
                    activeView: 'bible',
                    id: '3',
                  },
                  size: 719.3333333333334,
                },
                {
                  type: 'leaf',
                  data: {
                    views: ['output'],
                    activeView: 'output',
                    id: '5',
                  },
                  size: 653.3333333333334,
                },
              ],
              size: 504,
            },
            {
              type: 'branch',
              data: [
                {
                  type: 'leaf',
                  data: {
                    views: ['messages'],
                    activeView: 'messages',
                    id: '2',
                  },
                  size: 291,
                },
                {
                  type: 'leaf',
                  data: {
                    views: ['live'],
                    activeView: 'live',
                    id: '4',
                  },
                  size: 626,
                },
                {
                  type: 'leaf',
                  data: {
                    views: ['media'],
                    activeView: 'media',
                    id: '6',
                  },
                  size: 400,
                },
                {
                  type: 'leaf',
                  data: {
                    views: ['queue'],
                    activeView: 'queue',
                    id: '7',
                  },
                  size: 343,
                },
              ],
              size: 452,
            },
          ],
          size: 1672,
        },
      ],
      size: 960,
    },
    width: 1672,
    height: 960,
    orientation: 'HORIZONTAL',
  },
  panels: {
    transcript: {
      id: 'transcript',
      contentComponent: 'transcript',
      tabComponent: 'props.defaultTabComponent',
      title: 'Live transcript',
    },
    bible: {
      id: 'bible',
      contentComponent: 'bible',
      tabComponent: 'props.defaultTabComponent',
      title: 'Bible',
    },
    songs: {
      id: 'songs',
      contentComponent: 'songs',
      tabComponent: 'props.defaultTabComponent',
      title: 'Songs',
    },
    output: {
      id: 'output',
      contentComponent: 'output',
      tabComponent: 'props.defaultTabComponent',
      title: 'Output',
    },
    messages: {
      id: 'messages',
      contentComponent: 'messages',
      tabComponent: 'props.defaultTabComponent',
      title: 'Announce',
    },
    live: {
      id: 'live',
      contentComponent: 'live',
      tabComponent: 'props.defaultTabComponent',
      title: 'Live',
    },
    media: {
      id: 'media',
      contentComponent: 'media',
      tabComponent: 'props.defaultTabComponent',
      title: 'Media',
    },
    queue: {
      id: 'queue',
      contentComponent: 'queue',
      tabComponent: 'props.defaultTabComponent',
      title: 'Queue',
    },
  },
  activeGroup: '4',
};

function buildDefaultLayout(api: DockviewApi) {
  try {
    api.fromJSON(DEFAULT_LAYOUT_JSON as any);
  } catch {
    // If deserialization fails, fallback to fresh API clears
  }
  /* A dock in a window of its own is not part of this layout. Rebuilding it
     here put a second copy of the panel on screen — its own state beside the
     popout's — and the operator had closed it in this window on purpose. */
  for (const id of useAppStore.getState().poppedOutDockIds) {
    api.getPanel(id)?.api.close();
  }
}

export function DockHost() {
  const apiRef = useRef<DockviewApi | null>(null);
  const setOpenDockIds = useAppStore((s) => s.setOpenDockIds);
  const setPoppedOutDockIds = useAppStore((s) => s.setPoppedOutDockIds);
  const openDockIds = useAppStore((s) => s.openDockIds);
  const setVisibleDockIds = useAppStore((s) => s.setVisibleDockIds);
  const { locale } = useI18n();

  const syncOpenDocks = useCallback((api: DockviewApi) => {
    const ids = api.panels.map((p) => p.id);
    setOpenDockIds(ids);
    /* Open and in front are not the same thing: a dock tabbed behind another
       is in `panels` and nowhere in the operator's view. Anything that hides
       itself rather than sit on top of a dock — the crew launcher, which would
       land on the dock's reply composer — has to read what is in front. */
    setVisibleDockIds(
      api.groups
        .map((group) => group.activePanel?.id)
        .filter((id): id is string => Boolean(id)),
    );
    // Keep the native Electron menu checkmarks in sync. Guarded so the
    // web-browser dev fallback (no BSP bridge) is a silent no-op.
    window.BSP?.dock?.syncMenu(ids);
  }, [setOpenDockIds, setVisibleDockIds]);

  /* Re-apply localized titles when the operator changes UI language. */
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    for (const panel of api.panels) {
      const title = getDockTitle(panel.id);
      if (panel.title !== title) panel.api.setTitle(title);
    }
  }, [locale, openDockIds]);

  const onReady = useCallback((event: DockviewReadyEvent) => {
    const api = event.api;
    apiRef.current = api;
    setDockApi(api);

    const saved = localStorage.getItem(LAYOUT_KEY);
    let restored = false;
    if (saved) {
      try {
        api.fromJSON(JSON.parse(saved));
        restored = api.panels.length > 0;
      } catch {
        // A layout saved against an older set of dock ids throws here. Falling
        // back is the whole point — a stale layout must never white-screen the
        // app — so drop it and rebuild.
        localStorage.removeItem(LAYOUT_KEY);
        api.clear();
      }
    }
    // On first launch, start with empty workspace canvas so the user sees the
    // DockEmptyState welcome canvas and can choose "Start from default layout"
    // or open individual panels.
    // (Restoring previous user arrangement continues to work whenever saved layout exists).
    // This is a decision, not an omission: verify-operator-layout asserts that a
    // launch with no saved layout reaches the welcome canvas with zero dock tabs,
    // that the canvas rebuilds the shipped arrangement, and that the next launch
    // restores it. Building a layout here would fail that check by design.

    /* Titles come from DOCKS, not from the saved file.
     *
     * dockview serialises each panel's title along with the arrangement, and
     * fromJSON restores it verbatim — so a panel renamed in a later build kept
     * the name it had on the day the operator last moved a splitter. Renaming
     * Scripture to Bible would have reached nobody who had ever arranged their
     * workspace, which is everybody.
     *
     * The id is the identity and the title is derived from it, so this simply
     * restates the current one. The arrangement itself is untouched. */
    for (const panel of api.panels) {
      const title = getDockTitle(panel.id);
      if (panel.title !== title) panel.api.setTitle(title);
    }

    api.onUnhandledDragOver((e) => {
      const nativeEvent = e.nativeEvent as DragEvent;
      const types = nativeEvent?.dataTransfer?.types;
      const isDockDrag = types ? Array.from(types).includes('application/bsp-dock-id') : false;
      if (isDockDrag) {
        e.accept();
      }
    });

    /* Bringing another tab in a group to the front leaves the panel list
       unchanged, so the sync above is not listening to it yet. */
    api.onDidActivePanelChange(() => syncOpenDocks(api));

    api.onDidDrop((event) => {
      const nativeEvent = event.nativeEvent as DragEvent;
      const dockId = nativeEvent?.dataTransfer?.getData('application/bsp-dock-id') as DockId | undefined;

      if (!dockId || !DOCKS.some((d) => d.id === dockId)) return;

      const existing = api.getPanel(dockId);
      if (!existing) {
        const dir =
          event.position === 'top'
            ? 'above'
            : event.position === 'bottom'
              ? 'below'
              : event.position === 'left'
                ? 'left'
                : event.position === 'right'
                  ? 'right'
                  : 'within';
        api.addPanel({
          id: dockId,
          component: dockId,
          title: getDockTitle(dockId),
          position: event.group ? { referenceGroup: event.group, direction: dir } : undefined,
        });
      } else if (event.group) {
        existing.api.moveTo({ group: event.group, position: event.position === 'center' ? undefined : event.position });
      }

      if (window.BSP?.dock?.closePopout) {
        void window.BSP.dock.closePopout(dockId);
      }
    });

    syncOpenDocks(api);
  }, [syncOpenDocks]);

  // Persist on any structural change. Debounced because dragging a splitter
  // fires this continuously.
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    let timer: number | undefined;

    const disposable = api.onDidLayoutChange(() => {
      syncOpenDocks(api);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        try {
          localStorage.setItem(LAYOUT_KEY, JSON.stringify(api.toJSON()));
        } catch {
          // Serialising a layout mid-teardown can throw; the next change saves.
        }
      }, 250);
    });

    return () => {
      window.clearTimeout(timer);
      disposable.dispose();
    };
  }, [syncOpenDocks]);

  useEffect(() => () => setDockApi(null), []);

  // Subscribe to native-menu events. The main process sends a dock id when
  // the user clicks a Dock menu item, and a reset signal for Reset Layout.
  // Returns are cleanup functions so React removes the listeners on unmount.
  useEffect(() => {
    const unsubToggle = window.BSP?.dock?.onToggle((id: string) => {
      if (useAppStore.getState().poppedOutDockIds.includes(id)) {
        void window.BSP?.dock?.focusPopout?.(id);
        return;
      }
      toggleDock(id as DockId);
    });
    const unsubReset = window.BSP?.dock?.onResetLayout(() => {
      resetDockLayout();
    });
    /* A popped-out dock has no layout of its own, so a button there that opens
       another dock asks this window to do it. */
    const unsubReveal = window.BSP?.dock?.onReveal?.((id: string) => {
      if (!DOCKS.some((d) => d.id === id)) return;
      openDock(id as DockId);
    });
    return () => {
      unsubToggle?.();
      unsubReset?.();
      unsubReveal?.();
    };
  }, []);

  /* Docks whose popout closed with Close Window, not Close: the panel is gone
     on purpose, so docking it back here would undo the operator's click. Main
     keeps the list, because the window that asked is the one that closed. */
  const discardedPopoutsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const apply = (ids: string[], closed: string[] = []) => {
      for (const id of closed) discardedPopoutsRef.current.add(id);
      const prev = useAppStore.getState().poppedOutDockIds;
      setPoppedOutDockIds(ids);
      const api = apiRef.current;
      if (!api) return;
      for (const id of ids) {
        /* Popped out again, so the earlier Close Window no longer applies. */
        discardedPopoutsRef.current.delete(id);
        const panel = api.getPanel(id);
        if (panel) panel.api.close();
      }
      for (const id of prev) {
        if (ids.includes(id) || discardedPopoutsRef.current.has(id)) continue;
        openDock(id as DockId);
      }
    };
    void window.BSP?.dock?.listPopouts?.().then((ids) => {
      if (Array.isArray(ids)) apply(ids);
    });
    return window.BSP?.dock?.onPopoutsChanged?.((ids, closed) => {
      apply(Array.isArray(ids) ? ids : [], Array.isArray(closed) ? closed : []);
    });
  }, [setPoppedOutDockIds]);

  const isWorkspaceLocked = useAppStore((s) => s.isWorkspaceLocked);
  const isEmpty = openDockIds.length === 0;

  return (
    <div className="dock-stage">
      <DockviewReact
        className={`bsp-dock-root ${isWorkspaceLocked ? 'bsp-dock-locked' : ''}`}
        components={DOCK_COMPONENTS}
        theme={BSP_THEME}
        onReady={onReady}
        defaultTabComponent={DockTab}
        singleTabMode="fullwidth"
        disableDnd={isWorkspaceLocked}
        disableFloatingGroups={isWorkspaceLocked}
        floatingGroupDragHandle="titlebar"
        floatingGroupBounds="boundedWithinViewport"
      />
      {isEmpty && <DockEmptyState onRestoreLayout={resetDockLayout} />}
    </div>
  );
}

/** Throws away the saved tree and rebuilds the shipped arrangement. */
export function resetDockLayout() {
  localStorage.removeItem(LAYOUT_KEY);
  useAppStore.getState().setMode('basic');
  const api = getDockApi();
  if (!api) return;
  api.clear();
  buildDefaultLayout(api);
}

export { DOCKS };
export type { DockId };
