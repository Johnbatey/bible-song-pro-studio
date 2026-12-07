/* =========================================================================
   MediaBinsRail — the media library's sidebar
   -------------------------------------------------------------------------
   Images and Videos are the two bins the room always asks for; the folders
   under them are the operator's own, added and filed into from the same list
   so a service's media is organised without leaving the panel.

   The two type bins sit at the top. The folders hang off the bottom of the
   rail, growing upward from a fixed footer — the FOLDERS label and its + stay
   put at the foot of the pane however many bins there are, the way a media
   bin list is arranged in the tools operators come from.

   Removing a bin is two clicks, not one: the ✕ asks, and a full-width row asks
   again with the consequences spelled out. The media is never deleted — it goes
   back to Unfiled — but a mis-click on a 10px glyph should not regroup a
   service's clips out of the folder they were filed in.

   The rail holds only its own drafts and prompts — the half-typed folder name,
   the one being renamed, the one waiting to be removed — and asks the panel to
   make the change. The panel owns the library, so a refusal ("there is already
   a folder called that") comes back as `false` and the draft stays put until it
   is a name that works.
   ========================================================================= */
import { useEffect, useState } from 'react';
import type { MediaFolder, MediaItem } from '../types';

/* One owner for what a bin is called: the rail labels the rows and the panel
   titles the view with the same words, so renaming one cannot leave the other
   saying something else. */
export const MEDIA_BIN_LABELS = {
  all: 'All media',
  image: 'Images',
  video: 'Videos',
} as const;

/** The heading for whatever the rail has selected. */
export function mediaBinTitle(activeBin: string, folderName: string | null): string {
  if (folderName) return folderName;
  if (activeBin === 'image' || activeBin === 'video') return MEDIA_BIN_LABELS[activeBin];
  return 'Media Library';
}

export interface MediaBinsRailProps {
  items: MediaItem[];
  folders: MediaFolder[];
  /** 'all', 'image', 'video', or the id of one of `folders`. */
  activeBin: string;
  onSelect: (bin: 'all' | 'image' | 'video' | string) => void;
  /** True when the folder was made and the draft should be cleared. */
  onCreateFolder: (name: string) => Promise<boolean>;
  onRenameFolder: (id: string, name: string) => Promise<boolean>;
  onDeleteFolder: (folder: MediaFolder) => void;
}

const ROW: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 4,
  width: '100%',
  padding: '5px 6px',
  border: 'none',
  borderRadius: 'var(--radius-sm)',
  fontSize: 11,
  textAlign: 'left',
  cursor: 'pointer',
};

const ROW_ON = {
  background: 'var(--accent-dim, rgba(255, 85, 0, 0.12))',
  color: 'var(--accent, #FF5500)',
  fontWeight: 600,
};

const ROW_OFF = {
  background: 'transparent',
  color: 'var(--text-secondary, #C8C7CB)',
  fontWeight: 400,
};

const NAME_INPUT: React.CSSProperties = {
  width: '100%',
  margin: '2px 0',
  padding: '4px 6px',
  background: 'var(--bsp-raised)',
  border: '1px solid var(--accent)',
  borderRadius: 'var(--radius-sm)',
  color: 'var(--text-primary)',
  fontSize: 11,
  outline: 'none',
};

const GLYPH: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: 'var(--text-dim)',
  cursor: 'pointer',
  fontSize: 11,
  padding: '3px 2px',
  flexShrink: 0,
};

/* The question stays up for a moment and then goes away on its own, so an
   armed bin is never left armed for the next operator. */
const CONFIRM_MS = 6000;

