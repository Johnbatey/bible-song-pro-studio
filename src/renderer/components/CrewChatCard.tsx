import { useEffect, useMemo, useRef, useState } from 'react';
import { openDock } from './dock/dockController';
import { RemoteQrCode } from './RemoteQrCode';
import { refreshMediaLibrary } from '../hooks/useMediaLibrary';
import { attachAudioOutputSink, getAudioOutputDevices, pickChatAudioDevice } from '../utils/audio-output';
import { useAppStore } from '../stores/appStore';
import type { CrewDevice, CrewMessage } from '../types';

/**
 * The crew conversation, floating over the console.
 *
 * A phone can open its message page from a button that is always there; the
 * desk had to keep a dock open to see the same thread. This is that button and
 * that card, in the same shape: the avatar and the title, the QR, Media and
 * Messages tabs, filled bubbles with the desk's own replies on the right, quotes
 * inside the bubble they answer, and the copy and edit affordances appearing on
 * the bubble the pointer is over — the way a chat assistant reveals them.
 *
 * The QR tab is the pairing code Settings shows, in the card the team already has
 * open: a phone on the same network scans it, or the operator copies the link.
 * Both are the same link, built by the main process for this launch, and the
 * https form is preferred because a phone only grants its microphone on a secure
 * page.
 *
 * Nothing here projects. A note is a note until the operator does something
 * with it; a file a phone attached is already in the Media library, and the
 * Media tab is a way to sort those files without reading the thread.
 */

const SEEN_KEY = 'bsp.crew.float.seenAt';

const CHAT_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
  </svg>
);

const ACT_ICON = {
  reply: '<polyline points="9 17 4 12 9 7"/><path d="M20 19v-3a4 4 0 0 0-4-4H4"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  clip: '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  video: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
};

function Icon({ path, size = 13 }: { path: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
      dangerouslySetInnerHTML={{ __html: path }}
    />
  );
}

function stampOf(message: CrewMessage) {
  const time = new Date(message.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return message.editedAt ? `${time} · edited` : time;
}

/** Seconds as a chat app writes them: 0:07, 1:42. */
function clockOf(seconds: number) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** The async clipboard needs a focused document, and a Copy button that does
    nothing when focus went to another window is worse than the legacy path. */
async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through to the selection path */ }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

