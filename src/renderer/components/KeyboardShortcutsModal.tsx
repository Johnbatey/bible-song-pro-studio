import React, { useEffect } from 'react';
import { ModalShell } from './modal/ModalShell';

export interface KeyboardShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  description: string;
}

interface ShortcutCategory {
  title: string;
  color: string;
  items: ShortcutItem[];
}

const SHORTCUT_CATEGORIES: ShortcutCategory[] = [
  {
    title: 'Live Output & Presentation',
    color: '#FF5500',
    items: [
      { keys: ['→', 'Space', 'PgDn'], description: 'Next slide / verse / song section' },
      { keys: ['←', 'PgUp'], description: 'Previous slide / verse' },
      { keys: ['ESC'], description: 'Clear output (Standby / Black screen)' },
      { keys: ['⌘', '⇧', 'B'], description: 'Emergency audience blackout' },
      { keys: ['F5', '⌘', 'T'], description: 'Studio mode Take / Transition' },
    ],
  },
  {
    title: 'Spotlight & Navigation',
    color: '#38bdf8',
    items: [
      { keys: ['⌘', 'K'], description: 'Global Spotlight search (Scripture, Songs, Slides)' },
      { keys: ['?'], description: 'Open Keyboard Shortcuts cheat sheet' },
      { keys: ['⌘', ','], description: 'Open Application Settings' },
      { keys: ['⌘', 'D'], description: 'Toggle Output Mode (Fullscreen ↔ Lower-Third)' },
      { keys: ['⌘', 'M'], description: 'Toggle Studio Mode (Live ↔ Preview)' },
    ],
  },
  {
    title: 'Slide Editor Studio',
    color: '#a855f7',
    items: [
      { keys: ['⌘', 'Z'], description: 'Undo last element move / edit' },
      { keys: ['⌘', '⇧', 'Z'], description: 'Redo action' },
      { keys: ['⌘', 'E'], description: 'Launch Pro Slide Editor' },
      { keys: ['⌫', 'Del'], description: 'Delete selected shape, text or media layer' },
      { keys: ['↑', '↓', '←', '→'], description: 'Nudge selected object (Hold Shift for 10px)' },
    ],
  },
  {
    title: 'Workspace Ergonomics',
    color: '#10b981',
    items: [
      { keys: ['Double Click'], description: 'Instant Take / Go Live on slide or scripture' },
      { keys: ['Right Click'], description: 'Context menu for verse / slide / song actions' },
      { keys: ['Drag & Drop'], description: 'Import PowerPoint, video clips, and song files' },
      { keys: ['Click & Drag'], description: 'Dock splitting and custom workspace layout' },
    ],
  },
];

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ isOpen, onClose }) => {
  useEffect(() => {
    if (!isOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <ModalShell
      size="xl"
      title="Keyboard Shortcuts & Operator Cheat Sheet"
      subtitle="High-speed control keys for live production & worship presentation"
      onClose={onClose}
      footerNote={
        <span>
          Press <kbd className="shortcuts-modal-kbd" style={{ minWidth: 'auto', height: 18, padding: '0 5px' }}>?</kbd>{' '}
          or <kbd className="shortcuts-modal-kbd" style={{ minWidth: 'auto', height: 18, padding: '0 5px' }}>ESC</kbd>{' '}
          to toggle this cheat sheet
        </span>
      }
      footer={
        <button type="button" className="bsp-modal__btn bsp-modal__btn--secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: 14,
        }}
      >
        {SHORTCUT_CATEGORIES.map((cat) => (
          <div key={cat.title} className="shortcuts-modal-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  backgroundColor: cat.color,
                }}
              />
              <span style={{ fontSize: '11.5px', fontWeight: 750, color: 'var(--text-primary, #F5F3F1)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {cat.title}
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {cat.items.map((item, i) => (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    fontSize: '12px',
                  }}
                >
                  <span style={{ color: 'var(--text-secondary, #F5F3F1)', flex: 1, minWidth: 0, fontSize: '12px', fontWeight: 500 }}>
                    {item.description}
                  </span>

                  <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                    {item.keys.map((k, ki) => (
                      <kbd key={ki} className="shortcuts-modal-kbd">
                        {k}
                      </kbd>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </ModalShell>
  );
};
