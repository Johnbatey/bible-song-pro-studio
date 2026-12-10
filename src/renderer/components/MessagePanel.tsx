import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useAppStore } from '../stores/appStore';
import { Block } from './Block';
import { type, fontWeight } from '../styles/type';
import type { Alert, Scene } from '../types';

const STORAGE_KEY_RECENT = 'bsp_recent_announcements';
const STORAGE_KEY_SAVED_NOTES = 'bsp_announce_saved_notes_list';
const STORAGE_KEY_ACTIVE_NOTE_ID = 'bsp_announce_active_note_id';

export interface SavedNote {
  id: string;
  title: string;
  content: string;
  updatedAt: number;
}

function formatNoteTime(timestamp: number): string {
  if (!timestamp) return '';
  const now = new Date();
  const date = new Date(timestamp);
  const isToday = now.toDateString() === date.toDateString();
  
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = yesterday.toDateString() === date.toDateString();

  const timeStr = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (isToday) return `Today, ${timeStr}`;
  if (isYesterday) return `Yesterday, ${timeStr}`;
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${timeStr}`;
}

export function MessagePanel() {
  const isStudio = useAppStore((s) => s.display.mode === 'studio');
  const projectScene = useAppStore((s) => s.projectScene);
  const triggerAlert = useAppStore((s) => s.triggerAlert);
  const dismissAlert = useAppStore((s) => s.dismissAlert);
  const activeAlert = useAppStore((s) => s.activeAlert);
  const currentScene = useAppStore((s) => s.display.currentScene);
  const clearProgram = useAppStore((s) => s.clearProgram);
  const addToQueue = useAppStore((s) => s.addToQueue);
  const pushNotice = useAppStore((s) => s.notify);

  // Top Nav Tab: 'broadcast' | 'notes' | 'history'
  const [viewTab, setViewTab] = useState<'broadcast' | 'notes' | 'history'>('broadcast');

  // Broadcast state
  const [mode, setMode] = useState<'overlay' | 'slide'>('overlay');
  const [titleText, setTitleText] = useState('ANNOUNCEMENT');
  const [messageText, setMessageText] = useState('');
  const [alertType, setAlertType] = useState<Alert['type']>('announcement');
  const [position, setPosition] = useState<'top' | 'bottom'>('bottom');
  const [durationSec, setDurationSec] = useState<number>(15);
  const [speed, setSpeed] = useState<number>(1);
  const [cycles, setCycles] = useState<number>(2);
  const [direction, setDirection] = useState<'horizontal' | 'vertical'>('horizontal');

  // Saved Notes state
  const [savedNotes, setSavedNotes] = useState<SavedNote[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_SAVED_NOTES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
      // Legacy fallback
      const oldNotes = localStorage.getItem('bsp_announce_service_notes');
      if (oldNotes) {
        return [{ id: 'default', title: 'Service Notes', content: oldNotes, updatedAt: Date.now() }];
      }
      return [
        {
          id: 'note-welcome',
          title: 'Welcome & Announcements',
          content: 'Welcome to our service today!\n\n• First-time guests: Please fill out our connect card at the welcome desk.\n• Wednesday Night Bible Study at 7:00 PM.\n• Youth & Children ministries meet this Friday at 6:30 PM.',
          updatedAt: Date.now(),
        },
      ];
    } catch {
      return [{ id: 'default', title: 'Service Notes', content: '', updatedAt: Date.now() }];
    }
  });

  const [activeNoteId, setActiveNoteId] = useState<string>(() => {
    return localStorage.getItem(STORAGE_KEY_ACTIVE_NOTE_ID) || 'note-welcome';
  });

  const activeNote = useMemo(() => {
    return savedNotes.find((n) => n.id === activeNoteId) || savedNotes[0] || {
      id: 'default',
      title: 'Service Notes',
      content: '',
      updatedAt: Date.now(),
    };
  }, [savedNotes, activeNoteId]);

  const [noteTitle, setNoteTitle] = useState(activeNote.title);
  const [noteContent, setNoteContent] = useState(activeNote.content);
  const [noteSearch, setNoteSearch] = useState('');
  const [copiedNote, setCopiedNote] = useState(false);
  const [isSavedFlash, setIsSavedFlash] = useState(false);
  const [hoveredNoteId, setHoveredNoteId] = useState<string | null>(null);
  const [isNotesListOpen, setIsNotesListOpen] = useState(false);

  // History state
  const [recentList, setRecentList] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_RECENT);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [isHistorySelectMode, setIsHistorySelectMode] = useState(false);
  const [selectedHistoryIndices, setSelectedHistoryIndices] = useState<Set<number>>(new Set());
  const [hoveredHistoryIndex, setHoveredHistoryIndex] = useState<number | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const notesDropdownRef = useRef<HTMLDivElement>(null);
  const saveDebounceTimer = useRef<NodeJS.Timeout | null>(null);

  // Sync editor fields when switching active note
  useEffect(() => {
    const current = savedNotes.find((n) => n.id === activeNoteId);
    if (current) {
      setNoteTitle(current.title);
      setNoteContent(current.content);
    }
  }, [activeNoteId]);

  // Persist notes list
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_SAVED_NOTES, JSON.stringify(savedNotes));
      localStorage.setItem(STORAGE_KEY_ACTIVE_NOTE_ID, activeNoteId);
    } catch {}
  }, [savedNotes, activeNoteId]);

  // Close notes popover on click outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        isNotesListOpen &&
        notesDropdownRef.current &&
        !notesDropdownRef.current.contains(e.target as Node)
      ) {
        setIsNotesListOpen(false);
      }
    }
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [isNotesListOpen]);

  /* A keystroke made inside the 300ms debounce before the dock closed was lost
     with the timer: the edit never reached the notes list, and the next open of
     the dock read the older list back. The pending edit is now written on the
     way out — to the store and to the file it is persisted in, because the
     effect that saves the list does not run after the panel is gone. */
  const applyNoteEdit = (notes: SavedNote[], title: string, content: string) => {
    const exists = notes.some((n) => n.id === activeNoteId);
    if (exists) {
      return notes.map((n) =>
        n.id === activeNoteId
          ? { ...n, title: title.trim() || 'Untitled Note', content, updatedAt: Date.now() }
          : n
      );
    }
    return [
      ...notes,
      { id: activeNoteId, title: title.trim() || 'Untitled Note', content, updatedAt: Date.now() },
    ];
  };

  const pendingNoteEditRef = useRef<{ title: string; content: string } | null>(null);
  const flushNoteEditRef = useRef<() => void>(() => {});

  /* Replaced on every render, so the flush reads this render's note id and list
     rather than the ones the panel was mounted with. */
  flushNoteEditRef.current = () => {
    const pending = pendingNoteEditRef.current;
    if (!pending) return;
    pendingNoteEditRef.current = null;
    if (saveDebounceTimer.current) {
      clearTimeout(saveDebounceTimer.current);
      saveDebounceTimer.current = null;
    }
    const next = applyNoteEdit(savedNotes, pending.title, pending.content);
    try {
      localStorage.setItem(STORAGE_KEY_SAVED_NOTES, JSON.stringify(next));
    } catch {}
    setSavedNotes(next);
  };

  useEffect(() => () => flushNoteEditRef.current(), []);

  // Auto-save typing with 300ms debounce
  const updateActiveNoteContent = (newTitle: string, newContent: string) => {
    setNoteTitle(newTitle);
    setNoteContent(newContent);
    pendingNoteEditRef.current = { title: newTitle, content: newContent };

    if (saveDebounceTimer.current) {
      clearTimeout(saveDebounceTimer.current);
    }

    saveDebounceTimer.current = setTimeout(flushNoteEditRef.current, 300);
  };

  useEffect(() => {
    const handleSyncMessage = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail) return;
      setViewTab('broadcast');
      if (detail.text) {
        if (detail.type === 'slide') {
          setMode('slide');
          setMessageText(detail.text);
        } else {
          setMode('overlay');
          setMessageText(detail.text);
        }
      }
      if (detail.title) setTitleText(detail.title);
    };

    window.addEventListener('bsp:sync-message', handleSyncMessage);
    return () => window.removeEventListener('bsp:sync-message', handleSyncMessage);
  }, []);

  const saveToRecent = (text: string) => {
    if (!text.trim()) return;
    setRecentList((prev) => {
      const updated = [text.trim(), ...prev.filter((t) => t !== text.trim())].slice(0, 30);
      try {
        localStorage.setItem(STORAGE_KEY_RECENT, JSON.stringify(updated));
      } catch {}
      return updated;
    });
  };

  const handleSendOverlay = () => {
    if (!messageText.trim()) {
      pushNotice({ id: `msg-err-${Date.now()}`, text: 'Please enter message text to broadcast', type: 'warning', duration: 3, animation: 'slideDown' });
      return;
    }
    saveToRecent(messageText);

    triggerAlert({
      id: `alert-${Date.now()}`,
      text: messageText.trim(),
      type: alertType,
      position: position,
      direction: direction,
      speed: speed,
      cycles: cycles,
      duration: 0,
      animation: 'crawl',
    });

    pushNotice({
      id: `msg-sent-${Date.now()}`,
      text: `Broadcast ticker sent to output screens`,
      type: 'info',
      duration: 3,
      animation: 'slideDown',
    });
  };

  const handleSendSlide = (direct: boolean = true) => {
    if (!messageText.trim()) {
      pushNotice({ id: `msg-err-${Date.now()}`, text: 'Please enter message text to project', type: 'warning', duration: 3, animation: 'slideDown' });
      return;
    }
    saveToRecent(messageText);

    const fullText = titleText.trim()
      ? `${titleText.trim()}\n\n${messageText.trim()}`
      : messageText.trim();

    const scene: Scene = {
      id: `announcement-${Date.now()}`,
      name: titleText.trim() || 'Announcement',
      type: 'presentation',
      content: {
        text: fullText,
      },
    };

    projectScene(scene, { direct });
    pushNotice({
      id: `slide-sent-${Date.now()}`,
      text: direct ? `Announcement slide projected Live` : `Announcement slide cued in Preview`,
      type: 'info',
      duration: 3,
      animation: 'slideDown',
    });
  };

  const handleTakeDownSlide = () => {
    clearProgram();
    pushNotice({
      id: `slide-clear-${Date.now()}`,
      text: 'Slide taken down from Program',
      type: 'info',
      duration: 2,
      animation: 'slideDown',
    });
  };

  const handleClearAlert = () => {
    dismissAlert();
    pushNotice({
      id: `alert-clear-${Date.now()}`,
      text: 'Broadcast overlay stopped and cleared',
      type: 'info',
      duration: 2,
      animation: 'slideDown',
    });
  };

  const handleAddToQueue = (title?: string, text?: string) => {
    const targetTitle = title || titleText;
    const targetText = text || messageText;
    if (!targetText.trim()) return;

    const fullText = targetTitle.trim()
      ? `${targetTitle.trim()}\n\n${targetText.trim()}`
      : targetText.trim();

    const alertId = `alert-${Date.now()}`;
    const alertConfig: Alert | undefined = mode === 'slide' ? undefined : {
      id: alertId,
      text: targetText.trim(),
      type: alertType,
      position: position,
      direction: direction,
      speed: speed,
      cycles: cycles,
      duration: 0,
      animation: 'crawl',
    };

    addToQueue({
      reference: targetTitle.trim() || 'Announcement',
      text: fullText,
      type: mode === 'overlay' ? 'ticker' : 'slide',
      source: 'Manual',
      alertConfig,
      scene: {
        id: `announcement-${Date.now()}`,
        name: targetTitle.trim() || 'Announcement',
        type: 'presentation',
        content: { text: fullText },
      },
    });

    pushNotice({
      id: `q-add-${Date.now()}`,
      text: 'Added announcement to service queue',
      type: 'info',
      duration: 3,
      animation: 'slideDown',
    });
  };

  // Notes actions
  const handleSaveNote = () => {
    if (saveDebounceTimer.current) clearTimeout(saveDebounceTimer.current);
    const finalTitle = noteTitle.trim() || 'Service Note';
    setSavedNotes((prev) => {
      const exists = prev.some((n) => n.id === activeNoteId);
      if (exists) {
        return prev.map((n) =>
          n.id === activeNoteId
            ? { ...n, title: finalTitle, content: noteContent, updatedAt: Date.now() }
            : n
        );
      }
      return [...prev, { id: activeNoteId, title: finalTitle, content: noteContent, updatedAt: Date.now() }];
    });
    setIsSavedFlash(true);
    setTimeout(() => setIsSavedFlash(false), 1500);
  };

  const handleCreateNewNote = () => {
    const newId = `note-${Date.now()}`;
    const newNote: SavedNote = {
      id: newId,
      title: `Note ${savedNotes.length + 1}`,
      content: '',
      updatedAt: Date.now(),
    };
    setSavedNotes((prev) => [newNote, ...prev]);
    setActiveNoteId(newId);
    setNoteTitle(newNote.title);
    setNoteContent('');
    setIsNotesListOpen(false);
    pushNotice({ id: `note-new-${Date.now()}`, text: 'Created new note', type: 'info', duration: 2, animation: 'slideDown' });
  };

  const handleDuplicateNote = (note: SavedNote, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const newId = `note-${Date.now()}`;
    const dupNote: SavedNote = {
      id: newId,
      title: `${note.title} (Copy)`,
      content: note.content,
      updatedAt: Date.now(),
    };
    setSavedNotes((prev) => [dupNote, ...prev]);
    setActiveNoteId(newId);
    setNoteTitle(dupNote.title);
    setNoteContent(dupNote.content);
    pushNotice({ id: `note-dup-${Date.now()}`, text: `Duplicated "${note.title}"`, type: 'info', duration: 2, animation: 'slideDown' });
  };

  const handleDeleteNote = (noteId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (savedNotes.length <= 1) {
      const resetNote = { id: 'default', title: 'Service Notes', content: '', updatedAt: Date.now() };
      setSavedNotes([resetNote]);
      setActiveNoteId('default');
      setNoteTitle(resetNote.title);
      setNoteContent('');
      return;
    }
    const filtered = savedNotes.filter((n) => n.id !== noteId);
    setSavedNotes(filtered);
    if (activeNoteId === noteId) {
      const next = filtered[0];
      setActiveNoteId(next.id);
      setNoteTitle(next.title);
      setNoteContent(next.content);
    }
    pushNotice({ id: `note-del-${Date.now()}`, text: 'Deleted note', type: 'info', duration: 2, animation: 'slideDown' });
  };

  const handleCopyNotes = async (contentToCopy?: string) => {
    const text = contentToCopy ?? noteContent;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNote(true);
      pushNotice({ id: `note-copy-${Date.now()}`, text: 'Copied note text to clipboard', type: 'info', duration: 2, animation: 'slideDown' });
      setTimeout(() => setCopiedNote(false), 2000);
    } catch {
      pushNotice({ id: `note-err-${Date.now()}`, text: 'Failed to copy notes', type: 'warning', duration: 2, animation: 'slideDown' });
    }
  };

  const handleLoadNoteToLive = (note?: SavedNote) => {
    const target = note || activeNote;
    if (!target.content.trim()) {
      pushNotice({ id: `note-empty-${Date.now()}`, text: 'Note content is empty', type: 'warning', duration: 2, animation: 'slideDown' });
      return;
    }
    setMessageText(target.content.trim());
    if (target.title.trim()) setTitleText(target.title.trim());
    setViewTab('broadcast');
    setIsNotesListOpen(false);
    pushNotice({ id: `note-to-bcast-${Date.now()}`, text: `Loaded "${target.title}" into broadcast editor`, type: 'info', duration: 2, animation: 'slideDown' });
  };

  const handleQuickProjectNote = (note: SavedNote, direct: boolean = true) => {
    if (!note.content.trim()) return;
    const fullText = note.title.trim()
      ? `${note.title.trim()}\n\n${note.content.trim()}`
      : note.content.trim();

    const scene: Scene = {
      id: `announcement-${Date.now()}`,
      name: note.title.trim() || 'Announcement',
      type: 'presentation',
      content: { text: fullText },
    };

    projectScene(scene, { direct });
    saveToRecent(note.content);
    pushNotice({
      id: `slide-quick-${Date.now()}`,
      text: direct ? `Projected "${note.title}" Live` : `Cued "${note.title}" in Preview`,
      type: 'info',
      duration: 3,
      animation: 'slideDown',
    });
  };

  const handleQuickTickerNote = (note: SavedNote) => {
    if (!note.content.trim()) return;
    saveToRecent(note.content);
    triggerAlert({
      id: `alert-${Date.now()}`,
      text: note.content.trim(),
      type: alertType,
      position: position,
      direction: direction,
      speed: speed,
      cycles: cycles,
      duration: 0,
      animation: 'crawl',
    });
    pushNotice({
      id: `ticker-quick-${Date.now()}`,
      text: `Broadcasting ticker "${note.title}"`,
      type: 'info',
      duration: 3,
      animation: 'slideDown',
    });
  };

  // Filtered notes by search query
  const filteredNotes = useMemo(() => {
    if (!noteSearch.trim()) return savedNotes;
    const q = noteSearch.toLowerCase();
    return savedNotes.filter(
      (n) => n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q)
    );
  }, [savedNotes, noteSearch]);

  // History delete actions
  const handleDeleteHistorySingle = (index: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setRecentList((prev) => {
      const updated = prev.filter((_, i) => i !== index);
      try {
        localStorage.setItem(STORAGE_KEY_RECENT, JSON.stringify(updated));
      } catch {}
      return updated;
    });
    setSelectedHistoryIndices((prev) => {
      const next = new Set(prev);
      next.delete(index);
      return next;
    });
  };

  const handleDeleteSelectedHistory = () => {
    if (selectedHistoryIndices.size === 0) return;
    setRecentList((prev) => {
      const updated = prev.filter((_, i) => !selectedHistoryIndices.has(i));
      try {
        localStorage.setItem(STORAGE_KEY_RECENT, JSON.stringify(updated));
      } catch {}
      return updated;
    });
    setSelectedHistoryIndices(new Set());
    setIsHistorySelectMode(false);
    pushNotice({ id: `hist-del-${Date.now()}`, text: 'Deleted selected history items', type: 'info', duration: 2, animation: 'slideDown' });
  };

  const toggleHistoryCheck = (index: number) => {
    setSelectedHistoryIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const toggleSelectAllHistory = () => {
    if (selectedHistoryIndices.size === recentList.length) {
      setSelectedHistoryIndices(new Set());
    } else {
      setSelectedHistoryIndices(new Set(recentList.map((_, i) => i)));
    }
  };

  return (
    <Block
      className="blk-fill"
      title="Announce"
      subtitle={activeAlert?.text ? "On Air" : undefined}
      tools={
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {/* Tab 1: Broadcast */}
          <button
            type="button"
            onClick={() => setViewTab('broadcast')}
            title="Broadcast Live Announcements & Overlays"
            style={{
              height: 24,
              padding: '0 6px',
              fontSize: 11,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              background: viewTab === 'broadcast' ? 'var(--chrome-control-active)' : 'transparent',
              border: 'none',
              borderRadius: 4,
              color: viewTab === 'broadcast' ? 'var(--tally-preview)' : 'var(--text-secondary)',
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
            </svg>
            <span>Live</span>
          </button>

          {/* Tab 2: Service Notes */}
          <button
            type="button"
            onClick={() => setViewTab('notes')}
            title="Manage, create, and browse saved service notes and announcements"
            style={{
              height: 24,
              padding: '0 6px',
              fontSize: 11,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              background: viewTab === 'notes' ? 'var(--chrome-control-active)' : 'transparent',
              border: 'none',
              borderRadius: 4,
              color: viewTab === 'notes' ? 'var(--tally-preview)' : 'var(--text-secondary)',
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
            </svg>
            <span>Notes ({savedNotes.length})</span>
          </button>

          {/* Tab 3: History */}
          <button
            type="button"
            onClick={() => setViewTab('history')}
            title="Recent announcements history"
            style={{
              height: 24,
              padding: '0 6px',
              fontSize: 11,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              background: viewTab === 'history' ? 'var(--chrome-control-active)' : 'transparent',
              border: 'none',
              borderRadius: 4,
              color: viewTab === 'history' ? 'var(--tally-preview)' : 'var(--text-secondary)',
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
            <span>History ({recentList.length})</span>
          </button>

          {/* Clear active overlay if currently on air */}
          {activeAlert?.text && (
            <button
              type="button"
              onClick={handleClearAlert}
              title="Stop live overlay from screens"
              style={{
                height: 22,
                padding: '0 6px',
                fontSize: 10,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                background: 'rgba(239, 68, 68, 0.18)',
                border: '1px solid rgba(239, 68, 68, 0.4)',
                borderRadius: 4,
                color: '#ff6b6b',
                cursor: 'pointer',
                marginLeft: 4,
              }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
              <span>Stop</span>
            </button>
          )}
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
        
        {/* ========================================================= */}
        {/* VIEW 1: LIVE BROADCAST TAB                                */}
        {/* ========================================================= */}
        {viewTab === 'broadcast' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minHeight: 0 }}>
            {/* Top Mode Segment Bar */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 3, background: 'var(--bg-secondary)', padding: 3, borderRadius: 'var(--radius-sm)' }}>
              <button
                type="button"
                className="btn btn-sm"
                style={{
                  flex: 1,
                  fontSize: 11,
                  fontWeight: 600,
                  gap: 5,
                  background: mode === 'overlay' ? 'var(--chrome-control-active)' : 'transparent',
                  color: mode === 'overlay' ? 'var(--text-primary)' : 'var(--text-dim)',
                  border: 'none',
                  borderRadius: 4,
                  boxShadow: mode === 'overlay' ? '0 1px 3px rgba(0,0,0,0.4)' : 'none',
                }}
                onClick={() => setMode('overlay')}
                title="Broadcast lower-third or top crawling ticker over worship/video"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2" y="3" width="20" height="18" rx="2" />
                  <line x1="2" y1="16" x2="22" y2="16" stroke="currentColor" strokeWidth="2" />
                </svg>
                <span>Ticker</span>
              </button>

              <button
                type="button"
                className="btn btn-sm"
                style={{
                  flex: 1,
                  fontSize: 11,
                  fontWeight: 600,
                  gap: 5,
                  background: mode === 'slide' ? 'var(--chrome-control-active)' : 'transparent',
                  color: mode === 'slide' ? 'var(--text-primary)' : 'var(--text-dim)',
                  border: 'none',
                  borderRadius: 4,
                  boxShadow: mode === 'slide' ? '0 1px 3px rgba(0,0,0,0.4)' : 'none',
                }}
                onClick={() => setMode('slide')}
                title="Project as a clean full-screen slide"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2" y="3" width="20" height="14" rx="2" />
                  <line x1="8" y1="21" x2="16" y2="21" />
                  <line x1="12" y1="17" x2="12" y2="21" />
                </svg>
                <span>Fullscreen Slide</span>
              </button>
            </div>

            {/* Title / Header Input with Quick Load from Saved Notes */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <div style={{ position: 'relative', flex: 1 }}>
                <input
                  type="text"
                  className="input"
                  value={titleText}
                  onChange={(e) => setTitleText(e.target.value)}
                  placeholder="Header / Tag (e.g. ANNOUNCEMENT, NOTICE)"
                  style={{
                    width: '100%',
                    height: 28,
                    fontSize: 11,
                    fontWeight: 600,
                    letterSpacing: '0.03em',
                    textTransform: 'uppercase',
                    paddingLeft: 26,
                  }}
                />
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="var(--text-dim)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
                >
                  <polyline points="4 7 4 4 20 4 20 7" />
                  <line x1="9" y1="20" x2="15" y2="20" />
                  <line x1="12" y1="4" x2="12" y2="20" />
                </svg>
              </div>

              {/* Quick Load from Notes Selector */}
              {savedNotes.length > 0 && (
                <select
                  className="input"
                  value=""
                  onChange={(e) => {
                    const found = savedNotes.find((n) => n.id === e.target.value);
                    if (found) {
                      setTitleText(found.title);
                      setMessageText(found.content);
                      pushNotice({ id: `note-load-${Date.now()}`, text: `Loaded "${found.title}"`, type: 'info', duration: 2, animation: 'slideDown' });
                    }
                  }}
                  style={{
                    height: 28,
                    fontSize: 11,
                    padding: '0 6px',
                    maxWidth: 130,
                    background: 'var(--bg-secondary)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border-primary)',
                    borderRadius: 4,
                    cursor: 'pointer',
                  }}
                  title="Quick insert from saved notes"
                >
                  <option value="" disabled>Load Note...</option>
                  {savedNotes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title || 'Untitled Note'}
                    </option>
                  ))}
                </select>
              )}

              {messageText && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => { setMessageText(''); setTitleText('ANNOUNCEMENT'); textareaRef.current?.focus(); }}
                  title="Clear text"
                  style={{ height: 28, padding: '0 8px', fontSize: 11, color: 'var(--text-dim)', flexShrink: 0 }}
                >
                  Clear
                </button>
              )}
            </div>

            {/* Message Textarea */}
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 110 }}>
              <textarea
                ref={textareaRef}
                className="input"
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                placeholder={
                  mode === 'overlay'
                    ? "Enter message to scroll across the screen (e.g. Welcome to Sunday Service • Next prayer meeting Wednesday 7PM)..."
                    : "Type announcement text to project full screen..."
                }
                style={{
                  flex: 1,
                  width: '100%',
                  fontSize: 13,
                  lineHeight: 1.45,
                  resize: 'none',
                  fontFamily: 'inherit',
                  padding: '8px 10px',
                }}
              />
            </div>

            {/* Overlay Parameters (Only visible in Ticker Mode) */}
            {mode === 'overlay' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 8, background: 'var(--bg-elevated)', padding: '6px 8px', borderRadius: 6, border: '1px solid var(--border-primary)', alignItems: 'center' }}>
                <div>
                  <label style={{ ...type.caption, fontSize: 10, color: 'var(--text-dim)', display: 'block', marginBottom: 2 }}>Style</label>
                  <select
                    className="input"
                    value={alertType}
                    onChange={(e) => setAlertType(e.target.value as Alert['type'])}
                    style={{ height: 24, fontSize: 11, padding: '0 4px', width: '100%' }}
                  >
                    <option value="announcement">Announcement</option>
                    <option value="info">Information</option>
                    <option value="warning">Urgent / Alert</option>
                  </select>
                </div>

                <div>
                  <label style={{ ...type.caption, fontSize: 10, color: 'var(--text-dim)', display: 'block', marginBottom: 2 }}>Position</label>
                  <select
                    className="input"
                    value={position}
                    onChange={(e) => setPosition(e.target.value as 'top' | 'bottom')}
                    style={{ height: 24, fontSize: 11, padding: '0 4px', width: '100%' }}
                  >
                    <option value="bottom">Lower Third</option>
                    <option value="top">Top Banner</option>
                  </select>
                </div>

                <div>
                  <label style={{ ...type.caption, fontSize: 10, color: 'var(--text-dim)', display: 'block', marginBottom: 2 }}>Direction</label>
                  <select
                    className="input"
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as 'horizontal' | 'vertical')}
                    style={{ height: 24, fontSize: 11, padding: '0 4px', width: '100%' }}
                  >
                    <option value="horizontal">Horizontal Crawl</option>
                    <option value="vertical">Vertical Roll</option>
                  </select>
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                    <label style={{ ...type.caption, fontSize: 10, color: 'var(--text-dim)' }}>Speed</label>
                    <span style={{ fontSize: 10, fontWeight: 700, color: '#FF5500' }}>{speed.toFixed(1)}x</span>
                  </div>
                  <input
                    type="range"
                    min="0.3"
                    max="3.0"
                    step="0.1"
                    value={speed}
                    onChange={(e) => setSpeed(parseFloat(e.target.value))}
                    style={{
                      width: '100%',
                      height: 18,
                      accentColor: '#FF5500',
                      cursor: 'pointer',
                    }}
                    title={`Ticker Speed: ${speed.toFixed(1)}x`}
                  />
                </div>

                <div>
                  <label style={{ ...type.caption, fontSize: 10, color: 'var(--text-dim)', display: 'block', marginBottom: 2 }}>Cycles</label>
                  <select
                    className="input"
                    value={cycles}
                    onChange={(e) => setCycles(Number(e.target.value))}
                    style={{ height: 24, fontSize: 11, padding: '0 4px', width: '100%' }}
                  >
                    <option value={1}>1 Loop</option>
                    <option value={2}>2 Loops</option>
                    <option value={3}>3 Loops</option>
                    <option value={5}>5 Loops</option>
                    <option value={0}>Continuous</option>
                  </select>
                </div>
              </div>
            )}

            {/* Main Action Bar */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', paddingTop: 2 }}>
              {mode === 'slide' ? (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => handleSendSlide(true)}
                    style={{
                      flex: 1.3,
                      background: 'var(--bg-elevated)',
                      borderColor: 'var(--border-accent)',
                      color: 'var(--text-primary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 5,
                      fontWeight: 600,
                      height: 30,
                      fontSize: 12,
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                    <span>Project Live</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleTakeDownSlide}
                    title="Take down slide from Live Program"
                    style={{
                      flex: 1,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 5,
                      height: 30,
                      fontSize: 12,
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="6" y="6" width="12" height="12" rx="2" />
                    </svg>
                    <span>Take Down</span>
                  </button>

                  {isStudio && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => handleSendSlide(false)}
                      title="Stage in Preview"
                      style={{
                        height: 30,
                        padding: '0 10px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                        fontSize: 12,
                      }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                        <circle cx="12" cy="3" r="3" />
                      </svg>
                      <span>Preview</span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleSendOverlay}
                    style={{
                      flex: 1.4,
                      background: alertType === 'warning' ? 'rgba(239, 68, 68, 0.18)' : 'var(--bg-elevated)',
                      borderColor: alertType === 'warning' ? 'rgba(239, 68, 68, 0.4)' : 'var(--border-accent)',
                      color: alertType === 'warning' ? '#ff6b6b' : 'var(--text-primary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 5,
                      fontWeight: 600,
                      height: 30,
                      fontSize: 12,
                    }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                    <span>{activeAlert?.text ? 'Update Live' : 'Broadcast Live'}</span>
                  </button>

                  {activeAlert?.text && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleClearAlert}
                      title="Take down active overlay ticker"
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        height: 30,
                        fontSize: 12,
                      }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="6" y="6" width="12" height="12" rx="2" />
                      </svg>
                      <span>Take Down</span>
                    </button>
                  )}
                </>
              )}

              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleAddToQueue()}
                title="Add announcement to the service schedule / queue"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  padding: '0 10px',
                  height: 30,
                  fontSize: 12,
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>Queue</span>
              </button>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* VIEW 2: SERVICE NOTES EDITOR & POPUP SAVED NOTES LIST      */}
        {/* ========================================================= */}
        {viewTab === 'notes' && (
          <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, gap: 6, position: 'relative' }}>
            
            {/* Note Header Bar: Saved Notes Dropdown Trigger, + New Note, Title Input, Auto-save status */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, position: 'relative' }}>
              
              {/* Saved Notes Popover Trigger Button */}
              <div ref={notesDropdownRef} style={{ position: 'relative' }}>
                <button
                  type="button"
                  onClick={() => setIsNotesListOpen(!isNotesListOpen)}
                  title="Browse, search, and manage saved notes"
                  style={{
                    height: 28,
                    padding: '0 8px',
                    fontSize: 11.5,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    background: isNotesListOpen ? 'var(--chrome-control-active)' : 'var(--bg-secondary)',
                    border: '1px solid var(--border-primary)',
                    borderRadius: 'var(--radius-sm)',
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    transition: 'all 0.15s ease',
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="16" y1="13" x2="8" y2="13" />
                    <line x1="16" y1="17" x2="8" y2="17" />
                  </svg>
                  <span>Saved Notes</span>
                  <span style={{ fontSize: 10, opacity: 0.6, background: 'var(--bg-elevated)', padding: '0 4px', borderRadius: 8 }}>
                    {savedNotes.length}
                  </span>
                  <span style={{ fontSize: 8, opacity: 0.7 }}>{isNotesListOpen ? '▲' : '▼'}</span>
                </button>

                {/* Floating Saved Notes Popover Dropdown Card */}
                {isNotesListOpen && (
                  <div
                    style={{
                      position: 'absolute',
                      top: '100%',
                      left: 0,
                      marginTop: 4,
                      width: 280,
                      maxHeight: 340,
                      background: 'var(--bg-elevated, #1a1919)',
                      border: '1px solid var(--border-secondary, #333)',
                      borderRadius: 'var(--radius-md, 6px)',
                      boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: 8,
                      zIndex: 100,
                    }}
                  >
                    {/* Popover Header & Search Box */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                      <span style={{ fontSize: 11, fontWeight: fontWeight.bold, color: 'var(--text-primary)' }}>
                        Saved Notes List
                      </span>
                      <button
                        type="button"
                        onClick={handleCreateNewNote}
                        title="Create new note"
                        style={{
                          height: 20,
                          padding: '0 6px',
                          fontSize: 10,
                          fontWeight: 600,
                          background: 'var(--chrome-control)',
                          border: '1px solid var(--border-primary)',
                          borderRadius: 3,
                          color: 'var(--text-primary)',
                          cursor: 'pointer',
                        }}
                      >
                        + New
                      </button>
                    </div>

                    {/* Search notes filter */}
                    <div style={{ position: 'relative' }}>
                      <input
                        type="text"
                        className="input"
                        value={noteSearch}
                        onChange={(e) => setNoteSearch(e.target.value)}
                        placeholder="Filter notes..."
                        style={{
                          width: '100%',
                          height: 24,
                          fontSize: 10.5,
                          paddingLeft: 22,
                          paddingRight: noteSearch ? 20 : 6,
                        }}
                      />
                      <svg
                        width="10"
                        height="10"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="var(--text-dim)"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        style={{ position: 'absolute', left: 7, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
                      >
                        <circle cx="11" cy="11" r="8" />
                        <line x1="21" y1="21" x2="16.65" y2="16.65" />
                      </svg>
                      {noteSearch && (
                        <button
                          type="button"
                          onClick={() => setNoteSearch('')}
                          style={{
                            position: 'absolute',
                            right: 4,
                            top: '50%',
                            transform: 'translateY(-50%)',
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--text-dim)',
                            cursor: 'pointer',
                            fontSize: 10,
                            padding: '2px 4px',
                          }}
                        >
                          ✕
                        </button>
                      )}
                    </div>

                    {/* Scrollable Note Items */}
                    <div
                      style={{
                        maxHeight: 220,
                        overflowY: 'auto',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        paddingRight: 2,
                      }}
                    >
                      {filteredNotes.length === 0 ? (
                        <div style={{ color: 'var(--text-dim)', fontSize: 11, textAlign: 'center', padding: '16px 4px' }}>
                          No notes found.
                        </div>
                      ) : (
                        filteredNotes.map((note) => {
                          const isCur = note.id === activeNoteId;
                          const isHov = hoveredNoteId === note.id;
                          const snippet = note.content
                            ? note.content.replace(/\n+/g, ' ').slice(0, 60)
                            : 'Empty note...';

                          return (
                            <div
                              key={note.id}
                              onClick={() => {
                                setActiveNoteId(note.id);
                                setIsNotesListOpen(false);
                              }}
                              onMouseEnter={() => setHoveredNoteId(note.id)}
                              onMouseLeave={() => setHoveredNoteId(null)}
                              style={{
                                padding: '5px 7px',
                                borderRadius: 4,
                                background: isCur
                                  ? 'var(--chrome-control-active)'
                                  : isHov
                                    ? 'var(--bg-hover)'
                                    : 'var(--bg-secondary)',
                                border: `1px solid ${
                                  isCur ? 'var(--border-accent)' : 'var(--border-primary)'
                                }`,
                                cursor: 'pointer',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 2,
                                transition: 'all 0.1s ease',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                                <span
                                  style={{
                                    fontSize: 11,
                                    fontWeight: isCur ? fontWeight.bold : fontWeight.semibold,
                                    color: isCur ? 'var(--text-primary)' : 'var(--text-secondary)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    flex: 1,
                                  }}
                                >
                                  {note.title || 'Untitled Note'}
                                </span>

                                <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                                  {/* Duplicate */}
                                  <button
                                    type="button"
                                    onClick={(e) => handleDuplicateNote(note, e)}
                                    title="Duplicate note"
                                    style={{
                                      width: 16,
                                      height: 16,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      border: 'none',
                                      background: 'transparent',
                                      color: 'var(--text-dim)',
                                      cursor: 'pointer',
                                      padding: 0,
                                    }}
                                  >
                                    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                    </svg>
                                  </button>

                                  {/* Delete */}
                                  {savedNotes.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={(e) => handleDeleteNote(note.id, e)}
                                      title="Delete note"
                                      style={{
                                        width: 16,
                                        height: 16,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        border: 'none',
                                        background: 'transparent',
                                        color: 'var(--tally-fault, #ff6b6b)',
                                        cursor: 'pointer',
                                        padding: 0,
                                      }}
                                    >
                                      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                        <line x1="18" y1="6" x2="6" y2="18" />
                                        <line x1="6" y1="6" x2="18" y2="18" />
                                      </svg>
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div style={{ fontSize: 9.5, color: 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {snippet}
                              </div>

                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 8.5, color: 'var(--text-dim)', opacity: 0.8 }}>
                                <span>{formatNoteTime(note.updatedAt)}</span>
                                <span>{note.content.length}c</span>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Quick + New Button */}
              <button
                type="button"
                onClick={handleCreateNewNote}
                title="Create a new note"
                style={{
                  height: 28,
                  padding: '0 8px',
                  fontSize: 11.5,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border-primary)',
                  borderRadius: 'var(--radius-sm)',
                  color: 'var(--text-primary)',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>New</span>
              </button>

              {/* Note Title Input */}
              <div style={{ position: 'relative', flex: 1 }}>
                <input
                  type="text"
                  className="input"
                  value={noteTitle}
                  onChange={(e) => updateActiveNoteContent(e.target.value, noteContent)}
                  onBlur={handleSaveNote}
                  placeholder="Note Title / Subject..."
                  style={{
                    width: '100%',
                    height: 28,
                    fontSize: 12,
                    fontWeight: fontWeight.bold,
                    paddingLeft: 26,
                  }}
                />
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="var(--text-dim)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
                >
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                </svg>
              </div>

              {/* Auto-saved indicator with stats */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, padding: '0 2px' }}>
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: 'var(--tally-preview, #22c55e)',
                    boxShadow: '0 0 5px rgba(34, 197, 94, 0.6)',
                  }}
                />
                <span style={{ fontSize: 10, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                  {isSavedFlash ? 'Saved!' : 'Auto-saved'}
                </span>
                <span style={{ fontSize: 10, color: 'var(--text-dim)', opacity: 0.7, marginLeft: 2, whiteSpace: 'nowrap' }}>
                  • {noteContent.split(/\s+/).filter(Boolean).length}w
                </span>
              </div>
            </div>

            {/* Note Content Textarea */}
            <textarea
              className="input"
              value={noteContent}
              onChange={(e) => updateActiveNoteContent(noteTitle, e.target.value)}
              onBlur={handleSaveNote}
              placeholder="Type rundown notes, announcements, speaker cues, or media instructions for this service..."
              style={{
                flex: 1,
                width: '100%',
                fontSize: 13,
                lineHeight: 1.5,
                resize: 'none',
                fontFamily: 'inherit',
                padding: '10px 12px',
                minHeight: 120,
              }}
            />

            {/* Note Actions Toolbar */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'nowrap', paddingTop: 2 }}>
              {/* Broadcast / Project Slide Button */}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleQuickProjectNote(activeNote, true)}
                title="Project this note as a live presentation slide"
                style={{
                  flex: 1.2,
                  background: 'var(--bg-elevated)',
                  borderColor: 'var(--border-accent)',
                  color: 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  height: 30,
                  fontSize: 11.5,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
                <span>Project Slide</span>
              </button>

              {/* Broadcast Ticker Button */}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleQuickTickerNote(activeNote)}
                title="Broadcast this note as a crawling lower-third ticker overlay"
                style={{
                  flex: 1.1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  height: 30,
                  fontSize: 11.5,
                  whiteSpace: 'nowrap',
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2" y="3" width="20" height="18" rx="2" />
                  <line x1="2" y1="16" x2="22" y2="16" stroke="currentColor" strokeWidth="2" />
                </svg>
                <span>Ticker</span>
              </button>

              {/* Load to Live Editor */}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleLoadNoteToLive(activeNote)}
                title="Load note text into the live announcement broadcast editor"
                style={{
                  flex: 1,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  height: 30,
                  fontSize: 11.5,
                  whiteSpace: 'nowrap',
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
                </svg>
                <span>Edit in Live</span>
              </button>

              {/* Add to Queue */}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleAddToQueue(noteTitle, noteContent)}
                title="Add note to service schedule queue"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  height: 30,
                  padding: '0 10px',
                  fontSize: 11.5,
                  whiteSpace: 'nowrap',
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>Queue</span>
              </button>

              {/* Copy Button (Icon only) */}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleCopyNotes()}
                title={copiedNote ? "Copied note text to clipboard!" : "Copy note text"}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 32,
                  height: 30,
                  padding: 0,
                  flexShrink: 0,
                }}
              >
                {copiedNote ? (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--tally-preview, #22c55e)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                )}
              </button>
            </div>
          </div>
        )}

        {/* ========================================================= */}
        {/* VIEW 3: RECENT HISTORY TAB WITH MULTI-DELETE & HOVER DEL  */}
        {/* ========================================================= */}
        {viewTab === 'history' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, height: '100%', minHeight: 0 }}>
            {/* History Toolbar */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ ...type.caption, color: 'var(--text-secondary)', fontSize: 11, fontWeight: 600 }}>
                  Recent Messages ({recentList.length})
                </span>
                {recentList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsHistorySelectMode(!isHistorySelectMode);
                      setSelectedHistoryIndices(new Set());
                    }}
                    style={{
                      height: 20,
                      padding: '0 6px',
                      fontSize: 10,
                      fontWeight: 600,
                      background: isHistorySelectMode ? 'rgba(34, 197, 94, 0.2)' : 'var(--bg-elevated)',
                      border: `1px solid ${isHistorySelectMode ? 'var(--tally-preview)' : 'var(--border-primary)'}`,
                      borderRadius: 3,
                      color: isHistorySelectMode ? 'var(--tally-preview)' : 'var(--text-secondary)',
                      cursor: 'pointer',
                    }}
                  >
                    {isHistorySelectMode ? 'Cancel' : 'Select'}
                  </button>
                )}
              </div>

              {/* Action Buttons */}
              {isHistorySelectMode ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    onClick={toggleSelectAllHistory}
                    style={{
                      padding: '2px 6px',
                      fontSize: 10,
                      background: 'transparent',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                      borderRadius: 3,
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                    }}
                  >
                    {selectedHistoryIndices.size === recentList.length ? 'Deselect All' : 'Select All'}
                  </button>
                  <button
                    type="button"
                    disabled={selectedHistoryIndices.size === 0}
                    onClick={handleDeleteSelectedHistory}
                    style={{
                      padding: '2px 8px',
                      fontSize: 10,
                      fontWeight: 700,
                      background: selectedHistoryIndices.size > 0 ? 'var(--tally-fault, #ef4444)' : 'var(--bg-elevated)',
                      border: 'none',
                      borderRadius: 3,
                      color: '#ffffff',
                      cursor: selectedHistoryIndices.size > 0 ? 'pointer' : 'default',
                      opacity: selectedHistoryIndices.size > 0 ? 1 : 0.4,
                    }}
                  >
                    Delete ({selectedHistoryIndices.size})
                  </button>
                </div>
              ) : (
                recentList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setRecentList([]);
                      localStorage.removeItem(STORAGE_KEY_RECENT);
                    }}
                    style={{
                      fontSize: 10,
                      padding: '1px 5px',
                      color: 'var(--text-dim)',
                      background: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                    }}
                    title="Clear all recent history"
                  >
                    Clear All
                  </button>
                )
              )}
            </div>

            {recentList.length === 0 ? (
              <div style={{ color: 'var(--text-dim)', fontSize: 12, textAlign: 'center', padding: '30px 16px' }}>
                No recent announcement messages stored yet.
              </div>
            ) : (
              <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, paddingRight: 2 }}>
                {recentList.map((item, idx) => {
                  const isChecked = selectedHistoryIndices.has(idx);
                  const isHovered = hoveredHistoryIndex === idx;
                  return (
                    <div
                      key={idx}
                      onMouseEnter={() => setHoveredHistoryIndex(idx)}
                      onMouseLeave={() => setHoveredHistoryIndex(null)}
                      onClick={() => {
                        if (isHistorySelectMode) {
                          toggleHistoryCheck(idx);
                        } else {
                          setMessageText(item);
                          setViewTab('broadcast');
                          textareaRef.current?.focus();
                        }
                      }}
                      style={{
                        padding: '6px 8px',
                        borderRadius: 4,
                        background: isChecked ? 'rgba(239, 68, 68, 0.08)' : isHovered ? 'var(--bg-hover)' : 'var(--bg-elevated)',
                        border: `1px solid ${isChecked ? 'var(--tally-fault, #ef4444)' : 'var(--border-primary)'}`,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        transition: 'all 0.15s ease',
                      }}
                      title={isHistorySelectMode ? 'Click to select' : 'Click to load into broadcast editor'}
                    >
                      {isHistorySelectMode && (
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleHistoryCheck(idx)}
                          onClick={(e) => e.stopPropagation()}
                          style={{ accentColor: 'var(--tally-fault, #ef4444)', cursor: 'pointer', margin: 0, flexShrink: 0 }}
                        />
                      )}

                      <div
                        style={{
                          flex: 1,
                          fontSize: 11.5,
                          color: 'var(--text-primary)',
                          lineHeight: 1.35,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item}
                      </div>

                      {!isHistorySelectMode && (
                        <button
                          type="button"
                          onClick={(e) => handleDeleteHistorySingle(idx, e)}
                          title="Delete from history"
                          style={{
                            padding: '1px 5px',
                            background: 'transparent',
                            border: 'none',
                            borderRadius: 3,
                            color: 'var(--text-dim)',
                            cursor: isHovered ? 'pointer' : 'default',
                            opacity: isHovered ? 0.8 : 0,
                            pointerEvents: isHovered ? 'auto' : 'none',
                            transition: 'opacity 0.15s ease, color 0.15s ease',
                            fontSize: 11,
                            flexShrink: 0,
                          }}
                          onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--tally-fault, #ef4444)'; }}
                          onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--text-dim)'; }}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

      </div>
    </Block>
  );
}
