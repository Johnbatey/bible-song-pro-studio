import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { useAppStore } from '../stores/appStore';
import { useMediaLibrary } from '../hooks/useMediaLibrary';
import type { MediaFolder, MediaItem, Scene } from '../types';
import { type, fontWeight } from '../styles/type';
import { Block, BlockButton } from './Block';
import { MediaTransport } from './MediaTransport';
import { TallyBadge } from './TallyBadge';
import { useBarPosition, MoveBarButton } from '../hooks/useBarPosition';
import { useI18n } from '../../i18n/useI18n';

/* No Backgrounds block here. Solid and gradient grounds are the Themes
   panel's job; this panel is the media library, and it gets the whole pane. */

function formatSize(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function MediaPanel() {
  const { t } = useI18n();
  const projectScene = useAppStore((s) => s.projectScene);
  const pushNotice = useAppStore((s) => s.notify);
  const currentScene = useAppStore((s) => s.display.currentScene);
  const previewScene = useAppStore((s) => s.display.previewScene);
  const clearProgram = useAppStore((s) => s.clearProgram);
  const isStudio = useAppStore((s) => s.display.mode === 'studio');
  const setVideoTransportTarget = useAppStore((s) => s.setVideoTransportTarget);
  const standbyMedia = useAppStore((s) => s.standbyMedia);
  const setStandbyMedia = useAppStore((s) => s.setStandbyMedia);
  const doubleClickToGoLive = useAppStore((s) => s.doubleClickToGoLive);
  const fxSettings = useAppStore((s) => s.fxSettings);
  const { position: barPosition, move: moveBar } = useBarPosition('bsp_mediaBarPosition');

  /* The transport belongs to whichever surface is actually holding a video.
     Program wins: if a clip is on air, that is the one the operator needs the
     controls for. A clip only cued in Studio is the next best claim. Images
     get no transport at all — there is nothing to scrub. */
  const isVideoScene = (scene: Scene | null) =>
    scene?.background?.type === 'video' && Boolean(scene.background.mediaUrl);
  const transportTarget: 'program' | 'preview' | null =
    isVideoScene(currentScene) ? 'program' : isVideoScene(previewScene) ? 'preview' : null;

  /* Which library entry each surface is holding. A scene stores the media's
     own url, so that is the identity to match on — not the scene id, which is
     stamped with the moment of the take and differs every time the same clip
     is sent. Matching the url also catches the clip when it is riding under a
     song or a scripture slide: it is on the screen either way, and a library
     that only lit up for `type: 'media'` scenes would be lying about air. */
  const mediaUrlOf = (scene: Scene | null) => {
    const bg = scene?.background;
    if (!bg || (bg.type !== 'image' && bg.type !== 'video')) return null;
    return bg.mediaUrl || null;
  };
  const programUrl = mediaUrlOf(currentScene);
  const previewUrl = mediaUrlOf(previewScene);

  useEffect(() => {
    setVideoTransportTarget(transportTarget);
  }, [transportTarget, setVideoTransportTarget]);

  /* Shared with the theme editor's and the Songs panel's background pickers —
     an import here has to show up there without a reload. */
  const { items, folders, refresh } = useMediaLibrary();
  const [baseUrl, setBaseUrl] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ item: MediaItem; x: number; y: number } | null>(null);
  const [mutedMediaIds, setMutedMediaIds] = useState<Record<string, boolean>>({});
  const [hoveredMediaId, setHoveredMediaId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  /* Which bin the sidebar is showing: a type bin ('image'/'video') filters by
     what the file is, any other value is the id of a folder the operator made.
     Nothing is stored twice — the quick type dropdown writes this same value. */
  const [activeBin, setActiveBin] = useState<'all' | 'image' | 'video' | string>('all');
  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<{ id: string; name: string } | null>(null);
  const typeFilter: 'all' | 'image' | 'video' =
    activeBin === 'image' || activeBin === 'video' ? activeBin : 'all';
  const [isTypeFilterOpen, setIsTypeFilterOpen] = useState(false);
  const typeFilterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isTypeFilterOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (typeFilterRef.current && !typeFilterRef.current.contains(e.target as Node)) {
        setIsTypeFilterOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [isTypeFilterOpen]);

  const activeFolder = useMemo(
    () => folders.find((folder) => folder.id === activeBin) ?? null,
    [folders, activeBin],
  );
  /* Where an import lands: the folder being looked at, if it is one. */
  const activeFolderId = activeFolder ? activeFolder.id : undefined;

  const binItems = useMemo(() => {
    if (activeBin === 'image' || activeBin === 'video') return items.filter((item) => item.type === activeBin);
    if (activeBin !== 'all') return items.filter((item) => item.folderId === activeBin);
    return items;
  }, [items, activeBin]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return binItems;
    return binItems.filter((item) => (
      item.name.toLowerCase().includes(q)
      || (item.sourcePath ? item.sourcePath.toLowerCase().includes(q) : false)
    ));
  }, [binItems, searchQuery]);

  const imageCount = useMemo(() => items.filter((i) => i.type === 'image').length, [items]);
  const videoCount = useMemo(() => items.filter((i) => i.type === 'video').length, [items]);
  const folderCount = (id: string) => items.filter((item) => item.folderId === id).length;

  const [mediaFits, setMediaFits] = useState<Record<string, 'contain' | 'cover' | 'fill'>>(() => {
    try {
      const saved = localStorage.getItem('bsp_media_fits');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const getMediaFit = (item: MediaItem): 'contain' | 'cover' | 'fill' => {
    return mediaFits[item.id] || item.fit || 'contain';
  };

  /* An operator notice, not a room announcement — "Imported 1 file" has no
     business on the projector. */
  const notify = (text: string, type: 'info' | 'warning' = 'info') => {
    pushNotice({ id: `media-${Date.now()}`, text, type, duration: 4, animation: 'slideDown' });
  };

  const updateMediaFit = (item: MediaItem, fit: 'contain' | 'cover' | 'fill') => {
    const updated = { ...mediaFits, [item.id]: fit };
    setMediaFits(updated);
    try {
      localStorage.setItem('bsp_media_fits', JSON.stringify(updated));
    } catch {}

    // If currently live on Program or cued on Preview, update scene transform dynamically
    if (isSceneUsingItem(currentScene, item) && currentScene) {
      setCurrentScene({
        ...currentScene,
        background: {
          ...(currentScene.background || { type: item.type, mediaUrl: item.url, mediaType: item.type }),
          fit,
        },
      });
    }
    if (isSceneUsingItem(previewScene, item) && previewScene) {
      setPreviewScene({
        ...previewScene,
        background: {
          ...(previewScene.background || { type: item.type, mediaUrl: item.url, mediaType: item.type }),
          fit,
        },
      });
    }

    const fitLabels: Record<'contain' | 'cover' | 'fill', string> = {
      contain: 'Fit to Screen',
      cover: 'Fill (Zoom & Crop)',
      fill: 'Stretch to Fit',
    };
    notify(`${item.name}: ${fitLabels[fit]}`);
  };

  useEffect(() => {
    window.BSP?.media?.baseUrl().then(setBaseUrl).catch(() => {});
  }, []);

  /* For this panel's own <img>/<video> thumbnails, which need a real origin
     now. What gets stored on a scene is the relative path — see below. */
  const absoluteUrl = (item: MediaItem) => `${baseUrl}${item.url}`;

  const applyImportResult = (result: { ok: boolean; items: MediaItem[]; errors: string[]; canceled?: boolean } | null) => {
    if (!result || result.canceled) return;
    if (result.items.length > 0) {
      notify(`Imported ${result.items.length} file${result.items.length === 1 ? '' : 's'}`);
      refresh();
    }
    if (result.errors?.length) notify(result.errors[0], 'warning');
  };

  const handlePick = async () => {
    setBusy(true);
    try {
      applyImportResult(await window.BSP?.media?.pick(activeFolderId).catch(() => null) ?? null);
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = async (files: File[]) => {
    if (files.length === 0) return;
    // webUtils.getPathForFile (via preload) — File.path was removed in Electron 32
    const paths = files.map((file) => window.BSP?.media?.pathForFile(file) || '').filter(Boolean);
    if (paths.length === 0) {
      notify('Could not read the dropped files — use the Import button instead.', 'warning');
      return;
    }
    setBusy(true);
    try {
      applyImportResult(await window.BSP?.media?.import(paths, activeFolderId).catch(() => null) ?? null);
    } finally {
      setBusy(false);
    }
  };

  const setCurrentScene = useAppStore((s) => s.setCurrentScene);
  const setPreviewScene = useAppStore((s) => s.setPreviewScene);

  const isSceneUsingItem = (scene: Scene | null, item: MediaItem) => {
    if (!scene) return false;
    const bgUrl = scene.background?.mediaUrl;
    if (!bgUrl) return false;
    return bgUrl === item.url || bgUrl === absoluteUrl(item);
  };

  /* Removes the entry, not the operator's file. The library only ever pointed
     at it, so deleting it here would destroy something the app does not own.
     If the item is currently on Program or Preview, clear it immediately. */
  const handleRemove = async (item: MediaItem) => {
    const result = await window.BSP?.media?.remove(item.id).catch(() => null);
    if (result?.ok) {
      if (standbyMedia?.url === item.url) {
        setStandbyMedia(null);
      }
      if (isSceneUsingItem(currentScene, item)) {
        if (currentScene?.type === 'media') {
          setCurrentScene(null);
        } else if (currentScene) {
          setCurrentScene({ ...currentScene, background: undefined });
        }
      }
      if (isSceneUsingItem(previewScene, item)) {
        if (previewScene?.type === 'media') {
          setPreviewScene(null);
        } else if (previewScene) {
          setPreviewScene({ ...previewScene, background: undefined });
        }
      }
      refresh();
    } else {
      notify(result?.error || 'Could not remove that entry', 'warning');
    }
  };

  const handleToggleStandby = (item: MediaItem) => {
    if (standbyMedia?.url === item.url) {
      setStandbyMedia(null);
      notify(t('settings.output.resetDefaultStandby') || 'Restored default standby cover');
    } else {
      setStandbyMedia({ url: item.url, type: item.type, name: item.name });
      notify(`${t('media.setStandby')}: ${item.name}`);
    }
  };

  const handleRelink = async (item: MediaItem) => {
    const result = await window.BSP?.media
      ?.pickRelink(item.id, item.sourcePath || '', item.name)
      .catch(() => null);
    if (!result || result.canceled) return;
    if (result.ok) {
      notify(`Relinked ${item.name}`);
      refresh();
    } else {
      notify(result.error || 'Could not relink that file', 'warning');
    }
  };

  const handleReveal = async (item: MediaItem) => {
    if (!item.sourcePath) {
      notify('That entry has no file path to show.', 'warning');
      return;
    }
    const result = await window.BSP?.media?.reveal(item.sourcePath).catch(() => null);
    if (!result?.ok) notify(result?.error || 'Could not show that file', 'warning');
  };

  /* ── Folders ──────────────────────────────────────────────────────────
     A bin is a label in the library's index: the operator's files are never
     moved, and removing a bin hands its media back to Unfiled rather than
     deleting anything. */
  const handleCreateFolder = async () => {
    const name = (newFolderName || '').trim();
    if (!name) { setNewFolderName(null); return; }
    const result = await window.BSP?.media?.createFolder(name).catch(() => null);
    if (result?.ok && result.folder) {
      setNewFolderName(null);
      setActiveBin(result.folder.id);
      refresh();
      notify(`Added folder "${result.folder.name}"`);
    } else {
      notify(result?.error || 'Could not add that folder', 'warning');
    }
  };

  const handleRenameFolder = async () => {
    if (!renamingFolder) return;
    const result = await window.BSP?.media?.renameFolder(renamingFolder.id, renamingFolder.name).catch(() => null);
    if (result?.ok) {
      setRenamingFolder(null);
      refresh();
    } else {
      notify(result?.error || 'Could not rename that folder', 'warning');
    }
  };

  const handleDeleteFolder = async (folder: MediaFolder) => {
    const result = await window.BSP?.media?.removeFolder(folder.id).catch(() => null);
    if (!result?.ok) {
      notify(result?.error || 'Could not remove that folder', 'warning');
      return;
    }
    if (activeBin === folder.id) setActiveBin('all');
    refresh();
    notify(result.freed
      ? `Removed "${folder.name}" — ${result.freed} item${result.freed === 1 ? '' : 's'} back in Unfiled`
      : `Removed "${folder.name}"`);
  };

  const handleMoveToFolder = async (item: MediaItem, folderId: string | null) => {
    const result = await window.BSP?.media?.move(item.id, folderId).catch(() => null);
    if (!result?.ok) {
      notify(result?.error || 'Could not move that item', 'warning');
      return;
    }
    const where = folderId ? folders.find((folder) => folder.id === folderId)?.name || 'folder' : 'Unfiled';
    refresh();
    notify(`${item.name} → ${where}`);
  };

  /* One menu at a time, and any click or Escape anywhere closes it. */
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const sendMedia = (item: MediaItem, opts: { direct?: boolean } = {}) => {
    /* Nothing reaches the screen the operator has not seen. A missing file
       would take a black frame to air, so the take is refused and the fix is
       named instead. */
    if (item.missing) {
      notify(`${item.name} is not at its saved location. Right-click it to relink.`, 'warning');
      return;
    }

    const isLive = isSceneUsingItem(currentScene, item);
    const isCued = isSceneUsingItem(previewScene, item);

    // Clicking an active media item again clears it from display (matching slide presentation behavior)
    if (!opts.direct) {
      if (isStudio) {
        if (isCued) {
          setPreviewScene(null);
          return;
        }
        if (isLive) {
          clearProgram();
          return;
        }
      } else if (isLive) {
        clearProgram();
        return;
      }
    }

    const scene: Scene = {
      id: `media-${item.id}-${Date.now()}`,
      name: item.name,
      type: 'media',
      content: { text: '' },
      background: {
        type: item.type,
        /* Server-relative on purpose. This is persisted with the scene, and
           an absolute URL would pin the saved library to whatever port the
           server happened to hold the day it was added. Whoever renders the
           scene supplies the origin. */
        mediaUrl: item.url,
        mediaType: item.type,
        fit: getMediaFit(item),
        loop: true,
        muted: Boolean(mutedMediaIds[item.id]),
        opacity: 1,
      },
      transition: {
        type: fxSettings.transitionType,
        duration: fxSettings.duration,
        easing: 'ease',
        animateBackground: fxSettings.animateBackground,
      },
      animateBackground: fxSettings.animateBackground,
    };
    projectScene(scene, { direct: opts.direct });
  };

  /* Whole-panel drop. The dashed box that used to sit here took a fifth of
     the pane to mark a target the operator had to aim at; the panel itself is
     the target now, and the only time the invitation is drawn is when there is
     nothing in the library to draw instead.

     dragenter/dragleave fire for every child the pointer crosses, so a depth
     counter — not a boolean — decides when the drag has really left. */
  const dragDepth = useRef(0);

  const onDragEnter = (e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepth.current += 1;
    setIsDragging(true);
  };
  const onDragOver = (e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setIsDragging(false);
  };
  const onDropAnywhere = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setIsDragging(false);
    handleDrop(Array.from(e.dataTransfer.files || []));
  };

  /* Built once and rendered into whichever end is active — the same single
     element in both places, so the transport keeps its clock and its drag
     across a move rather than remounting into a second copy. */
  const toolbar = (
    <div className="blk blk--bar">
      <div style={styles.controlsRow}>
        <BlockButton onClick={handlePick} disabled={busy}>
          {busy ? t('panel.importing') : t('media.import')}
        </BlockButton>
        {transportTarget && <MediaTransport />}
        <span style={{ marginLeft: 'auto' }}>
          <MoveBarButton
            position={barPosition}
            onMove={moveBar}
            label="Media"
            style={styles.moveBtn}
          />
        </span>
      </div>
    </div>
  );

  return (
    <div className="blk-col" style={{ height: '100%', minHeight: 0 }}>
      {barPosition === 'top' && toolbar}

      <Block
        className="blk-fill"
        title={t('media.title')}
        subtitle={t('media.inLibrary', { count: items.length })}
      >
      <div style={{ display: 'flex', gap: 10, alignItems: 'stretch', minHeight: '100%' }}>
        {/* The bins. Images and Videos are the two the room always asks for;
            the folders under them are the operator's own, added and filed into
            from this list so a service's media is organised without leaving
            the panel. */}
        <aside
          style={{
            width: 140,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
            paddingRight: 8,
            marginBottom: 16,
            borderRight: '1px solid var(--border-primary)',
          }}
        >
          {([
            { key: 'all' as const, label: 'All media', count: items.length },
            { key: 'image' as const, label: 'Images', count: imageCount },
            { key: 'video' as const, label: 'Videos', count: videoCount },
          ]).map((bin) => {
            const on = activeBin === bin.key;
            return (
              <button
                key={bin.key}
                type="button"
                onClick={() => setActiveBin(bin.key)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 4,
                  width: '100%',
                  padding: '5px 6px',
                  background: on ? 'var(--accent-dim, rgba(255, 85, 0, 0.12))' : 'transparent',
                  border: 'none',
                  borderRadius: 'var(--radius-sm)',
                  color: on ? 'var(--accent, #FF5500)' : 'var(--text-secondary, #C8C7CB)',
                  fontWeight: on ? 600 : 400,
                  fontSize: 11,
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{bin.label}</span>
                <span style={{ fontSize: 10, color: 'var(--text-mute)', flexShrink: 0 }}>{bin.count}</span>
              </button>
            );
          })}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              margin: '10px 0 2px',
              padding: '0 6px',
            }}
          >
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: 'var(--ls-caps)',
                textTransform: 'uppercase',
                color: 'var(--text-dim)',
              }}
            >
              Folders
            </span>
            <button
              type="button"
              title="New folder"
              onClick={() => setNewFolderName((draft) => (draft === null ? '' : null))}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-dim)',
                cursor: 'pointer',
                fontSize: 13,
                lineHeight: 1,
                padding: '0 2px',
              }}
            >
              +
            </button>
          </div>

          {newFolderName !== null && (
            <input
              autoFocus
              value={newFolderName}
              placeholder="Folder name"
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateFolder();
                if (e.key === 'Escape') setNewFolderName(null);
              }}
              onBlur={() => { if (!newFolderName.trim()) setNewFolderName(null); }}
              style={{
                width: '100%',
                margin: '2px 0',
                padding: '4px 6px',
                background: 'var(--bsp-raised)',
                border: '1px solid var(--accent)',
                borderRadius: 'var(--radius-sm)',
                color: 'var(--text-primary)',
                fontSize: 11,
                outline: 'none',
              }}
            />
          )}

          {folders.length === 0 && newFolderName === null && (
            <div style={{ padding: '2px 6px', fontSize: 10, lineHeight: 1.5, color: 'var(--text-mute)' }}>
              None yet — + adds one
            </div>
          )}

          {folders.map((folder) => (
            renamingFolder?.id === folder.id ? (
              <input
                key={folder.id}
                autoFocus
                value={renamingFolder.name}
                onChange={(e) => setRenamingFolder({ id: folder.id, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleRenameFolder();
                  if (e.key === 'Escape') setRenamingFolder(null);
                }}
                onBlur={() => setRenamingFolder(null)}
                style={{
                  width: '100%',
                  padding: '4px 6px',
                  background: 'var(--bsp-raised)',
                  border: '1px solid var(--accent)',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--text-primary)',
                  fontSize: 11,
                  outline: 'none',
                }}
              />
            ) : (
              <div key={folder.id} style={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <button
                  type="button"
                  onClick={() => setActiveBin(folder.id)}
                  title={folder.name}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 4,
                    padding: '5px 6px',
                    background: activeBin === folder.id ? 'var(--accent-dim, rgba(255, 85, 0, 0.12))' : 'transparent',
                    border: 'none',
                    borderRadius: 'var(--radius-sm)',
                    color: activeBin === folder.id ? 'var(--accent, #FF5500)' : 'var(--text-secondary, #C8C7CB)',
                    fontWeight: activeBin === folder.id ? 600 : 400,
                    fontSize: 11,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{folder.name}</span>
                  <span style={{ fontSize: 10, color: 'var(--text-mute)', flexShrink: 0 }}>{folderCount(folder.id)}</span>
                </button>
                <button
                  type="button"
                  title="Rename folder"
                  onClick={() => setRenamingFolder({ id: folder.id, name: folder.name })}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-dim)',
                    cursor: 'pointer',
                    fontSize: 10,
                    padding: '2px 1px',
                    flexShrink: 0,
                  }}
                >
                  ✎
                </button>
                <button
                  type="button"
                  title="Remove folder (its media stays in the library)"
                  onClick={() => void handleDeleteFolder(folder)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-dim)',
                    cursor: 'pointer',
                    fontSize: 10,
                    padding: '2px 1px',
                    flexShrink: 0,
                  }}
                >
                  ✕
                </button>
              </div>
            )
          ))}
        </aside>

        <div
          onDragEnter={onDragEnter}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDropAnywhere}
          style={{ position: 'relative', flex: 1, minWidth: 0, minHeight: '100%' }}
        >
        {/* Drawn over the whole pane while a drag is in flight, so the target
            is unmistakable without costing anything at rest. */}
        {isDragging && (
          <div
            style={{
              position: 'absolute', inset: -4, zIndex: 5,
              border: '1px solid var(--accent)',
              background: 'var(--accent-dim)',
              borderRadius: 'var(--radius-md)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              pointerEvents: 'none',
            }}
          >
            <span
              style={{
                fontFamily: 'var(--font-signal)', fontSize: 11,
                letterSpacing: 'var(--ls-caps)', textTransform: 'uppercase',
                color: 'var(--accent)',
              }}
            >
              Drop to import
            </span>
          </div>
        )}

        {/* Library. Just the count — the tally lives on the card and nowhere
            else. The header used to repeat "Live · <name>" for the on-air clip,
            but the lit tile already says it with a lamp and a lit edge, and the
            same state announced twice is the one thing an operator has to stop
            and reconcile. */}
        <div className="section-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <span>
            {activeFolder ? activeFolder.name : activeBin === 'image' ? 'Images' : activeBin === 'video' ? 'Videos' : 'Media Library'}
            {' '}({binItems.length})
          </span>
          {filteredItems.length !== binItems.length && (
            <span style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 500 }}>
              Showing {filteredItems.length} of {binItems.length}
            </span>
          )}
        </div>

        {items.length > 0 && (
          <div style={{ marginBottom: 10, position: 'relative' }}>
            <div
              className="media-search-wrap"
              style={{
                display: 'flex',
                alignItems: 'center',
                background: 'var(--bsp-raised, #1D1B1C)',
                border: '1px solid var(--border-primary, #2A282A)',
                borderRadius: 5,
                padding: '2px 6px 2px 4px',
                height: 28,
                transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
              }}
            >
              {/* Type Filter Dropdown Trigger Button */}
              <div style={{ position: 'relative' }} ref={typeFilterRef}>
                <button
                  type="button"
                  onClick={() => setIsTypeFilterOpen((prev) => !prev)}
                  title={`Filter by type (${typeFilter === 'all' ? 'All' : typeFilter === 'image' ? 'Images' : 'Videos'})`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: typeFilter !== 'all' ? 'var(--accent-dim, rgba(235, 94, 40, 0.15))' : 'transparent',
                    border: 'none',
                    borderRadius: 3,
                    padding: '3px 4px',
                    marginRight: 4,
                    color: typeFilter !== 'all' ? 'var(--accent, #EB5E28)' : 'var(--text-dim, #717075)',
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                  onMouseEnter={(e) => {
                    if (typeFilter === 'all') e.currentTarget.style.color = 'var(--text-primary, #fff)';
                  }}
                  onMouseLeave={(e) => {
                    if (typeFilter === 'all') e.currentTarget.style.color = 'var(--text-dim, #717075)';
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
                  </svg>
                  <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ marginLeft: 2 }}>
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>

                {/* Filter Popover */}
                {isTypeFilterOpen && (
                  <div
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 4px)',
                      left: 0,
                      zIndex: 100,
                      background: 'var(--bg-elevated, #232225)',
                      border: '1px solid var(--border-primary, #333235)',
                      borderRadius: 6,
                      boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
                      padding: 4,
                      minWidth: 155,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                    }}
                  >
                    {[
                      { key: 'all' as const, label: 'All Media', count: items.length, icon: (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /><rect x="3" y="14" width="7" height="7" />
                        </svg>
                      )},
                      { key: 'image' as const, label: 'Images Only', count: imageCount, icon: (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" />
                        </svg>
                      )},
                      { key: 'video' as const, label: 'Videos Only', count: videoCount, icon: (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polygon points="23 7 16 12 23 17 23 7" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                        </svg>
                      )},
                    ].map((opt) => {
                      const isSelected = typeFilter === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => {
                            setActiveBin(opt.key);
                            setIsTypeFilterOpen(false);
                          }}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '5px 8px',
                            background: isSelected ? 'var(--accent-dim, rgba(235, 94, 40, 0.15))' : 'transparent',
                            color: isSelected ? 'var(--accent, #EB5E28)' : 'var(--text-secondary, #C8C7CB)',
                            border: 'none',
                            borderRadius: 4,
                            cursor: 'pointer',
                            fontSize: 11,
                            textAlign: 'left',
                            transition: 'background 0.12s ease',
                          }}
                          onMouseEnter={(e) => {
                            if (!isSelected) {
                              e.currentTarget.style.background = 'var(--bg-hover)';
                              e.currentTarget.style.color = 'var(--text-primary, #fff)';
                            }
                          }}
                          onMouseLeave={(e) => {
                            if (!isSelected) {
                              e.currentTarget.style.background = 'transparent';
                              e.currentTarget.style.color = 'var(--text-secondary, #C8C7CB)';
                            }
                          }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            {opt.icon}
                            <span>{opt.label}</span>
                          </span>
                          <span
                            style={{
                              fontSize: 10,
                              color: isSelected ? 'var(--accent, #EB5E28)' : 'var(--text-dim, #717075)',
                              background: isSelected ? 'rgba(235, 94, 40, 0.2)' : 'var(--bg-elevated)',
                              padding: '1px 5px',
                              borderRadius: 10,
                              minWidth: 16,
                              textAlign: 'center',
                            }}
                          >
                            {opt.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Search Glass Icon */}
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--text-dim, #717075)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ flexShrink: 0, marginRight: 4 }}
              >
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>

              {/* Search Input */}
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter media..."
                style={{
                  flex: 1,
                  background: 'transparent',
                  border: 'none',
                  outline: 'none',
                  color: 'var(--text-primary, #F5F4F2)',
                  fontSize: 11,
                  fontFamily: 'inherit',
                  padding: 0,
                  minWidth: 0,
                }}
              />

              {/* Clear search button if typed */}
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  title="Clear search"
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-dim, #717075)',
                    cursor: 'pointer',
                    padding: '2px 4px',
                    fontSize: 11,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-primary, #fff)')}
                  onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-dim, #717075)')}
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        )}

        {items.length === 0 ? (
          <div
            onClick={handlePick}
            style={{ textAlign: 'center', padding: '32px 20px', cursor: 'pointer' }}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" style={{ margin: '0 auto 10px', display: 'block' }}>
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            <div style={{ ...type.secondary, color: 'var(--text-secondary)' }}>
              Drop images or videos anywhere on this panel
            </div>
            <div style={{ ...type.caption, color: 'var(--text-dim)', marginTop: 3 }}>
              or click to browse
            </div>
            <div style={{ ...type.caption, color: 'var(--text-mute)', marginTop: 10 }}>
              JPG · PNG · WEBP · GIF · SVG · MP4 · MOV · WEBM
            </div>
            <div style={{ ...type.caption, color: 'var(--text-mute)', marginTop: 10 }}>
              Files stay where they are on disk — the library points at them.
            </div>
          </div>
        ) : filteredItems.length === 0 ? (
          <div
            style={{
              textAlign: 'center',
              padding: '28px 16px',
              background: 'var(--bg-elevated)',
              borderRadius: 6,
              border: '1px dashed var(--border-primary, #2A282A)',
              margin: '10px 0',
            }}
          >
            <div style={{ fontSize: 12, color: 'var(--text-secondary, #C8C7CB)', marginBottom: 6 }}>
              {binItems.length === 0
                ? activeFolder
                  ? `"${activeFolder.name}" is empty`
                  : 'Nothing here yet'
                : 'No media matching current filter'}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-dim, #717075)', marginBottom: 12 }}>
              {binItems.length === 0
                ? 'Import into this folder, or move media here from its right-click menu.'
                : `${typeFilter !== 'all' ? `Filtered by ${typeFilter}s` : ''} ${searchQuery ? `with "${searchQuery}"` : ''}`}
            </div>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setActiveBin('all');
              }}
              style={{
                fontSize: 11,
                padding: '4px 10px',
                borderRadius: 4,
                background: 'var(--bsp-raised, #232225)',
                border: '1px solid var(--border-primary, #333)',
                color: 'var(--accent, #EB5E28)',
                cursor: 'pointer',
              }}
            >
              Reset Filter
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingBottom: 16 }}>
            {filteredItems.map((item) => {
              const isLive = programUrl === item.url;
              const isCued = previewUrl === item.url && !isLive;
              const tally = isLive ? 'var(--tally-program)' : 'var(--tally-preview)';
              const isHovered = hoveredMediaId === item.id;

              return (
              <div
                key={item.id}
                className="card card-hover"
                draggable={!item.missing}
                onDragStart={(e) => {
                  if (item.missing) return;
                  const scene: Scene = {
                    id: `media-${item.id}-${Date.now()}`,
                    name: item.name,
                    type: 'media',
                    content: { text: '' },
                    background: {
                      type: item.type,
                      mediaUrl: item.url,
                      mediaType: item.type,
                      fit: getMediaFit(item),
                      loop: true,
                      muted: Boolean(mutedMediaIds[item.id]),
                      opacity: 1,
                    },
                    transition: {
                      type: fxSettings.transitionType,
                      duration: fxSettings.duration,
                      easing: 'ease',
                      animateBackground: fxSettings.animateBackground,
                    },
                    animateBackground: fxSettings.animateBackground,
                  };
                  const queuePayload = {
                    reference: item.name,
                    text: item.type.toUpperCase(),
                    type: 'media',
                    source: 'Manual',
                    scene,
                  };
                  e.dataTransfer.setData('application/bsp-queue-item', JSON.stringify(queuePayload));
                  e.dataTransfer.setData('text/plain', item.name);
                  e.dataTransfer.effectAllowed = 'copyMove';
                }}
                onMouseEnter={() => setHoveredMediaId(item.id)}
                onMouseLeave={() => setHoveredMediaId(null)}
                style={{
                  width: 156,
                  padding: 6,
                  cursor: 'pointer',
                  /* The tally reaches the whole tile, not just a corner chip —
                     at a glance across a dark pane the operator reads the lit
                     edge before they read any word. */
                  ...(isLive || isCued
                    ? { borderColor: tally, boxShadow: isLive ? `0 0 0 1px ${tally}, 0 0 12px var(--accent-glow)` : `0 0 0 1px ${tally}` }
                    : null),
                }}
                onClick={() => {
                  if (doubleClickToGoLive && isStudio) {
                    sendMedia(item, { direct: false });
                  } else {
                    sendMedia(item);
                  }
                }}
                onDoubleClick={() => {
                  sendMedia(item, { direct: true });
                }}
                title={
                  item.missing
                    ? `${item.name} — file not found. Right-click to relink.`
                    : isLive
                    ? `${item.name} (${item.type.toUpperCase()} • ${formatSize(item.size)}) — ON AIR`
                    : isCued
                    ? `${item.name} (${item.type.toUpperCase()} • ${formatSize(item.size)}) — PREVIEW`
                    : `${item.name} (${item.type.toUpperCase()} • ${formatSize(item.size)})`
                }
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setMenu({ item, x: e.clientX, y: e.clientY });
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    width: '100%',
                    aspectRatio: '16/9',
                    background: '#000',
                    borderRadius: 'var(--radius-sm)',
                    overflow: 'hidden',
                    marginBottom: 4,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {/* The lamp — the same one Pro Slides hangs on its cards, in
                      the same corner, because two panels showing the same
                      state two different ways is one state too many. */}
                  {(isLive || isCued) && (
                    <TallyBadge state={isLive ? 'live' : 'cued'} style={{ zIndex: 2 }} />
                  )}

                  {standbyMedia?.url === item.url && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        zIndex: 3,
                        background: 'rgba(99, 102, 241, 0.92)',
                        color: '#ffffff',
                        fontSize: 9,
                        fontWeight: 700,
                        letterSpacing: '0.05em',
                        textTransform: 'uppercase',
                        padding: '2px 6px',
                        borderRadius: 3,
                        boxShadow: '0 1px 4px rgba(0,0,0,0.5)',
                        pointerEvents: 'none',
                      }}
                      title={t('media.standbyBadge')}
                    >
                      STANDBY
                    </div>
                  )}

                  {/* Fault, because that is what a source with no file is. The
                      badge sits over the thumbnail rather than replacing it —
                      the operator still needs to recognise the clip. */}
                  {item.missing && (
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        background: 'rgba(12, 11, 11, 0.72)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 1,
                      }}
                    >
                      <span
                        style={{
                          ...type.label,
                          fontWeight: fontWeight.bold,
                          textTransform: 'uppercase',
                          letterSpacing: 'var(--ls-caps)',
                          color: 'var(--tally-fault)',
                          border: '1px solid var(--tally-fault)',
                          borderRadius: 'var(--radius-sm)',
                          padding: '3px 7px',
                          background: 'rgba(239, 68, 68, 0.12)',
                        }}
                      >
                        Missing media
                      </span>
                    </div>
                  )}
                  {getMediaFit(item) !== 'contain' && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        background: 'rgba(0, 0, 0, 0.75)',
                        border: '1px solid rgba(255, 255, 255, 0.2)',
                        borderRadius: 3,
                        padding: '1px 5px',
                        fontSize: 9,
                        fontWeight: 700,
                        letterSpacing: '0.04em',
                        textTransform: 'uppercase',
                        color: 'var(--accent, #FF5500)',
                        zIndex: 2,
                        pointerEvents: 'none',
                      }}
                      title={`Transform mode: ${getMediaFit(item) === 'cover' ? 'Fill (Zoom & Crop)' : 'Stretch to Fit'}`}
                    >
                      {getMediaFit(item) === 'cover' ? 'FILL' : 'STRETCH'}
                    </div>
                  )}
                  {item.type === 'image' ? (
                    <img
                      src={absoluteUrl(item)}
                      alt={item.name}
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: getMediaFit(item) === 'fill' ? 'fill' : getMediaFit(item) === 'cover' ? 'cover' : 'contain',
                      }}
                    />
                  ) : (
                    <>
                      <video
                        src={absoluteUrl(item)}
                        muted
                        playsInline
                        preload="metadata"
                        onMouseEnter={(e) => e.currentTarget.play().catch(() => {})}
                        onMouseLeave={(e) => { e.currentTarget.pause(); e.currentTarget.currentTime = 0; }}
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: getMediaFit(item) === 'fill' ? 'fill' : getMediaFit(item) === 'cover' ? 'cover' : 'contain',
                        }}
                      />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMutedMediaIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                        }}
                        onDoubleClick={(e) => e.stopPropagation()}
                        title={mutedMediaIds[item.id] ? "Pre-muted: Audio will be muted when played. Click to unmute." : "Audio Enabled: Audio will play. Click to pre-mute."}
                        style={{
                          position: 'absolute',
                          bottom: 6,
                          left: 6,
                          width: 24,
                          height: 24,
                          borderRadius: 4,
                          background: mutedMediaIds[item.id] ? 'rgba(239, 68, 68, 0.95)' : 'rgba(0, 0, 0, 0.65)',
                          border: '1px solid rgba(255, 255, 255, 0.25)',
                          color: '#ffffff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          zIndex: 10,
                          boxShadow: '0 2px 6px rgba(0,0,0,0.5)',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        {mutedMediaIds[item.id] ? (
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none" />
                            <line x1="22" y1="2" x2="2" y2="22" stroke="#ffffff" strokeWidth="2.5" />
                          </svg>
                        ) : (
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" stroke="none" />
                            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                          </svg>
                        )}
                      </button>
                    </>
                  )}
                </div>
                {/* Single compact title row with hover delete */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, height: 20 }}>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: fontWeight.medium,
                      color: item.missing ? 'var(--tally-fault)' : 'var(--text-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      flex: 1,
                    }}
                    title={item.sourcePath || item.name}
                  >
                    {item.name}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemove(item);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    title={t('media.remove')}
                    style={{
                      padding: '1px 4px',
                      flexShrink: 0,
                      background: 'transparent',
                      border: 'none',
                      borderRadius: 3,
                      color: 'var(--text-dim)',
                      cursor: isHovered ? 'pointer' : 'default',
                      opacity: isHovered ? 0.8 : 0,
                      pointerEvents: isHovered ? 'auto' : 'none',
                      transition: 'opacity 0.15s ease, color 0.15s ease',
                      fontSize: 11,
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--tally-fault, #ef4444)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--text-dim)'; }}
                  >
                    ✕
                  </button>
                </div>
              </div>
              );
            })}
          </div>
        )}

        {/* Right-click menu. Relink leads, because it is the one action that
            recovers a library the operator would otherwise rebuild by hand. */}
        {menu && (
          <div
            role="menu"
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
            style={{
              position: 'fixed',
              left: Math.min(menu.x, window.innerWidth - 240),
              top: Math.min(menu.y, window.innerHeight - 340),
              zIndex: 1000,
              width: 230,
              /* The folder list makes this menu taller than the page on a
                 loaded library, so it scrolls rather than running off. */
              maxHeight: 'min(72vh, 560px)',
              overflowY: 'auto',
              maxWidth: 250,
              padding: 5,
              background: 'var(--bsp-raised)',
              border: '1px solid var(--border-primary)',
              borderRadius: 'var(--radius-md)',
              boxShadow: 'var(--shadow-md)',
            }}
          >
            {/* Projection Commands */}
            {(isStudio ? [
              { label: 'Take Live Directly', run: () => sendMedia(menu.item, { direct: true }), disabled: menu.item.missing },
              { label: 'Stage in Preview', run: () => sendMedia(menu.item, { direct: false }), disabled: menu.item.missing },
            ] : [
              { label: 'Project Live', run: () => sendMedia(menu.item, { direct: true }), disabled: menu.item.missing },
            ]).map((entry) => (
              <button
                key={entry.label}
                role="menuitem"
                disabled={entry.disabled}
                onClick={() => { setMenu(null); entry.run(); }}
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 10px',
                  border: 'none',
                  borderRadius: 'var(--radius-sm)',
                  background: 'transparent',
                  color: entry.disabled ? 'var(--text-mute)' : 'var(--text-primary)',
                  cursor: entry.disabled ? 'default' : 'pointer',
                  ...type.body,
                }}
                onMouseEnter={(e) => { if (!entry.disabled) e.currentTarget.style.background = 'var(--bg-hover)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
              >
                {entry.label}
              </button>
            ))}

            <div style={{ height: 1, background: 'var(--border-primary)', margin: '4px 0' }} />

            {/* Transform / Aspect Ratio options */}
            <div style={{ padding: '4px 10px 2px', fontSize: 10, fontWeight: 700, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Transform / Aspect Ratio
            </div>

            {[
              { label: 'Fit to Screen', fit: 'contain' as const, desc: 'Preserves aspect ratio without cropping' },
              { label: 'Fill (Zoom & Crop)', fit: 'cover' as const, desc: 'Fills 16:9 screen without black bars' },
              { label: 'Stretch to Fit', fit: 'fill' as const, desc: 'Stretches media to screen width & height' },
            ].map((opt) => {
              const isSelected = getMediaFit(menu.item) === opt.fit;
              return (
                <button
                  key={opt.fit}
                  role="menuitem"
                  title={opt.desc}
                  onClick={() => { setMenu(null); updateMediaFit(menu.item, opt.fit); }}
                  style={{
                    ...type.body,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 10px',
                    border: 'none',
                    borderRadius: 'var(--radius-sm)',
                    background: isSelected ? 'var(--accent-dim, rgba(255, 85, 0, 0.12))' : 'transparent',
                    color: isSelected ? 'var(--accent, #FF5500)' : 'var(--text-primary)',
                    fontWeight: isSelected ? 600 : 400,
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = isSelected ? 'var(--accent-dim, rgba(255, 85, 0, 0.18))' : 'var(--bg-hover)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = isSelected ? 'var(--accent-dim, rgba(255, 85, 0, 0.12))' : 'transparent'; }}
                >
                  <span>{opt.label}</span>
                  {isSelected && <span style={{ fontSize: 12, fontWeight: 700 }}>✓</span>}
                </button>
              );
            })}

            <div style={{ height: 1, background: 'var(--border-primary)', margin: '4px 0' }} />

            {/* Filing. An import lands in the open bin; this is how something
                already in the library gets there. */}
            <div style={{ padding: '4px 10px 2px', fontSize: 10, fontWeight: 700, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Move to
            </div>

            {[{ id: null as string | null, name: 'Unfiled' }, ...folders].map((folder) => {
              const isHere = (menu.item.folderId || null) === folder.id;
              return (
                <button
                  key={folder.id ?? 'unfiled'}
                  role="menuitem"
                  onClick={() => {
                    const item = menu.item;
                    setMenu(null);
                    void handleMoveToFolder(item, folder.id);
                  }}
                  style={{
                    ...type.body,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 10px',
                    border: 'none',
                    borderRadius: 'var(--radius-sm)',
                    background: isHere ? 'var(--accent-dim, rgba(255, 85, 0, 0.12))' : 'transparent',
                    color: isHere ? 'var(--accent, #FF5500)' : 'var(--text-primary)',
                    fontWeight: isHere ? 600 : 400,
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = isHere ? 'var(--accent-dim, rgba(255, 85, 0, 0.18))' : 'var(--bg-hover)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = isHere ? 'var(--accent-dim, rgba(255, 85, 0, 0.12))' : 'transparent'; }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{folder.name}</span>
                  {isHere && <span style={{ fontSize: 12, fontWeight: 700 }}>✓</span>}
                </button>
              );
            })}

            {folders.length === 0 && (
              <div style={{ padding: '0 10px 6px', fontSize: 10, color: 'var(--text-mute)' }}>
                No folders yet — + in the sidebar adds one.
              </div>
            )}

            <div style={{ height: 1, background: 'var(--border-primary)', margin: '4px 0' }} />

            {/* Utility options */}
            {[
              { label: standbyMedia?.url === menu.item.url ? t('media.clearStandby') : t('media.setStandby'), run: () => handleToggleStandby(menu.item), disabled: menu.item.missing },
              { label: menu.item.missing ? t('media.relink') : t('media.relink'), run: () => handleRelink(menu.item) },
              { label: t('media.showInFolder'), run: () => handleReveal(menu.item), disabled: !menu.item.sourcePath },
              { label: t('media.remove'), run: () => handleRemove(menu.item), fault: true },
            ].map((entry) => (
              <button
                key={entry.label}
                role="menuitem"
                disabled={entry.disabled}
                onClick={() => { setMenu(null); entry.run(); }}
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 10px',
                  border: 'none',
                  borderRadius: 'var(--radius-sm)',
                  background: 'transparent',
                  color: entry.disabled
                    ? 'var(--text-mute)'
                    : entry.fault ? 'var(--tally-fault)' : 'var(--text-primary)',
                  cursor: entry.disabled ? 'default' : 'pointer',
                  ...type.body,
                }}
                onMouseEnter={(e) => {
                  if (!entry.disabled) e.currentTarget.style.background = 'var(--bg-hover)';
                }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
              >
                {entry.label}
              </button>
            ))}
            <div
              style={{
                ...type.caption,
                color: 'var(--text-mute)',
                padding: '6px 10px 4px',
                borderTop: '1px solid var(--border-primary)',
                marginTop: 4,
                overflowX: 'auto',
                whiteSpace: 'nowrap',
                fontSize: 10,
                lineHeight: 1.4,
              }}
              title={menu.item.sourcePath || ''}
            >
              {menu.item.sourcePath || 'Imported by an older build — stored in the app folder'}
            </div>
          </div>
        )}
        </div>
      </div>
      </Block>

      {barPosition === 'bottom' && toolbar}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  controlsRow: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'nowrap', minWidth: '100%' },
  moveBtn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: 32, height: 28,
    background: 'var(--chrome-control)',
    border: '1px solid var(--border-primary)',
    borderRadius: 'var(--radius-sm)',
    color: 'var(--text-primary)', cursor: 'pointer', flexShrink: 0,
  },
};
