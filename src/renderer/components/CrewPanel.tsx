import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Block, BlockButton } from './Block';
import { CrewPairingCode } from './CrewPairingCode';
import { useAppStore } from '../stores/appStore';
import { openDock } from './dock/dockController';
import { requestMessageSync } from '../utils/message-sync';
import { type, fontWeight } from '../styles/type';
import type { CrewDevice, CrewMessage } from '../types';

/**
 * Crew — the media team's line to the desk.
 *
 * Notes arrive here from the phones on the remote page. Nothing in this panel
 * projects: the two verbs an operator has are Copy, which puts the text on the
 * clipboard for whatever they do next, and To Announce, which loads it into
 * the Announce dock exactly as if they had typed it there. A photo or clip a
 * phone attached is already in the Media library by the time the message is
 * drawn, so it is cued like any other library entry.
 *
 * The desk can answer everyone it has connected or one person among them; the
 * reply travels over the same socket the remote page already holds.
 *
 * Pair carries the phone pairing code the chat card shows in its QR tab. While
 * this dock is open the floating card's launcher is hidden, so without it the
 * code would be out of reach exactly when the team asks for it; it is the same
 * component, so the barcode and the fallback addresses are the same link.
 */
export function CrewPanel() {
  const pushNotice = useAppStore((s) => s.notify);
  const [messages, setMessages] = useState<CrewMessage[]>([]);
  const [devices, setDevices] = useState<CrewDevice[]>([]);
  const [target, setTarget] = useState('all');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [clearArmed, setClearArmed] = useState(false);
  /* QR, Messages, Media — the card's own three views, in the same order, one
     component behind the first. The code is here because the card's launcher
     is hidden while this dock is open, and the two surfaces share the panel so
     they cannot drift. */
  const [tab, setTab] = useState<'qr' | 'messages' | 'media'>('messages');
  /* The message the operator is answering, if any. WhatsApp's quote, not a
     separate thread: the reply stays in the one conversation and carries the
     line it answers with it. */
  const [replyingTo, setReplyingTo] = useState<CrewMessage | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const copiedTimer = useRef<number | null>(null);
  const clearTimer = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    window.BSP?.crew?.list?.().then((res) => {
      if (!alive || !res?.ok) return;
      setMessages(res.messages || []);
      setDevices(res.devices || []);
    }).catch(() => {});
    const off = window.BSP?.crew?.onChanged?.((payload) => {
      if (!alive) return;
      setMessages(payload.messages || []);
      setDevices(payload.devices || []);
    });
    return () => {
      alive = false;
      off?.();
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      if (clearTimer.current) clearTimeout(clearTimer.current);
    };
  }, []);

  /* A device that dropped is not a target any more — quietly send the reply to
     the room rather than failing when the operator presses Send. */
  useEffect(() => {
    if (target !== 'all' && !devices.some((device) => device.key === target)) setTarget('all');
  }, [devices, target]);

  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const notify = (text: string, kind: 'info' | 'warning' = 'info') => {
    pushNotice({ id: `crew-${Date.now()}`, text, type: kind, duration: 3, animation: 'slideDown' });
  };

  const copy = async (message: CrewMessage) => {
    const text = (message.text || message.attachment?.name || '').trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(message.id);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      notify('Could not copy that message', 'warning');
    }
  };

  /* The same hand-off the Queue uses: the Announce panel opens with the text
     in its editor, and the operator still has to send it themselves. */
  const toAnnounce = (message: CrewMessage) => {
    const text = (message.text || '').trim();
    if (!text) return;
    /* Through the shared request: an Announce dock in a window of its own still
       gets the text, where the bare event used to stop at the boundary. */
    requestMessageSync({
      title: message.fromName ? `From ${message.fromName}` : 'From the crew',
      text,
      type: 'slide',
    });
    openDock('messages');
    notify('Loaded into Announce');
  };

  const done = async (message: CrewMessage) => {
    const res = await window.BSP?.crew?.remove?.(message.id);
    if (res?.messages) setMessages(res.messages);
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    const quoted = replyingTo
      ? {
        id: replyingTo.id,
        fromName: replyingTo.fromName,
        text: replyingTo.text,
        attachmentName: replyingTo.attachment?.name || '',
      }
      : null;
    const res = await window.BSP?.crew?.send?.({ toKey: target, text, replyTo: quoted });
    setSending(false);
    if (!res?.ok) {
      notify(res?.error || 'Could not send that message', 'warning');
      return;
    }
    setDraft('');
    setReplyingTo(null);
    if (res.messages) setMessages(res.messages);
  };

  const clearAll = async () => {
    if (!clearArmed) {
      setClearArmed(true);
      if (clearTimer.current) clearTimeout(clearTimer.current);
      clearTimer.current = window.setTimeout(() => setClearArmed(false), 3000);
      return;
    }
    if (clearTimer.current) clearTimeout(clearTimer.current);
    setClearArmed(false);
    const res = await window.BSP?.crew?.clear?.();
    if (res?.messages) setMessages(res.messages);
  };

  const targetName = useMemo(() => {
    if (target === 'all') return 'Everyone connected';
    return devices.find((device) => device.key === target)?.name || 'Everyone connected';
  }, [target, devices]);

  /* Everything a phone attached, in the order it arrived: the card's Media
     view, from the same thread. */
  const media = useMemo(() => messages.filter((message) => message.attachment), [messages]);

  return (
    <Block
      className="blk-fill"
      title="Crew"
      subtitle={devices.length ? `${devices.length} connected` : undefined}
      tools={
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            title={devices.length ? devices.map((device) => device.name).join(', ') : 'No phones on the remote page'}
            style={{ ...type.caption, color: devices.length ? 'var(--tally-preview)' : 'var(--text-dim)' }}
          >
            {devices.length} connected
          </span>
          <BlockButton
            onClick={clearAll}
            title="Remove every message from this inbox"
            style={clearArmed ? { color: 'var(--tally-program)', borderColor: 'var(--tally-program)' } : undefined}
          >
            {clearArmed ? 'Sure?' : 'Clear'}
          </BlockButton>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
        <nav style={{ display: 'flex', gap: 4, paddingBottom: 8, flex: '0 0 auto' }}>
          {DOCK_VIEWS.map((view) => (
            <BlockButton
              key={view.id}
              onClick={() => setTab(view.id)}
              title={view.title}
              style={tab === view.id ? { color: 'var(--accent)', borderColor: 'var(--accent)' } : undefined}
            >
              {view.label}
            </BlockButton>
          ))}
        </nav>
        {tab === 'qr' ? (
          <CrewPairingCode size={176} />
        ) : tab === 'media' ? (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              gap: 6,
              alignContent: 'start',
            }}
          >
            {media.length === 0 && (
              <p
                style={{
                  ...type.secondary,
                  color: 'var(--text-dim)',
                  margin: 'auto',
                  padding: 20,
                  textAlign: 'center',
                  gridColumn: '1 / -1',
                }}
              >
                Photos, videos and voice notes sent in this chat appear here. Nothing is on air until
                you cue it from the Media dock.
              </p>
            )}
            {media.slice().reverse().map((message) => (
              <button
                key={message.id}
                type="button"
                onClick={() => openDock('media')}
                title={`${message.attachment?.name || 'File'} — open the Media dock`}
                style={{
                  minWidth: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 2,
                  padding: '7px 8px',
                  background: 'var(--bg-primary)',
                  border: '1px solid var(--border-primary)',
                  borderRadius: 'var(--radius-sm)',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <span style={{ ...type.caption, fontWeight: fontWeight.semibold, color: 'var(--tally-preview)' }}>
                  {message.attachment?.type === 'video' ? 'Video' : message.attachment?.type === 'image' ? 'Image' : 'File'}
                </span>
                <span
                  style={{
                    ...type.caption,
                    color: 'var(--text-secondary)',
                    width: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {message.attachment?.name}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <>
          <div
            ref={threadRef}
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              paddingRight: 2,
            }}
          >
            {messages.length === 0 && (
              <div style={{ margin: 'auto', textAlign: 'center', maxWidth: 260, padding: 20 }}>
                <div style={{ ...type.heading, color: 'var(--text-secondary)' }}>No messages yet</div>
                <div style={{ ...type.secondary, color: 'var(--text-dim)', marginTop: 4 }}>
                  The media team can send a note or a file from the chat button on the remote page. Nothing they send
                  reaches a screen until you choose it.
                </div>
              </div>
            )}

            {messages.map((message) => {
              const mine = message.direction === 'out';
              return (
                <div
                  key={message.id}
                  style={{
                    alignSelf: mine ? 'flex-end' : 'flex-start',
                    maxWidth: '92%',
                    background: mine ? 'var(--bg-secondary)' : 'var(--bg-primary)',
                    border: '1px solid var(--border-primary)',
                    borderLeft: mine ? '1px solid var(--border-primary)' : '2px solid var(--tally-program)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '7px 9px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ ...type.caption, fontWeight: fontWeight.semibold, color: 'var(--text-primary)' }}>
                      {mine
                        ? (message.to === 'device'
                          ? `To ${message.toName || 'one phone'}`
                          : message.to === 'selected'
                            ? `To ${message.toName || 'several phones'}`
                            : 'To everyone')
                        : (message.fromName || 'Phone')}
                    </span>
                    <span style={{ ...type.caption, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                      {new Date(message.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </span>
                  </div>

                  {message.replyTo && (
                    <div
                      title={message.replyTo.text || message.replyTo.attachmentName}
                      style={{
                        marginTop: 4,
                        padding: '3px 7px',
                        background: 'var(--bg-primary)',
                        borderLeft: '2px solid var(--tally-link)',
                        borderRadius: 3,
                        overflow: 'hidden',
                      }}
                    >
                      <div style={{ ...type.caption, fontWeight: fontWeight.semibold, color: 'var(--tally-link)' }}>
                        {message.replyTo.fromName}
                      </div>
                      <div style={{ ...type.caption, color: 'var(--text-dim)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {message.replyTo.text || message.replyTo.attachmentName}
                      </div>
                    </div>
                  )}

                  {message.text && (
                    <div style={{ ...type.body, marginTop: 3, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {message.text}
                    </div>
                  )}

                  {message.attachment && (
                    <button
                      type="button"
                      onClick={() => openDock('media')}
                      title="Open the Media dock"
                      style={{
                        marginTop: 6,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        width: '100%',
                        padding: '5px 7px',
                        background: 'var(--bg-primary)',
                        border: '1px solid var(--border-primary)',
                        borderRadius: 'var(--radius-sm)',
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                      </svg>
                      <span style={{ ...type.caption, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {message.attachment.name}
                      </span>
                      <span style={{ ...type.caption, color: 'var(--tally-preview)', marginLeft: 'auto', whiteSpace: 'nowrap' }}>
                        In Media
                      </span>
                    </button>
                  )}

                  {message.attachmentError && (
                    <div style={{ ...type.caption, color: 'var(--tally-fault)', marginTop: 4 }}>
                      {message.attachmentError}
                    </div>
                  )}

                  {!mine && (
                    <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                      <SmallButton onClick={() => { setReplyingTo(message); composerRef.current?.focus(); }} title="Quote this message in your reply">Reply</SmallButton>
                      <SmallButton onClick={() => copy(message)}>{copiedId === message.id ? 'Copied' : 'Copy'}</SmallButton>
                      {message.text && <SmallButton onClick={() => toAnnounce(message)}>To Announce</SmallButton>}
                      <SmallButton onClick={() => done(message)} title="Remove from the inbox">Done</SmallButton>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <form
            onSubmit={(event) => { event.preventDefault(); void send(); }}
            style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border-primary)', display: 'flex', flexDirection: 'column', gap: 6 }}
          >
            {replyingTo && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', background: 'var(--bg-secondary)', borderLeft: '2px solid var(--tally-link)', borderRadius: 4 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ ...type.caption, fontWeight: fontWeight.semibold, color: 'var(--tally-link)' }}>
                    Replying to {replyingTo.fromName}
                  </div>
                  <div style={{ ...type.caption, color: 'var(--text-dim)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {replyingTo.text || replyingTo.attachment?.name}
                  </div>
                </div>
                <SmallButton onClick={() => setReplyingTo(null)} title="Cancel reply">✕</SmallButton>
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ ...type.label, color: 'var(--text-dim)' }}>To</span>
              <select
                className="input"
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                style={{ flex: 1, height: 26, fontSize: 11, padding: '0 6px', background: 'var(--bg-secondary)', color: 'var(--text-secondary)' }}
                title="Who receives this reply"
              >
                <option value="all">Everyone connected</option>
                {devices.map((device) => (
                  <option key={device.key} value={device.key}>{device.name}</option>
                ))}
              </select>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <textarea
                ref={composerRef}
                className="input"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void send();
                  }
                }}
                placeholder={`Reply to ${targetName.toLowerCase()}…`}
                rows={2}
                maxLength={4000}
                style={{ flex: 1, minWidth: 0, fontSize: 12, resize: 'none', padding: '6px 8px' }}
              />
              <button
                type="submit"
                className="btn btn-sm"
                disabled={sending || !draft.trim()}
                title="Send this reply (Cmd/Ctrl+Enter)"
                style={{ alignSelf: 'stretch', padding: '0 12px', fontWeight: fontWeight.semibold }}
              >
                {sending ? 'Sending…' : 'Send'}
              </button>
            </div>
          </form>
          </>
        )}
      </div>
    </Block>
  );
}

/** The dock's three views, in the card's order: the code, the thread, the files. */
const DOCK_VIEWS: { id: 'qr' | 'messages' | 'media'; label: string; title: string }[] = [
  { id: 'qr', label: 'QR', title: 'The code a phone scans to reach this desk' },
  { id: 'messages', label: 'Messages', title: 'Notes from the media team, and your replies' },
  { id: 'media', label: 'Media', title: 'Everything the team attached in this chat' },
];

function SmallButton({ children, onClick, title }: { children: ReactNode; onClick: () => void; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        height: 22,
        padding: '0 7px',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        background: 'var(--bg-primary)',
        border: '1px solid var(--border-primary)',
        borderRadius: 4,
        color: 'var(--text-secondary)',
        fontSize: 10,
        fontWeight: fontWeight.semibold,
        cursor: 'pointer',
      }}
    >
      {children}
    </button>
  );
}