export function MediaBinsRail({
  items,
  folders,
  activeBin,
  onSelect,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
}: MediaBinsRailProps) {
  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(null), CONFIRM_MS);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setConfirming(null); };
    window.addEventListener('keydown', onKey);
    return () => { clearTimeout(timer); window.removeEventListener('keydown', onKey); };
  }, [confirming]);

  const countOf = (folderId: string) => items.filter((item) => item.folderId === folderId).length;

  const bins = [
    { key: 'all' as const, label: MEDIA_BIN_LABELS.all, count: items.length },
    { key: 'image' as const, label: MEDIA_BIN_LABELS.image, count: items.filter((item) => item.type === 'image').length },
    { key: 'video' as const, label: MEDIA_BIN_LABELS.video, count: items.filter((item) => item.type === 'video').length },
  ];

  const submitNewFolder = async () => {
    const name = (newFolderName || '').trim();
    if (!name) { setNewFolderName(null); return; }
    if (await onCreateFolder(name)) setNewFolderName(null);
  };

  const submitRename = async () => {
    if (!renaming) return;
    const name = renaming.name.trim();
    if (!name) { setRenaming(null); return; }
    if (await onRenameFolder(renaming.id, name)) setRenaming(null);
  };

  return (
    <aside
      style={{
        width: 152,
        flexShrink: 0,
        alignSelf: 'stretch',
        display: 'flex',
        flexDirection: 'column',
        paddingRight: 10,
        minHeight: 0,
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 1, flexShrink: 0 }}>
        {bins.map((bin) => {
          const on = activeBin === bin.key;
          return (
            <button
              key={bin.key}
              type="button"
              onClick={() => onSelect(bin.key)}
              style={{ ...ROW, ...(on ? ROW_ON : ROW_OFF) }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{bin.label}</span>
              <span style={{ fontSize: 10, color: 'var(--text-mute)', flexShrink: 0 }}>{bin.count}</span>
            </button>
          );
        })}
      </div>

      {/* The folder block hangs off the bottom, so the footer stays where the
          hand expects it and new bins arrive just above it. */}
      <div
        style={{
          marginTop: 'auto',
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
        }}
      >
        <div style={{ minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1 }}>
          {folders.length === 0 && (
            <div style={{ padding: '2px 6px 4px', fontSize: 10, lineHeight: 1.5, color: 'var(--text-mute)' }}>
              No folders yet — + adds one
            </div>
          )}

          {folders.map((folder) => (
            renaming?.id === folder.id ? (
              <input
                key={folder.id}
                autoFocus
                value={renaming.name}
                onChange={(e) => setRenaming({ id: folder.id, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitRename();
                  if (e.key === 'Escape') setRenaming(null);
                }}
                onBlur={() => setRenaming(null)}
                style={NAME_INPUT}
              />
            ) : (
              <div key={folder.id} style={{ display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <button
                    type="button"
                    onClick={() => { setConfirming(null); onSelect(folder.id); }}
                    title={folder.name}
                    style={{
                      ...ROW,
                      flex: 1,
                      minWidth: 0,
                      ...(activeBin === folder.id ? ROW_ON : ROW_OFF),
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{folder.name}</span>
                    <span style={{ fontSize: 10, color: 'var(--text-mute)', flexShrink: 0 }}>{countOf(folder.id)}</span>
                  </button>
                  {confirming !== folder.id && (
                    <>
                      <button
                        type="button"
                        title="Rename folder"
                        onClick={() => { setConfirming(null); setRenaming({ id: folder.id, name: folder.name }); }}
                        style={GLYPH}
                      >
                        ✎
                      </button>
                      <button
                        type="button"
                        title="Remove folder…"
                        onClick={() => setConfirming(folder.id)}
                        style={GLYPH}
                      >
                        ✕
                      </button>
                    </>
                  )}
                </div>

                {confirming === folder.id && (
                  <div
                    style={{
                      margin: '2px 0 4px',
                      padding: '6px 7px',
                      background: 'var(--bsp-raised)',
                      border: '1px solid var(--tally-fault)',
                      borderRadius: 'var(--radius-sm)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                    }}
                  >
                    <span style={{ fontSize: 10, lineHeight: 1.45, color: 'var(--text-secondary)' }}>
                      Remove “{folder.name}”? Its media stays in the library, back in Unfiled.
                    </span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        onClick={() => { setConfirming(null); onDeleteFolder(folder); }}
                        style={{
                          flex: 1,
                          padding: '4px 6px',
                          background: 'var(--tally-fault)',
                          border: 'none',
                          borderRadius: 'var(--radius-sm)',
                          color: '#ffffff',
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Remove
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirming(null)}
                        style={{
                          flex: 1,
                          padding: '4px 6px',
                          background: 'transparent',
                          border: '1px solid var(--border-primary)',
                          borderRadius: 'var(--radius-sm)',
                          color: 'var(--text-secondary)',
                          fontSize: 10,
                          cursor: 'pointer',
                        }}
                      >
                        Keep
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          ))}
        </div>

        {newFolderName !== null && (
          <input
            autoFocus
            value={newFolderName}
            placeholder="Folder name"
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submitNewFolder();
              if (e.key === 'Escape') setNewFolderName(null);
            }}
            onBlur={() => { if (!newFolderName.trim()) setNewFolderName(null); }}
            style={NAME_INPUT}
          />
        )}

        {/* Pinned. Whatever the list does above it, the way to add a bin is at
            the foot of the rail and always in the same place. */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: 6,
            paddingTop: 6,
            paddingLeft: 6,
            borderTop: '1px solid var(--border-primary)',
            flexShrink: 0,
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
              fontSize: 14,
              lineHeight: 1,
              padding: '0 3px',
            }}
          >
            +
          </button>
        </div>
      </div>
    </aside>
  );
}
