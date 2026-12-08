/* =========================================================================
   MediaBinsRail — the media library's sidebar
   -------------------------------------------------------------------------
   Images and Videos are the two bins the room always asks for; the folders
   under them are the operator's own, added and filed into from the same list
   so a service's media is organised without leaving the panel.

   The bins sit at the top. The folders hang off the bottom of the rail,
   growing upward from a fixed footer — the FOLDERS label and its + stay put at
   the foot of the pane however many bins there are, and the list scrolls
   within itself rather than pushing that footer off the bottom.

   Folder rows carry no buttons: rename and remove live on a right-click menu,
   which keeps every row one clean label and one count. Removal asks again in
   the row before it acts, because the media is never deleted — it goes back to
   Unfiled — but a mis-click should not regroup a service's clips.

   The rail collapses to a 28px strip so the library can get out of the way of
   a wide grid, and remembers that choice.

   It holds only its own drafts and prompts — the half-typed folder name, the
   one being renamed, the one waiting to be removed — and asks the panel to
   make the change. The panel owns the library, so a refusal ("there is already
   a folder called that") comes back as `false` and the draft stays put until it
   is a name that works.
   ========================================================================= */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MediaFolder, MediaItem } from '../types';

/* One owner for what a bin is called: the rail labels the rows and the panel's
   cards are filed by the same names, so renaming one cannot leave the other
   saying something else. */
export const MEDIA_BIN_LABELS = {
  all: 'All media',
  image: 'Images',
  video: 'Videos',
} as const;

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

const CHEVRON: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: 'var(--text-dim)',
  cursor: 'pointer',
  fontSize: 13,
  lineHeight: 1,
  padding: '2px 4px',
  borderRadius: 'var(--radius-sm)',
  flexShrink: 0,
};

const MENU_ITEM: React.CSSProperties = {
  display: 'block',
  width: '100%',
  padding: '5px 8px',
  border: 'none',
  borderRadius: 'var(--radius-sm)',
  background: 'transparent',
  color: 'var(--text-primary)',
  fontSize: 11,
  textAlign: 'left',
  cursor: 'pointer',
};

/* The question stays up for a moment and then goes away on its own, so an
   armed bin is never left armed for the next operator. */
