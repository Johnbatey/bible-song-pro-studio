import React, { useId, useState, useRef } from 'react';
import type { QueueItem, Song } from '../../types';
import { ModalShell } from '../modal/ModalShell';

export interface SavedSetlist {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  items: QueueItem[];
  bundledSongs?: Song[];
}

interface SetlistManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  savedSetlists: SavedSetlist[];
  activeQueue: QueueItem[];
  onSaveSetlist: (name: string) => void;
  onLoadSetlist: (setlist: SavedSetlist, mode: 'replace' | 'append') => void;
  onDeleteSetlist: (id: string, name: string) => void;
  onExportSetlist: (setlist: SavedSetlist | { name: string; items: QueueItem[]; bundledSongs?: Song[] }) => void;
  onImportFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

export function SetlistManagerModal({
  isOpen,
  onClose,
  savedSetlists,
  activeQueue,
  onSaveSetlist,
  onLoadSetlist,
  onDeleteSetlist,
  onExportSetlist,
  onImportFile,
}: SetlistManagerModalProps) {
  const [newSetName, setNewSetName] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nameInputId = useId();

  if (!isOpen) return null;

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newSetName.trim() || `Service Schedule ${new Date().toLocaleDateString()}`;
    onSaveSetlist(name);
    setNewSetName('');
  };

  const filteredSetlists = savedSetlists.filter((s) =>
    s.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <ModalShell
      size="lg"
      title="Service Setlists & Schedules"
      subtitle="Organize, save and recall complete worship service orders"
      onClose={onClose}
      autoFocus={false}
      footerNote="Tip: a setlist carries its songs, so it opens on another computer from the same file."
      footer={
        <button type="button" className="bsp-modal__btn bsp-modal__btn--secondary" onClick={onClose}>
          Done
        </button>
      }
    >
      {/* Save the active queue, then move it in or out as a file. */}
      <div className="bsp-modal__field">
        <label className="bsp-modal__label" htmlFor={nameInputId}>Name this service</label>
        <form onSubmit={handleSave} style={{ display: 'flex', gap: 8 }}>
          <input
            id={nameInputId}
            type="text"
            className="bsp-modal__input"
            placeholder="e.g. Sunday Morning Worship - Sep 8"
            value={newSetName}
            onChange={(e) => setNewSetName(e.target.value)}
            style={{ flex: 1 }}
          />
          <button
            type="submit"
            className="bsp-modal__btn bsp-modal__btn--primary"
            disabled={activeQueue.length === 0}
            title="Save the active queue as a new setlist"
          >
            Save queue ({activeQueue.length})
          </button>
        </form>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginTop: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="bsp-modal__btn bsp-modal__btn--secondary"
            style={{ height: 32, padding: '0 14px', fontSize: 12 }}
            onClick={() => fileInputRef.current?.click()}
            title="Import a .bspsetlist file from disk"
          >
            Import setlist
          </button>

          <button
            type="button"
            className="bsp-modal__btn bsp-modal__btn--secondary"
            style={{ height: 32, padding: '0 14px', fontSize: 12 }}
            disabled={activeQueue.length === 0}
            onClick={() => onExportSetlist({ name: newSetName.trim() || 'Service_Setlist', items: activeQueue })}
            title="Export the active queue as a .bspsetlist file"
          >
            Export queue
          </button>
        </div>

        {savedSetlists.length > 3 && (
          <input
            type="text"
            className="bsp-modal__input"
            placeholder="Search setlists..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ width: 180, height: 32, fontSize: 12 }}
          />
        )}
      </div>

      <div style={{ height: 1, background: 'var(--bsp-edge)', margin: '18px 0 6px' }} />

      {filteredSetlists.length === 0 ? (
        <div
          style={{
            padding: '40px 20px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
            color: 'var(--text-dim)',
          }}
        >
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 'var(--bsp-r-field, 10px)',
              backgroundColor: 'var(--bsp-raised)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--text-dim)',
            }}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
          </div>
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
            {savedSetlists.length === 0 ? 'No saved setlists yet' : 'No setlists match that search'}
          </div>
          <div style={{ fontSize: 12, maxWidth: 380, lineHeight: 1.5, color: 'var(--text-dim)' }}>
            {savedSetlists.length === 0
              ? 'Add hymns, scriptures, media and sermon points to the queue, then name the service above to save it.'
              : 'Try another name, or clear the search.'}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 10 }}>
          {filteredSetlists.map((setlist) => (
            <div
              key={setlist.id}
              style={{
                padding: '12px 14px',
                backgroundColor: 'var(--bsp-raised)',
                border: '1px solid var(--bsp-edge)',
                borderRadius: 'var(--bsp-r-field, 10px)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {setlist.name}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        backgroundColor: 'var(--accent-dim)',
                        color: 'var(--accent)',
                        padding: '2px 7px',
                        borderRadius: 'var(--bsp-r-pill, 999px)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {setlist.items.length} {setlist.items.length === 1 ? 'item' : 'items'}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 3 }}>
                    Saved {new Date(setlist.updatedAt || setlist.createdAt).toLocaleString()}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="bsp-modal__btn bsp-modal__btn--primary"
                    style={{ height: 30, padding: '0 14px', fontSize: 12 }}
                    onClick={() => onLoadSetlist(setlist, 'replace')}
                    title="Replace the current queue with this setlist"
                  >
                    Load
                  </button>

                  <button
                    type="button"
                    className="bsp-modal__btn bsp-modal__btn--secondary"
                    style={{ height: 30, padding: '0 12px', fontSize: 12 }}
                    onClick={() => onLoadSetlist(setlist, 'append')}
                    title="Add this setlist to the end of the current queue"
                  >
                    Append
                  </button>

                  <button
                    type="button"
                    className="bsp-modal__btn bsp-modal__btn--secondary bsp-modal__btn--icon"
                    style={{ height: 30, width: 30 }}
                    onClick={() => onExportSetlist(setlist)}
                    title="Export as a .bspsetlist file"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    className="bsp-modal__btn bsp-modal__btn--secondary bsp-modal__btn--icon"
                    style={{ height: 30, width: 30 }}
                    onClick={() => onDeleteSetlist(setlist.id, setlist.name)}
                    title="Delete setlist"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    </svg>
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', overflow: 'hidden' }}>
                {setlist.items.slice(0, 6).map((item, idx) => (
                  <span
                    key={item.id || idx}
                    style={{
                      fontSize: 10.5,
                      backgroundColor: 'var(--bsp-ground)',
                      border: '1px solid var(--bsp-edge)',
                      borderRadius: 'var(--bsp-r-pill, 999px)',
                      padding: '2px 8px',
                      color: 'var(--text-secondary)',
                      maxWidth: 160,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.reference || item.scene?.name || item.text || 'Item'}
                  </span>
                ))}
                {setlist.items.length > 6 && (
                  <span style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>
                    +{setlist.items.length - 6} more
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept=".bspsetlist,.json"
        style={{ display: 'none' }}
        onChange={onImportFile}
      />
    </ModalShell>
  );
}