export function CrewChatCard() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'qr' | 'media' | 'messages'>('messages');
  const [messages, setMessages] = useState<CrewMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replying, setReplying] = useState<CrewMessage | null>(null);
  const [editing, setEditing] = useState<CrewMessage | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState('');
  const [origin, setOrigin] = useState('');
  const [devices, setDevices] = useState<CrewDevice[]>([]);
  /* Empty means everyone connected. One key is that phone; several are
     exactly those phones, which is the difference between "specific" and
     "selected" and the reason the picker is a list, not a dropdown. */
  const [targets, setTargets] = useState<string[]>([]);
  const [toOpen, setToOpen] = useState(false);
  const [pendingFile, setPendingFile] = useState<{ path: string; name: string; size: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pushNotice = useAppStore((s) => s.notify);
  /* The pairing code is the one Settings hands out: the https address when the
     machine has one, because a phone only grants its microphone on a secure
     page, and the http link otherwise. */
  const outputStatus = useAppStore((s) => s.display.outputStatus);
  const setOutputStatus = useAppStore((s) => s.setOutputStatus);
  const phoneRemoteUrl = outputStatus.secureRemoteUrl || outputStatus.remoteUrl || '';
  /* The other networks this laptop is on, so a phone that cannot reach the
     address in the code is not left with a code that does nothing — the same
     fallbacks Settings lists. */
  const otherRemoteUrls = (outputStatus.remoteUrls || [])
    .filter((url) => url !== phoneRemoteUrl)
    .slice(0, 2);
  /* The Crew dock shows the same thread, and the button would land on its
     reply composer. While that dock is open, the dock is the way in. */
  const crewDockOpen = useAppStore((s) => s.openDockIds.includes('crew'));
  const [seenAt, setSeenAt] = useState(() => {
    const stored = Number(localStorage.getItem(SEEN_KEY) || 0);
    return Number.isFinite(stored) ? stored : 0;
  });
  const threadRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  /* A photo decodes after the bubble is measured, so the thread has to be
     pinned again when the picture takes its height — but only for a reader who
     was already at the bottom. */
  const atBottomRef = useRef(true);
  const pinThread = () => { if (atBottomRef.current && threadRef.current) threadRef.current.scrollTop = threadRef.current.scrollHeight; };

  /* One player for the thread: starting another note stops the first, which is
     what a chat does. */
  const voiceEl = useRef<HTMLAudioElement | null>(null);
  /* The bar as it was when the press began, held until the pointer is let
     go: a drag maps against the bar that was grabbed, not the one the row
     happens to have repainted into. */
  const scrubbingVoice = useRef<DOMRect | null>(null);
  /* Which seek is the current one: a seek asked for before the note had data
     lands when it arrives, unless a later press has taken over. */
  const seekSerial = useRef(0);
  const [voice, setVoice] = useState({ id: '', playing: false, progress: 0, elapsed: 0, total: 0 });
  useEffect(() => () => { voiceEl.current?.pause(); }, []);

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
    /* Media items carry a server-relative url; only this process knows the
       origin the server bound to, and it changes on every launch. */
    window.BSP?.media?.baseUrl?.().then((url) => { if (alive) setOrigin(url || ''); }).catch(() => {});
    return () => { alive = false; off?.(); };
  }, []);

  useEffect(() => {
    if (!open) return;
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, open, tab]);

  /* The link carries this session's key and the port the server bound to, so it
     is read when the code is shown rather than trusted from launch — the same
     refresh Settings does when it opens. */
  useEffect(() => {
    if (!open || tab !== 'qr') return;
    let alive = true;
    window.BSP?.display?.getStatus?.()
      .then((status) => { if (alive && status) setOutputStatus(status); })
      .catch(() => {});
    return () => { alive = false; };
  }, [open, tab, setOutputStatus]);

  /** Plays (or pauses) one note, on the operator's output rather than the hall. */
  const toggleVoice = async (message: CrewMessage) => {
    const attachment = message.attachment;
    if (!attachment?.url || !origin) return;
    const el = voiceEl.current || new Audio();
    el.preload = 'metadata';
    voiceEl.current = el;

    if (voice.id === message.id && !el.paused) {
      el.pause();
      setVoice((prev) => ({ ...prev, playing: false }));
      return;
    }

    const source = origin + attachment.url;

    /* The hall hears what the desk sends to program, not what the desk is
       listening to. A voice note goes to the cue pair when that is different
       hardware, otherwise to any other output — and where there is nowhere
       else to put it, it is not played at all. Nothing here may fall back to
       the program device, because on most desks that is the room.

       Read at play time, not at mount: this card lives for the whole session,
       so a monitor output chosen in Settings after launch would otherwise
       never be seen. */
    const settings = (await window.BSP?.settings?.get?.().catch(() => null))?.settings;
    const sink = pickChatAudioDevice({
      programId: settings?.audioOutputDeviceId,
      cueId: settings?.audioCueDeviceId,
      devices: await getAudioOutputDevices(),
    });
    if (!sink) {
      pushNotice({
        id: `crew-voice-sink-${Date.now()}`,
        text: 'Voice notes stay off the program output. Choose a cue or headphone output in Settings → Audio to listen to them here.',
        type: 'warning',
        duration: 6,
        animation: 'slideDown',
      });
      return;
    }

    if (el.getAttribute('src') !== source) el.src = source;
    const routed = await attachAudioOutputSink(el, sink.deviceId, { fallbackToDefault: false });
    if (!routed) {
      pushNotice({
        id: `crew-voice-route-${Date.now()}`,
        text: `Could not route that voice note to ${sink.label}, so it was not played — it would have gone out on the program output.`,
        type: 'warning',
        duration: 6,
        animation: 'slideDown',
      });
      return;
    }
    el.onended = () => setVoice((prev) => ({ ...prev, playing: false, progress: 0, elapsed: 0 }));
    el.ontimeupdate = () => {
      const total = Number.isFinite(el.duration) ? el.duration : 0;
      setVoice({
        id: message.id,
        playing: !el.paused,
        progress: total ? (el.currentTime / total) * 100 : 0,
        elapsed: el.currentTime,
        total,
      });
    };

    try {
      await el.play();
      setVoice({
        id: message.id,
        playing: true,
        progress: 0,
        elapsed: el.currentTime,
        total: Number.isFinite(el.duration) ? el.duration : 0,
      });
    } catch {
      pushNotice({ id: `crew-voice-${Date.now()}`, text: 'Could not play that voice note', type: 'warning', duration: 4, animation: 'slideDown' });
    }
  };

  /** A press or a drag on the bar: the note is loaded but not started, so a
      bar that has never played seeks where it was pressed instead of starting
      from the top. The bar follows the pointer at once; the media follows as
      soon as it has data to seek in. */
  const scrubVoice = (message: CrewMessage, clientX: number, bar: DOMRect) => {
    const attachment = message.attachment;
    if (!attachment?.url || !origin || !bar.width) return;
    const ratio = (clientX - bar.left) / bar.width;
    const el = voiceEl.current || new Audio();
    el.preload = 'metadata';
    voiceEl.current = el;
    const source = origin + attachment.url;
    const loaded = el.getAttribute('src') === source;
    if (!loaded) el.src = source;
    const at = Math.min(1, Math.max(0, ratio));
    const known = Number(attachment.duration) || 0;
    /* Read the length where it is used: a bar pressed on a note that has never
       played has none yet, and a target worked out now would be a target of
       zero for good, however long the note turned out to be. */
    const length = () => (Number.isFinite(el.duration) && el.duration > 0 ? el.duration : known);
    const paint = () => setVoice({ id: message.id, playing: !el.paused, progress: at * 100, elapsed: at * length(), total: length() });
    const serial = (seekSerial.current += 1);
    const land = () => {
      if (serial !== seekSerial.current) return;
      try { el.currentTime = at * length(); } catch { /* not seekable yet */ }
      paint();
    };
    /* The bar answers the press at once, and the clock again when the length
       it is counting along arrives. The seek waits for data, not for the
       length: a note with a length and no data yet swallows the seek. */
    if (el.readyState >= 2) land();
    else { paint(); el.addEventListener('loadeddata', land, { once: true }); }
  };

  /** The operator keeping a clip: the file is theirs, wherever they put it. */
  const saveVoice = async (message: CrewMessage) => {
    const res = await window.BSP?.crew?.saveAttachment?.(message.id, message.attachment?.name);
    if (!res?.ok) {
      if (res?.canceled) return;
      pushNotice({ id: `crew-save-${Date.now()}`, text: res?.error || 'Could not save that voice note', type: 'warning', duration: 5, animation: 'slideDown' });
      return;
    }
    pushNotice({ id: `crew-save-${Date.now()}`, text: `Saved to ${res.path}`, type: 'info', duration: 5, animation: 'slideDown' });
  };

  const unread = useMemo(
    () => messages.filter((message) => message.direction === 'in' && message.at > seenAt).length,
    [messages, seenAt],
  );
  const media = useMemo(() => messages.filter((message) => message.attachment?.url), [messages]);

  const show = () => {
    const now = Date.now();
    setSeenAt(now);
    try { localStorage.setItem(SEEN_KEY, String(now)); } catch { /* storage off */ }
    setOpen(true);
    setTab('messages');
  };

  const copy = async (message: CrewMessage) => {
    const text = (message.text || message.attachment?.name || '').trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(message.id);
      window.setTimeout(() => setCopiedId(null), 1400);
    } catch { /* clipboard refused; nothing else to try here */ }
  };

  const copyUrl = async (url: string) => {
    if (!url) return;
    if (!(await copyToClipboard(url))) return;
    setCopiedUrl(url);
    /* Cleared only if nothing newer was copied in the meantime, so a second
       press on another row keeps its own confirmation. */
    window.setTimeout(() => setCopiedUrl((current) => (current === url ? '' : current)), 1600);
  };

  const beginEdit = (message: CrewMessage) => {
    setEditing(message);
    setReplying(null);
    setDraft(message.text);
    composerRef.current?.focus();
  };

  const cancelComposerMode = () => {
    setEditing(null);
    setReplying(null);
    setDraft('');
  };

  /* A phone that dropped is not a recipient any more. */
  useEffect(() => {
    setTargets((current) => current.filter((key) => devices.some((device) => device.key === key)));
  }, [devices]);

  const recipientLabel = useMemo(() => {
    if (targets.length === 0) return 'Everyone';
    if (targets.length === 1) {
      const device = devices.find((entry) => entry.key === targets[0]);
      return device ? device.name : '1 phone';
    }
    return `${targets.length} phones`;
  }, [targets, devices]);

  const toggleTarget = (key: string) => {
    setTargets((current) => (current.includes(key) ? current.filter((entry) => entry !== key) : current.concat(key)));
  };

  /* Only the path crosses IPC: the main process imports the file into the
     media library itself, so the renderer never base64s a 20 MB clip. */
  const pickFile = () => {
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    const path = window.BSP?.media?.pathForFile?.(file) || '';
    if (!path) {
      pushNotice({ id: `crew-file-${Date.now()}`, text: 'Could not read that file’s location', type: 'warning', duration: 4, animation: 'slideDown' });
      return;
    }
    setPendingFile({ path, name: file.name || 'file', size: file.size });
    if (fileRef.current) fileRef.current.value = '';
  };

  const submit = async () => {
    const text = draft.trim();
    if ((!text && !pendingFile) || sending) return;
    setSending(true);
    if (editing) {
      const res = await window.BSP?.crew?.edit?.(editing.id, text);
      setSending(false);
      if (!res?.ok) return;
      setEditing(null);
      setDraft('');
      if (res.messages) setMessages(res.messages);
      return;
    }
    const quoted = replying
      ? {
        id: replying.id,
        fromName: replying.fromName,
        text: replying.text,
        attachmentName: replying.attachment?.name || '',
      }
      : null;
    const res = await window.BSP?.crew?.send?.({
      toKeys: targets,
      text,
      replyTo: quoted,
      attachmentPath: pendingFile?.path,
    });
    setSending(false);
    if (!res?.ok) {
      pushNotice({ id: `crew-send-${Date.now()}`, text: res?.error || 'Could not send that', type: 'warning', duration: 5, animation: 'slideDown' });
      return;
    }
    setReplying(null);
    setDraft('');
    setPendingFile(null);
    setToOpen(false);
    if (res.messages) setMessages(res.messages);
    /* The file just became a library entry; the Media dock should show it
       without waiting for a remount. */
    if (pendingFile) void refreshMediaLibrary();
  };

  return (
    <>
      <style>{CHAT_CSS}</style>

      {!open && !crewDockOpen && (
        <button
          type="button"
          className="crewcard-fab"
          onClick={show}
          title="Messages and media from the crew"
          aria-label="Open crew messages"
        >
          {CHAT_ICON}
          {unread > 0 && <span className="crewcard-badge">{unread > 9 ? '9+' : unread}</span>}
        </button>
      )}

      {open && (
        <div className="crewcard" role="dialog" aria-label="Crew messages">
          <header className="crewcard-head">
            <span className="crewcard-avatar" aria-hidden="true">{CHAT_ICON}</span>
            <div className="crewcard-title">
              <b>Messages</b>
              <span>Only the control desk sees these</span>
            </div>
            <button type="button" className="crewcard-x" onClick={() => setOpen(false)} aria-label="Close messages">✕</button>
          </header>

          <div className="crewcard-body">
            {tab === 'messages' ? (
              <>
                <div
                  className="crewcard-thread"
                  ref={threadRef}
                  onScroll={(event) => {
                    const el = event.currentTarget;
                    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
                  }}
                >
                  {messages.length === 0 && (
                    <p className="crewcard-empty">
                      Nothing yet. The media team can send a note or a file from the chat button on the remote page.
                    </p>
                  )}

                  {messages.map((message) => {
                    const mine = message.direction === 'out';
                    return (
                      <div key={message.id} className={`crewcard-line${mine ? ' mine' : ''}`}>
                        <div className={`crewcard-bubble${mine ? ' mine' : ''}`} data-id={message.id}>
                          {mine && message.to !== 'all' && message.to !== 'desk' && (
                            <div className="crewcard-target">To {message.toName || (message.to === 'selected' ? 'several phones' : 'one phone')}</div>
                          )}

                          {message.replyTo && (
                            <div className="crewcard-quote">
                              <b>{message.replyTo.fromName}</b>
                              <span>{message.replyTo.text || message.replyTo.attachmentName}</span>
                            </div>
                          )}

                          {/* A voice note is played where it sits, at the
                              console's own output — never the program feed. */}
                          {message.attachment?.type === 'audio' && message.attachment.url && origin && (
                            <div className="crewcard-voice">
                              <button
                                type="button"
                                className="crewcard-voice-btn"
                                onClick={() => void toggleVoice(message)}
                                aria-label={voice.id === message.id && voice.playing ? 'Pause voice note' : 'Play voice note'}
                                title={voice.id === message.id && voice.playing ? 'Pause' : 'Play'}
                              >
                                {voice.id === message.id && voice.playing ? (
                                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
                                ) : (
                                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                                )}
                              </button>
                              <span
                                className="crewcard-voice-track"
                                title="Drag to scrub"
                                onPointerDown={(event) => {
                                  scrubbingVoice.current = event.currentTarget.getBoundingClientRect();
                                  scrubVoice(message, event.clientX, scrubbingVoice.current);
                                  /* Keeps the moves arriving when the pointer
                                     slides off the bar mid-drag. */
                                  try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* older engines */ }
                                }}
                                onPointerMove={(event) => {
                                  if (scrubbingVoice.current) scrubVoice(message, event.clientX, scrubbingVoice.current);
                                }}
                                onPointerUp={() => { scrubbingVoice.current = null; }}
                                onPointerCancel={() => { scrubbingVoice.current = null; }}
                              >
                                <span
                                  className="crewcard-voice-fill"
                                  style={{ width: `${voice.id === message.id ? voice.progress : 0}%` }}
                                />
                              </span>
                              <span className="crewcard-voice-time">
                                {voice.id === message.id && (voice.playing || voice.elapsed > 0)
                                  ? `${clockOf(voice.elapsed)} / ${clockOf(voice.total)}`
                                  : clockOf(message.attachment.duration || 0)}
                              </span>
                              <button
                                type="button"
                                className="crewcard-voice-save"
                                onClick={() => void saveVoice(message)}
                                title={`Save ${message.attachment.name || 'this voice note'}`}
                                aria-label="Save this voice note"
                              >
                                <Icon path={ACT_ICON.download} size={12} />
                              </button>
                            </div>
                          )}

                          {message.attachment && message.attachment.type !== 'audio' && (
                            <div className="crewcard-media-inline">
                              {/* The file shows itself: a photo is a picture, a
                                  clip is its first frame under a play mark. */}
                              {origin && message.attachment.type === 'image' && (
                                <img
                                  className="crewcard-att-thumb"
                                  src={origin + message.attachment.url}
                                  alt={message.attachment.name}
                                  loading="lazy"
                                  onLoad={pinThread}
                                />
                              )}
                              {origin && message.attachment.type === 'video' && (
                                <span className="crewcard-att-wrap">
                                  <video
                                    className="crewcard-att-thumb"
                                    src={origin + message.attachment.url}
                                    preload="metadata"
                                    muted
                                    playsInline
                                    onLoadedData={(event) => {
                                      /* Without a nudge Chromium leaves the element
                                         black until something asks it to decode. */
                                      try { event.currentTarget.currentTime = 0.1; } catch { /* not seekable yet */ }
                                      pinThread();
                                    }}
                                  />
                                  <span className="crewcard-att-play">
                                    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                                  </span>
                                </span>
                              )}
                            </div>
                          )}

                          {message.text && <div className="crewcard-text">{message.text}</div>}

                          {message.attachmentError && <div className="crewcard-err">{message.attachmentError}</div>}

                          <div className="crewcard-stamp">{stampOf(message)}</div>

                          {/* Revealed on the bubble the pointer is over, exactly as
                              a chat assistant offers copy and edit. */}
                          <div className="crewcard-acts">
                            <button type="button" title="Reply" aria-label="Reply" onClick={() => { setEditing(null); setReplying(message); composerRef.current?.focus(); }}>
                              <Icon path={ACT_ICON.reply} />
                            </button>
                            <button type="button" title={copiedId === message.id ? 'Copied' : 'Copy'} aria-label="Copy message" onClick={() => void copy(message)}>
                              <Icon path={copiedId === message.id ? ACT_ICON.check : ACT_ICON.copy} />
                            </button>
                            {mine && (
                              <button type="button" title="Edit" aria-label="Edit message" onClick={() => beginEdit(message)}>
                                <Icon path={ACT_ICON.edit} />
                              </button>
                            )}
                          </div>
                        </div>

                        {/* The paperclip is not part of the message: it sits
                            beside the bubble and opens the file itself. */}
                        {message.attachment && (
                          <button
                            type="button"
                            className="crewcard-filemark"
                            onClick={() => openDock('media')}
                            title={`${message.attachment.name} — open the Media dock`}
                            aria-label={`Open ${message.attachment.name} in the Media dock`}
                          >
                            <Icon path={ACT_ICON.clip} size={13} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                <form
                  className="crewcard-form"
                  onSubmit={(event) => { event.preventDefault(); void submit(); }}
                >
                  {(replying || editing) && (
                    <div className="crewcard-chip">
                      <div>
                        <b>{editing ? 'Editing your message' : `Replying to ${replying?.fromName || 'the crew'}`}</b>
                        <span>{editing ? 'Change the words and save' : (replying?.text || replying?.attachment?.name || '')}</span>
                      </div>
                      <button type="button" onClick={cancelComposerMode} aria-label="Cancel">✕</button>
                    </div>
                  )}
                  <div className="crewcard-to">
                    <button type="button" className="crewcard-to-btn" onClick={() => setToOpen((value) => !value)}>
                      <span>To</span>
                      {recipientLabel}
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </button>
                    {toOpen && (
                      <div className="crewcard-to-menu">
                        <button
                          type="button"
                          className={targets.length === 0 ? 'on' : ''}
                          onClick={() => { setTargets([]); setToOpen(false); }}
                        >
                          Everyone connected
                          <em>{devices.length}</em>
                        </button>
                        {devices.map((device) => (
                          <button
                            key={device.key}
                            type="button"
                            className={targets.includes(device.key) ? 'on' : ''}
                            onClick={() => toggleTarget(device.key)}
                          >
                            {device.name}
                            {targets.includes(device.key) && <em>✓</em>}
                          </button>
                        ))}
                        {devices.length === 0 && <p>No phones on the remote page</p>}
                      </div>
                    )}
                  </div>

                  {pendingFile && (
                    <div className="crewcard-file">
                      <Icon path={ACT_ICON.clip} size={12} />
                      <span>{pendingFile.name}</span>
                      <button type="button" onClick={() => setPendingFile(null)} aria-label="Remove file">✕</button>
                    </div>
                  )}

                  <div className="crewcard-row">
                    <input ref={fileRef} type="file" accept="image/*,video/*" hidden onChange={pickFile} />
                    <button
                      type="button"
                      className={`crewcard-clip${pendingFile ? ' on' : ''}`}
                      onClick={() => fileRef.current?.click()}
                      title="Send a photo or a clip"
                      aria-label="Attach a photo or video"
                    >
                      <Icon path={ACT_ICON.clip} size={15} />
                    </button>
                    <textarea
                      ref={composerRef}
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                          event.preventDefault();
                          void submit();
                        }
                        if (event.key === 'Escape') cancelComposerMode();
                      }}
                      placeholder="Message the team…"
                      rows={1}
                      maxLength={4000}
                    />
                    <button type="submit" className="crewcard-send" disabled={sending || (!draft.trim() && !pendingFile)}>
                      {editing ? 'Save' : sending ? 'Sending…' : 'Send'}
                    </button>
                  </div>
                </form>
              </>
            ) : tab === 'media' ? (
              <div className="crewcard-media">
                {media.length === 0 && <p className="crewcard-empty">Photos and videos sent in this chat appear here.</p>}
                {media.slice().reverse().map((message) => (
                  <button
                    key={message.id}
                    type="button"
                    className="crewcard-tile"
                    onClick={() => openDock('media')}
                    title={`${message.attachment?.name || 'File'} — open the Media dock`}
                  >
                    {message.attachment?.type === 'image' && origin ? (
                      <img src={origin + message.attachment.url} alt="" loading="lazy" />
                    ) : (
                      <Icon path={ACT_ICON.video} size={20} />
                    )}
                    <span className="crewcard-tile-kind">{message.attachment?.type === 'video' ? 'Video' : 'Image'}</span>
                    <span className="crewcard-tile-name">{message.attachment?.name}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="crewcard-qr">
                {phoneRemoteUrl ? (
                  <>
                    <RemoteQrCode url={phoneRemoteUrl} size={188} />
                    <p className="crewcard-qr-hint">
                      Scan this with a phone on the same network, or copy the link and send it to the team.
                    </p>
                    <div className="crewcard-qr-link">
                      <input
                        type="text"
                        readOnly
                        value={phoneRemoteUrl}
                        aria-label="Phone remote link"
                        onFocus={(event) => event.currentTarget.select()}
                      />
                      <button
                        type="button"
                        className={copiedUrl === phoneRemoteUrl ? 'on' : ''}
                        onClick={() => void copyUrl(phoneRemoteUrl)}
                        aria-label={copiedUrl === phoneRemoteUrl ? 'Link copied' : 'Copy the phone remote link'}
                      >
                        {copiedUrl === phoneRemoteUrl ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    {!outputStatus.secureRemoteUrl && (
                      <p className="crewcard-qr-warn">
                        The secure link a phone needs for voice notes could not be made on this machine
                        {outputStatus.secureError ? `: ${outputStatus.secureError}` : ''}. Everything else works over this one.
                      </p>
                    )}
                    {otherRemoteUrls.length > 0 && (
                      <div className="crewcard-qr-alt">
                        <p className="crewcard-qr-hint">
                          This laptop is on more than one network. If the phone cannot open the code,
                          use the address for the network it is on:
                        </p>
                        {otherRemoteUrls.map((url) => (
                          <div key={url} className="crewcard-qr-altrow">
                            <span title={url}>{url}</span>
                            <button
                              type="button"
                              className={copiedUrl === url ? 'on' : ''}
                              onClick={() => void copyUrl(url)}
                              aria-label={copiedUrl === url ? 'Link copied' : `Copy ${url}`}
                            >
                              {copiedUrl === url ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="crewcard-empty">
                    The output server is not running, so there is no code to show. Check the port in Settings, then reopen this tab.
                  </p>
                )}
              </div>
            )}
          </div>

          <nav className="crewcard-tabs">
            <button type="button" className={tab === 'qr' ? 'on' : ''} onClick={() => setTab('qr')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <path d="M14 14h3v3h-3z" />
                <path d="M21 14v.01M14 21h.01M21 21v.01" />
              </svg>
              <span>QR</span>
            </button>
            <button type="button" className={tab === 'media' ? 'on' : ''} onClick={() => setTab('media')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
              <span>Media {media.length > 0 && <b>{media.length}</b>}</span>
            </button>
            <button type="button" className={tab === 'messages' ? 'on' : ''} onClick={() => setTab('messages')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
              </svg>
              <span>Messages</span>
            </button>
          </nav>
        </div>
      )}
    </>
  );
}

/* The card's own stylesheet: a floating panel with the same geometry as the
   phone's, in the console's palette. Kept here rather than in global.css
   because nothing else on the desk uses these class names. */
const CHAT_CSS = `
.crewcard-fab{
  position:fixed;right:20px;bottom:46px;z-index:900;
  width:54px;height:54px;border-radius:50%;border:none;cursor:pointer;
  display:flex;align-items:center;justify-content:center;
  background:radial-gradient(circle at 32% 26%, #FFC38F 0%, var(--accent,#FF5500) 52%, #A5340F 100%);
  color:#2A1207;
  box-shadow:0 14px 34px rgba(0,0,0,.5);
  transition:transform .12s ease, box-shadow .12s ease;
}
.crewcard-fab:hover{transform:translateY(-1px);box-shadow:0 18px 40px rgba(0,0,0,.6)}
.crewcard-fab:active{transform:translateY(0)}
.crewcard-fab svg{width:25px;height:25px}
.crewcard-badge{
  position:absolute;top:-1px;right:-1px;min-width:20px;height:20px;padding:0 4px;
  border-radius:10px;background:#fff;color:#171313;
  font-size:10px;font-weight:700;line-height:20px;text-align:center;
  border:2px solid var(--bg-primary,#141212);
}
/* The thread is a lit panel floating over the console, not another slab of it:
   one step above the app frame in dark, plain white paper in light. Bubbles and
   every control inside it are one step above the panel again, so a conversation
   reads as stacked paper instead of a hole in the window. The tints are kept as
   tokens here because the light values are inverses, not the same overlay — a
   white wash that reads on #0C0B0B vanishes on #FFFFFF. */
.crewcard{
  --chat-panel:#232020;
  --chat-bubble:#302C2B;
  --chat-hover:rgba(255,255,255,.10);
  --chat-quote:rgba(0,0,0,.24);
  --chat-control:rgba(255,255,255,.10);
  --chat-track:rgba(255,255,255,.18);
  --chat-hair:rgba(255,255,255,.10);
  --chat-err:#FFB4B4;
  position:fixed;right:18px;bottom:46px;z-index:901;
  width:min(392px, calc(100vw - 36px));height:min(68vh, 520px);
  display:flex;flex-direction:column;overflow:hidden;
  background:var(--chat-panel,#161414);
  border:1px solid var(--border-primary,#2a2626);border-radius:22px;
  box-shadow:0 30px 80px rgba(0,0,0,.72);
  color:var(--text-primary,#eee);
}
.crewcard-head{display:flex;align-items:center;gap:11px;padding:12px 12px 11px 14px;border-bottom:1px solid var(--chat-hair)}
.crewcard-avatar{
  width:40px;height:40px;flex:0 0 auto;border-radius:50%;
  display:flex;align-items:center;justify-content:center;
  background:radial-gradient(circle at 32% 26%, #FFC38F 0%, var(--accent,#FF5500) 52%, #A5340F 100%);
  color:#2A1207;
}
.crewcard-avatar svg{width:20px;height:20px}
.crewcard-title{flex:1;min-width:0}
.crewcard-title b{display:block;font-size:15px;font-weight:600;line-height:1.25;letter-spacing:-.01em}
.crewcard-title span{display:block;margin-top:1px;font-size:11.5px;color:var(--text-dim,#8e8686);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.crewcard-x{
  width:30px;height:30px;flex:0 0 auto;border:none;border-radius:50%;
  background:transparent;color:var(--text-dim,#8e8686);font-size:14px;cursor:pointer;
}
.crewcard-x:hover{background:var(--chat-hover);color:var(--text-primary,#eee)}
.crewcard-body{flex:1;min-height:0;display:flex;flex-direction:column}
.crewcard-thread{
  flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:8px;
  padding:10px 12px 12px;
}
.crewcard-thread::-webkit-scrollbar{width:8px}
.crewcard-thread::-webkit-scrollbar-thumb{background:var(--border-primary,#2a2626);border-radius:4px}
.crewcard-empty{margin:auto;padding:18px 16px;text-align:center;font-size:11.5px;line-height:1.6;color:var(--text-dim,#8e8686)}

/* Bubbles: filled, rounded, no border, no name row — side and colour say who
   is talking, exactly as on the phone. */
/* A row per message: the bubble, and the file's mark beside it. */
.crewcard-line{display:flex;align-items:flex-end;gap:8px;width:100%}
.crewcard-line.mine{flex-direction:row-reverse}
.crewcard-bubble{
  position:relative;max-width:calc(100% - 36px);
  padding:9px 12px 20px;border-radius:18px;
  background:var(--chat-bubble,#211e1e);color:var(--text-secondary,#cfc8c8);
  font-size:13px;line-height:1.45;
}
.crewcard-bubble.mine{background:var(--accent,#FF5500);color:#1a0f0a}
.crewcard-text{white-space:pre-wrap;word-break:break-word}
.crewcard-quote{
  margin:0 0 6px;padding:5px 8px;border-radius:8px;overflow:hidden;
  background:var(--chat-quote);border-left:3px solid var(--accent,#FF5500);
}
.crewcard-bubble.mine .crewcard-quote{background:rgba(0,0,0,.17);border-left-color:rgba(30,14,6,.5)}
.crewcard-quote b{display:block;font-size:10px;font-weight:600;margin-bottom:1px;color:inherit}
.crewcard-quote span{display:block;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.78}
/* Wide enough for the reserved clock column and a bar the pointer can actually
   scrub: the row grows, so the bar keeps the width it had before the clock
   stopped changing size. */
.crewcard-voice{display:flex;align-items:center;gap:8px;margin:1px 0 6px;min-width:246px}
.crewcard-voice-btn{width:30px;height:30px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;padding:0;border:none;border-radius:50%;background:var(--chat-control);color:inherit;cursor:pointer}
.crewcard-bubble.mine .crewcard-voice-btn{background:rgba(0,0,0,.16)}
.crewcard-voice-track{position:relative;flex:1;height:4px;border-radius:2px;background:var(--chat-track);cursor:pointer;touch-action:none}
/* Four pixels of colour is a bar to read; the thumb that scrubs it needs a
   taller target than that. */
.crewcard-voice-track::before{content:'';position:absolute;left:0;right:0;top:-7px;bottom:-7px}
.crewcard-bubble.mine .crewcard-voice-track{background:rgba(0,0,0,.18)}
.crewcard-voice-fill{position:absolute;left:0;top:0;bottom:0;border-radius:2px;background:currentColor;opacity:.8}
/* Wide enough for "0:00 / 0:00" from the start: a clock that grows when the
   bar is first touched would shrink the bar out from under the pointer. */
.crewcard-voice-time{flex:0 0 auto;min-width:11ch;text-align:right;font-size:10px;opacity:.8;font-variant-numeric:tabular-nums}
.crewcard-voice-save{width:20px;height:20px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;padding:0;border:none;border-radius:4px;background:transparent;color:inherit;opacity:.6;cursor:pointer}
.crewcard-voice-save:hover{opacity:1}
.crewcard-media-inline{display:block;margin-bottom:7px}
.crewcard-att-thumb{display:block;width:100%;max-width:244px;max-height:152px;object-fit:cover;border-radius:10px;background:#0e0d0d}
.crewcard-att-wrap{position:relative;display:block;max-width:244px}
.crewcard-att-play{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#fff;filter:drop-shadow(0 2px 8px rgba(0,0,0,.8))}
.crewcard-filemark{
  width:28px;height:28px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;
  border:none;border-radius:50%;background:var(--chat-bubble,#211e1e);
  color:var(--text-dim,#8e8686);cursor:pointer;
}
.crewcard-filemark:hover{color:var(--accent,#FF5500)}
.crewcard-err{margin-top:5px;font-size:11px;color:var(--chat-err,#FFB4B4)}
.crewcard-stamp{
  position:absolute;right:11px;bottom:4px;
  font-size:9.5px;color:var(--text-dim,#8e8686);
}
.crewcard-bubble.mine .crewcard-stamp{color:rgba(28,14,6,.66)}

/* Copy, edit and reply, on the bubble under the pointer. Always in the DOM so
   they can be reached by keyboard as well. */
.crewcard-acts{
  position:absolute;top:-11px;right:8px;display:flex;gap:2px;
  padding:2px;border-radius:8px;
  background:var(--chat-panel,#161414);border:1px solid var(--border-primary,#2a2626);
  opacity:0;pointer-events:none;transition:opacity .1s ease;
}
.crewcard-bubble:hover .crewcard-acts,
.crewcard-bubble:focus-within .crewcard-acts{opacity:1;pointer-events:auto}
.crewcard-acts button{
  width:22px;height:22px;display:flex;align-items:center;justify-content:center;
  border:none;border-radius:6px;background:transparent;color:var(--text-secondary,#cfc8c8);cursor:pointer;
}
.crewcard-acts button:hover{background:var(--chat-hover);color:var(--text-primary,#fff)}

/* Who this reply is for: everyone, one phone, or the phones ticked in the
   list. A single bubble on the desk, delivered only to the ones named. */
.crewcard-to{position:relative;display:flex;margin-bottom:8px}
.crewcard-to-btn{
  display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;
  background:var(--chat-bubble,#211e1e);border:1px solid var(--border-primary,#2a2626);
  border-radius:12px;color:var(--text-secondary,#cfc8c8);font-family:inherit;font-size:11px;cursor:pointer;
}
.crewcard-to-btn span{color:var(--text-dim,#8e8686)}
.crewcard-to-btn:hover{border-color:var(--accent,#FF5500);color:var(--text-primary,#fff)}
.crewcard-to-menu{
  position:absolute;left:0;bottom:30px;z-index:5;min-width:210px;max-height:196px;overflow-y:auto;
  padding:4px;background:var(--chat-panel,#161414);border:1px solid var(--border-primary,#2a2626);
  border-radius:10px;box-shadow:0 16px 40px rgba(0,0,0,.6);
}
.crewcard-to-menu button{
  width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:6px 8px;border:none;border-radius:7px;background:transparent;cursor:pointer;
  color:var(--text-secondary,#cfc8c8);font-family:inherit;font-size:11.5px;text-align:left;
}
.crewcard-to-menu button:hover{background:var(--chat-hover)}
.crewcard-to-menu button.on{color:var(--accent,#FF5500)}
.crewcard-to-menu button em{font-style:normal;font-size:10px;color:var(--text-dim,#8e8686)}
.crewcard-to-menu p{margin:6px 8px;font-size:11px;color:var(--text-dim,#8e8686)}
.crewcard-file{
  display:flex;align-items:center;gap:7px;margin-bottom:7px;padding:5px 8px;
  background:var(--chat-bubble,#211e1e);border-left:3px solid var(--accent,#FF5500);border-radius:8px;
  color:var(--text-secondary,#cfc8c8);font-size:11px;
}
.crewcard-file span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crewcard-file button{border:none;background:transparent;color:var(--text-dim,#8e8686);font-size:11px;cursor:pointer}
.crewcard-clip{
  width:34px;height:34px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;
  background:var(--chat-bubble,#211e1e);border:none;border-radius:50%;color:var(--text-dim,#8e8686);cursor:pointer;
}
.crewcard-clip:hover,.crewcard-clip.on{color:var(--accent,#FF5500)}
.crewcard-target{font-size:9.5px;text-transform:uppercase;letter-spacing:.08em;opacity:.75;margin-bottom:3px}

.crewcard-form{padding:9px 12px 11px;border-top:1px solid var(--chat-hair)}
.crewcard-chip{
  display:flex;align-items:center;gap:8px;margin-bottom:8px;padding:6px 9px;
  background:var(--chat-bubble,#211e1e);border-left:3px solid var(--accent,#FF5500);border-radius:9px;
}
.crewcard-chip div{flex:1;min-width:0}
.crewcard-chip b{display:block;font-size:10.5px;font-weight:600;color:var(--text-primary,#eee)}
.crewcard-chip span{display:block;font-size:11px;color:var(--text-dim,#8e8686);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.crewcard-chip button{border:none;background:transparent;color:var(--text-dim,#8e8686);font-size:12px;cursor:pointer}
.crewcard-row{display:flex;align-items:flex-end;gap:8px}
.crewcard-row textarea{
  flex:1;min-width:0;max-height:96px;padding:9px 13px;
  background:var(--chat-bubble,#211e1e);border:1px solid transparent;border-radius:19px;
  color:var(--text-primary,#eee);font-family:inherit;font-size:12.5px;line-height:1.4;
  resize:none;outline:none;
}
.crewcard-row textarea:focus{border-color:var(--border-primary,#3a3434)}
.crewcard-send{
  height:38px;padding:0 16px;flex:0 0 auto;border:none;border-radius:19px;
  background:var(--accent,#FF5500);color:#1a0f0a;font-size:12px;font-weight:600;
  font-family:inherit;cursor:pointer;
}
.crewcard-send:disabled{opacity:.45;cursor:default}

.crewcard-tabs{display:flex;border-top:1px solid var(--chat-hair)}
.crewcard-tabs button{
  flex:1;padding:8px 4px 9px;display:flex;flex-direction:column;align-items:center;gap:4px;
  background:transparent;border:none;cursor:pointer;
  color:var(--text-dim,#8e8686);font-family:inherit;font-size:11.5px;font-weight:500;
}
.crewcard-tabs button svg{width:18px;height:18px}
.crewcard-tabs button.on{color:var(--accent,#FF5500)}
.crewcard-tabs button span{display:inline-flex;align-items:center;gap:5px}
.crewcard-tabs button b{
  min-width:15px;padding:0 4px;border-radius:8px;background:var(--chat-bubble,#211e1e);
  color:var(--text-secondary,#cfc8c8);font-size:9.5px;font-weight:700;line-height:15px;
}
.crewcard-tabs button.on b{background:var(--accent,#FF5500);color:#1a0f0a}

/* The pairing code, in a card narrow enough that the matrix has to stay at a
   size a phone camera can still read: one column, code first, then the link. */
.crewcard-qr{
  flex:1;min-height:0;overflow-y:auto;padding:16px 14px 14px;
  display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;
}
.crewcard-qr-hint{margin:0;max-width:280px;font-size:11.5px;line-height:1.55;color:var(--text-dim,#8e8686)}
.crewcard-qr-link{display:flex;align-items:center;gap:6px;width:100%}
.crewcard-qr-link input{
  flex:1;min-width:0;padding:7px 9px;
  background:var(--chat-bubble,#211e1e);border:1px solid var(--border-primary,#2a2626);border-radius:8px;
  color:var(--text-secondary,#cfc8c8);font-family:var(--mono,ui-monospace,monospace);font-size:10.5px;
  outline:none;
}
.crewcard-qr-link input:focus{border-color:var(--accent,#FF5500)}
.crewcard-qr-link button{
  height:30px;padding:0 13px;flex:0 0 auto;border:none;border-radius:8px;
  background:var(--chat-control);color:var(--text-primary,#eee);
  font-family:inherit;font-size:11px;font-weight:600;cursor:pointer;
}
.crewcard-qr-link button.on{background:var(--accent,#FF5500);color:#1a0f0a}
.crewcard-qr-warn{margin:0;max-width:290px;font-size:10.5px;line-height:1.5;color:var(--chat-err,#FFB4B4)}
.crewcard-qr-alt{display:flex;flex-direction:column;gap:5px;width:100%;padding-top:2px}
.crewcard-qr-altrow{display:flex;align-items:center;gap:6px}
.crewcard-qr-altrow span{
  flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  color:var(--text-secondary,#cfc8c8);font-family:var(--mono,ui-monospace,monospace);
  font-size:10.5px;text-align:left;
}
.crewcard-qr-altrow button{
  height:24px;padding:0 9px;flex:0 0 auto;border:none;border-radius:7px;
  background:var(--chat-control);color:var(--text-dim,#8e8686);
  font-family:inherit;font-size:10.5px;font-weight:600;cursor:pointer;
}
.crewcard-qr-altrow button:hover{color:var(--text-primary,#eee)}
.crewcard-qr-altrow button.on{background:var(--accent,#FF5500);color:#1a0f0a}

.crewcard-media{
  flex:1;min-height:0;overflow-y:auto;padding:12px;
  display:grid;grid-template-columns:repeat(3,1fr);gap:7px;align-content:start;
}
.crewcard-tile{
  position:relative;aspect-ratio:1/1;overflow:hidden;border:none;border-radius:12px;
  background:var(--chat-bubble,#211e1e);cursor:pointer;color:var(--text-dim,#8e8686);
  display:flex;align-items:center;justify-content:center;
}
.crewcard-tile img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.crewcard-tile-kind{
  position:absolute;top:4px;right:4px;padding:1px 4px;border-radius:3px;
  background:rgba(12,11,11,.72);color:#e9e2e2;
  font-size:8px;letter-spacing:.08em;text-transform:uppercase;
}
.crewcard-tile-name{
  position:absolute;left:0;right:0;bottom:0;padding:12px 6px 4px;
  font-size:8.5px;color:#efe9e9;text-align:left;
  background:linear-gradient(180deg,transparent,rgba(0,0,0,.82));
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}

/* Light mode inverts the same tints: white paper for the panel, a warm grey for
   the bubbles and controls, ink for anything drawn directly on them. */
:root[data-ui-theme="light"] .crewcard,
[data-ui-theme="light"] .crewcard,
body.light-theme .crewcard{
  --chat-panel:#FFFFFF;
  --chat-bubble:#EFEAE4;
  --chat-hover:rgba(12,11,11,.09);
  --chat-quote:rgba(12,11,11,.07);
  --chat-control:rgba(12,11,11,.08);
  --chat-track:rgba(12,11,11,.18);
  --chat-hair:rgba(12,11,11,.12);
  --chat-err:#B3261E;
  box-shadow:0 18px 48px rgba(12,11,11,.16);
}
`;