const CONFIRM_MS = 6000;
const COLLAPSED_KEY = 'bsp.mediaRailCollapsed';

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
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; rowTop?: number } | null>(null);
  /* Where the menu came from, so closing it puts the keyboard back there. */
  const rowRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  /* Set once the menu has been measured, so it can open upward near the bottom
     edge instead of being clamped over the row it belongs to. */
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return window.localStorage.getItem(COLLAPSED_KEY) === '1'; } catch { return false; }
  });

  const setCollapsedPersisted = (next: boolean) => {
    setCollapsed(next);
    try { window.localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0'); } catch { /* private mode */ }
  };

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(null), CONFIRM_MS);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setConfirming(null); };
    window.addEventListener('keydown', onKey);
    return () => { clearTimeout(timer); window.removeEventListener('keydown', onKey); };
  }, [confirming]);

  /* A row can be reached with Tab, so its menu has to be reachable too: opened
     with the keyboard, the first item takes focus, and Escape hands focus back
     to the row it belonged to rather than dropping it on the page.

     Placement happens here, after the menu is in the DOM and measured: opened
     by a pointer it drops below the cursor, opened from the keyboard it drops
     below the row, and near the bottom of the pane either one flips above
     rather than being clamped over the row it belongs to. */
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const el = menuRef.current;
    const h = el.offsetHeight || 84;
    const w = el.offsetWidth || 156;
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - w - 8));
    const below = menu.y + h <= window.innerHeight - 8;
    /* Flipped, the menu clears the anchor rather than the pointer: from the
       keyboard the anchor's top edge is the row's, so a menu opened upward on
       the last row does not sit on top of it. */
    const top = below ? menu.y : (menu.rowTop !== undefined ? menu.rowTop - h - 4 : menu.y - h - 4);
    setMenuPos({ left, top: Math.max(8, Math.min(top, window.innerHeight - h - 8)) });
  }, [menu]);

  /* Focused only once the menu is placed: a hidden element cannot take focus,
     so asking on the same paint left the keyboard on the row behind it. */
  useEffect(() => {
    if (!menu || !menuPos) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [menu, menuPos]);

  /* A menu pinned to a row would slide with the list; one pinned to the pointer
     closes as soon as the pointer means something else. */
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close();
      rowRef.current?.focus();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [menu]);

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

  const menuFolder = menu ? folders.find((f) => f.id === menu.id) : null;

  const openMenu = (folder: MediaFolder, x: number, y: number, rowTop?: number) => {
    setConfirming(null);
    setMenuPos(null);
    setMenu({ id: folder.id, x, y, rowTop });
  };

  if (collapsed) {
    return (
      <aside
        style={{
          width: 28,
          flexShrink: 0,
          alignSelf: 'stretch',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          paddingTop: 2,
          gap: 10,
          minHeight: 0,
        }}
      >
        <button
          type="button"
          title="Show library"
          aria-label="Show library"
          onClick={() => setCollapsedPersisted(false)}
          style={CHEVRON}
        >
          ›
        </button>
        <span
          style={{
            writingMode: 'vertical-rl',
            fontSize: 9,
            fontWeight: 700,
            letterSpacing: 'var(--ls-caps)',
            textTransform: 'uppercase',
            color: 'var(--text-dim)',
            userSelect: 'none',
          }}
        >
          Library
        </span>
        <span style={{ marginTop: 'auto', paddingBottom: 4, fontSize: 9, color: 'var(--text-mute)' }}>
          {items.length}
        </span>
      </aside>
    );
  }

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
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 0 4px 6px',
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
          Library
        </span>
        <button
          type="button"
          title="Hide library"
          aria-label="Hide library"
          onClick={() => setCollapsedPersisted(true)}
          style={CHEVRON}
        >
          ‹
        </button>
      </div>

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
        <div
          style={{
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
            paddingRight: 2,
          }}
        >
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
                <button
                  type="button"
                  aria-haspopup="menu"
                  onClick={() => { setConfirming(null); onSelect(folder.id); }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    rowRef.current = e.currentTarget;
                    openMenu(folder, e.clientX, e.clientY);
                  }}
                  onKeyDown={(e) => {
                    /* Shift+F10 is the platform's context-menu key press, and
                       the dedicated key arrives as ContextMenu (Apps on older
                       hardware). Either way the menu belongs to the focused
                       row, not to the corner of the window. */
                    const wantsMenu = (e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu' || e.key === 'Apps';
                    if (!wantsMenu) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    rowRef.current = e.currentTarget;
                    openMenu(folder, rect.left, rect.bottom + 2, rect.top);
                  }}
                  title={`${folder.name} — right-click or Shift+F10 to rename or remove`}
                  style={{ ...ROW, ...(activeBin === folder.id ? ROW_ON : ROW_OFF) }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{folder.name}</span>
                  <span style={{ fontSize: 10, color: 'var(--text-mute)', flexShrink: 0 }}>{countOf(folder.id)}</span>
                </button>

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
                        autoFocus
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
            the foot of the rail and always in the same place — and since the
            rows carry no buttons, the line underneath says where their actions
            went. A new operator should not have to guess.

            The hint sits in the footer rather than over the list so it costs
            no rows and stays out of the way once it has been read. */}
        <div
          style={{
            marginTop: 6,
            paddingTop: 6,
            borderTop: '1px solid var(--border-primary)',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 6 }}>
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
          {/* Wrapped, not clipped: at 152px the pointer-only line fitted but
              adding the keyboard route would have ended in an ellipsis, and a
              hint that ends in "…" is a hint nobody finishes reading. */}
          <div
            style={{
              paddingLeft: 6,
              paddingTop: 1,
              fontSize: 9,
              lineHeight: 1.35,
              color: 'var(--text-mute)',
              whiteSpace: 'normal',
            }}
          >
            Right-click or ⇧F10 to rename or remove
          </div>
        </div>
      </div>

      {menu && menuFolder && (
        <div
          role="menu"
          ref={menuRef}
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: menuPos ? menuPos.left : menu.x,
            top: menuPos ? menuPos.top : menu.y,
            visibility: menuPos ? 'visible' : 'hidden',
            zIndex: 4000,
            width: 156,
            padding: 4,
            background: 'var(--bg-elevated, #1D1B1C)',
            border: '1px solid var(--border-primary, #2A282A)',
            borderRadius: 'var(--radius-md, 8px)',
            boxShadow: '0 14px 36px rgba(0, 0, 0, 0.6)',
          }}
        >
          <div
            style={{
              padding: '3px 8px 4px',
              fontSize: 9,
              fontWeight: 700,
              letterSpacing: 'var(--ls-caps)',
              textTransform: 'uppercase',
              color: 'var(--text-mute)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {menuFolder.name}
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const folder = menuFolder;
              setMenu(null);
              setRenaming({ id: folder.id, name: folder.name });
            }}
            style={MENU_ITEM}
            onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-hover)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
          >
            Rename…
          </button>
          <div style={{ height: 1, background: 'var(--border-primary)', margin: '3px 0' }} />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const folder = menuFolder;
              setMenu(null);
              setConfirming(folder.id);
            }}
            style={{ ...MENU_ITEM, color: 'var(--tally-fault)' }}
            onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-hover)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
          >
            Remove folder…
          </button>
        </div>
      )}
    </aside>
  );
}
