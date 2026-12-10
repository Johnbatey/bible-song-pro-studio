/* ── Crew inbox ────────────────────────────────────────────────────────────
 *
 * The media team sits among the audience with a phone each. They hear the
 * nugget, the quote, the line worth putting on screen — and the person on the
 * console, three cues deep, does not. This is the line between them.
 *
 * Two facts shape everything here:
 *
 *   1. These messages must never reach a screen on their own. Nothing in this
 *      service calls projectScene or touches display state; it writes a file
 *      and the desk decides what, if anything, goes to air.
 *
 *   2. A file attached to a message is a media file, not a chat bubble. It is
 *      imported through the same media service the Media dock uses, so it
 *      appears in the library ready to cue like anything else, and the message
 *      only carries its id and url.
 *
 * The store is one JSON file next to the rest of userData, capped so a long
 * service cannot grow it without bound. Writes are atomic (tmp + rename), for
 * the same reason the other services are: a crash mid-write must not take the
 * inbox with it.
 * ────────────────────────────────────────────────────────────────────────── */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg', '.avif']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);
/* What a phone's recorder writes: .webm/opus on Android and desktop Chromium,
   audio/mp4 on iOS. The rest are here so a clip saved elsewhere can be sent
   back through the chat. */
const AUDIO_EXTS = new Set(['.webm', '.m4a', '.mp3', '.ogg', '.oga', '.wav', '.aac']);

const MIME_EXTS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/heic': '.jpg',
  'image/heif': '.jpg',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/aac': '.aac',
};

/** A note for the desk, not an essay. */
const MAX_TEXT = 4000;
/** Enough for a whole service and then some; the oldest fall off the front. */
const MAX_MESSAGES = 400;
/**
 * One phone file. Larger than this belongs on a drive, not a chat.
 *
 * The limit is deliberately small: a message is base64 text inside a JSON
 * body, so a 24 MB clip arrives as 32 MB of string that the main process then
 * decodes into a second 24 MB buffer. A 200 MB video does that three times
 * over and takes the app with it mid-service.
 */
const MAX_ATTACHMENT_BYTES = 24 * 1024 * 1024;

function kindFor(ext, mime) {
  /* A recording has no extension and an audio MIME, and .webm is both a video
     and an audio container — so the MIME is asked first. */
  if (/^audio\//.test(mime || '')) return 'audio';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  return null;
}

/**
 * The message being answered, copied down so the quote still reads after the
 * original is Done or falls off the end of the inbox.
 *
 * It is a snapshot, not a pointer: a reply on a phone is context for the desk
 * reading it later, and a dangling id is worse than a slightly old quote.
 */
function cleanReply(reply) {
  if (!reply || typeof reply !== 'object') return null;
  const text = String(reply.text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const attachmentName = String(reply.attachmentName || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!text && !attachmentName) return null;
  return {
    id: String(reply.id || '').slice(0, 64),
    fromName: String(reply.fromName || '').trim().slice(0, 40) || 'Message',
    text,
    attachmentName,
  };
}

/** Who a desk message is for. Absent means it answers a phone directly. */
function recipientMode(input) {
  const to = input && input.to;
  if (to === 'all' || to === 'device' || to === 'selected') return to;
  return 'desk';
}

function createCrewInbox({ app, mediaService }) {
  const userData = app ? app.getPath('userData') : process.cwd();
  const inboxPath = path.join(userData, 'crew-inbox.json');
  const uploadDir = path.join(userData, 'crew-uploads');

  function read() {
    try {
      if (!fs.existsSync(inboxPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(inboxPath, 'utf8'));
      return Array.isArray(parsed) ? parsed.filter((item) => item && item.id) : [];
    } catch {
      return [];
    }
  }

  function write(messages) {
    try {
      const tmp = inboxPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(messages, null, 2), 'utf8');
      fs.renameSync(tmp, inboxPath);
    } catch {
      /* A full disk must not lose the message that was just handed to us for
         the length of this service; it stays in memory for the caller. */
    }
  }

  /**
   * A file from a phone, as base64 from the browser's FileReader.
   *
   * Images go through importOptimizedImage, which writes a copy resized to
   * 1920 on the long edge — the same treatment a phone photo gets when it is
   * dragged into the Media dock. Up to that point a 12 MP JPEG is 40 MB of
   * string in a phone's memory and every byte of it crosses the LAN; there is
   * nothing to gain by sending the original.
   */
  function saveAttachment(attachment) {
    const data = String((attachment && attachment.data) || '');
    if (!data) return { ok: false, error: 'No file in the attachment' };

    const header = data.startsWith('data:') ? data.slice(5, Math.max(5, data.indexOf(','))) : '';
    const body = data.startsWith('data:') && data.indexOf(',') !== -1 ? data.slice(data.indexOf(',') + 1) : data;
    /* "audio/webm;codecs=opus" is a recording's whole MIME type; the base type
       is what maps to an extension. */
    const mime = String((attachment && attachment.mime) || header.split(';')[0] || '').toLowerCase().split(';')[0].trim();

    /* Measured from the encoded length before decoding, so an oversized file
       is refused without ever allocating the buffer it would decode to. */
    const approxBytes = Math.floor((body.length * 3) / 4);
    if (approxBytes > MAX_ATTACHMENT_BYTES) {
      return { ok: false, error: 'That file is over 24 MB. Send a shorter clip, or add it to the media library from the desk.' };
    }

    let buffer;
    try {
      buffer = Buffer.from(body, 'base64');
    } catch {
      return { ok: false, error: 'That file could not be read' };
    }
    if (!buffer.length) return { ok: false, error: 'That file could not be read' };
    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      return { ok: false, error: 'That file is over 24 MB. Send a shorter clip, or add it to the media library from the desk.' };
    }

    const original = path.basename(String(attachment.name || 'file'));
    let ext = path.extname(original).toLowerCase();
    let kind = kindFor(ext, mime);
    if (!kind) {
      ext = MIME_EXTS[mime] || '';
      kind = kindFor(ext, mime);
    }
    /* A recording arrives called "Voice note", with no extension of its own:
       the MIME is the only thing that says what the file is. */
    if (kind === 'audio' && !ext) ext = MIME_EXTS[mime] || '';
    if (!kind || !ext) {
      return { ok: false, error: 'Only photos, videos and voice notes can be sent' };
    }

    try {
      if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

      /* A voice note is not a library entry. The media library carries what a
         screen can show; audio has no place on it, so the clip stays a file of
         the chat and is served from crew-uploads. */
      if (kind === 'audio') {
        const stored = crypto.randomUUID() + ext;
        fs.writeFileSync(path.join(uploadDir, stored), buffer);
        return {
          ok: true,
          attachment: {
            name: (path.basename(original, path.extname(original)) || 'Voice note').slice(0, 60),
            type: 'audio',
            url: '/crew-file/' + stored,
            size: buffer.length,
            duration: Math.max(0, Math.round(Number(attachment && attachment.duration) || 0)),
          },
        };
      }

      const uploadPath = path.join(uploadDir, crypto.randomUUID() + ext);
      fs.writeFileSync(uploadPath, buffer);

      let item = null;
      if (mediaService) {
        if (kind === 'image') {
          const optimized = mediaService.importOptimizedImage(uploadPath);
          if (optimized && optimized.ok) {
            item = optimized.item;
            /* The optimized copy is the playable one; the upload is now
               nothing but a temporary. */
            try { fs.unlinkSync(uploadPath); } catch { /* already gone */ }
          }
        }
        if (!item) {
          const imported = mediaService.importPaths([uploadPath]);
          if (imported && imported.ok && imported.items && imported.items[0]) item = imported.items[0];
        }
      }

      if (!item) {
        try { fs.unlinkSync(uploadPath); } catch { /* already gone */ }
        return { ok: false, error: 'That file could not be added to the media library' };
      }

      return {
        ok: true,
        attachment: {
          name: path.basename(original, path.extname(original)) || original,
          type: kind,
          mediaId: item.id,
          url: item.url,
          size: item.size || buffer.length,
        },
      };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : 'That file could not be saved' };
    }
  }

  /**
   * One message, whichever direction it travels.
   *
   * `direction: 'in'` is a phone speaking to the desk; `'out'` is the desk
   * answering, either to everyone it has connected or to one device. Keeping
   * both in one list is what lets a phone reload mid-service and still find
   * the reply it was sent.
   */
  function add(input) {
    const text = String((input && input.text) || '').trim().slice(0, MAX_TEXT);
    let attachment = null;
    let attachmentError = '';

    if (input && input.attachment && input.attachment.data) {
      const saved = saveAttachment(input.attachment);
      if (saved.ok) attachment = saved.attachment;
      else attachmentError = saved.error;
    } else if (input && input.attachment && input.attachment.url) {
      /* A file the desk already imported: attachFromPath has put it in the
         library and hands back the entry, so there is nothing left to decode. */
      attachment = {
        name: String(input.attachment.name || 'File').slice(0, 120),
        type: ['video', 'audio'].includes(input.attachment.type) ? input.attachment.type : 'image',
        mediaId: String(input.attachment.mediaId || ''),
        url: String(input.attachment.url),
        size: Number(input.attachment.size) || 0,
      };
    }

    if (!text && !attachment) {
      return { ok: false, error: attachmentError || 'Type a message or attach a file' };
    }

    const message = {
      id: crypto.randomUUID(),
      at: Date.now(),
      direction: input && input.direction === 'out' ? 'out' : 'in',
      fromKey: String((input && input.fromKey) || ''),
      fromName: String((input && input.fromName) || '').trim().slice(0, 40) || 'Phone',
      to: recipientMode(input),
      toKey: String((input && input.toKey) || ''),
      /* A desk message may address several phones at once; one bubble on the
         desk, one copy to read on each of those phones, and nothing on the
         phones that were not picked. */
      toKeys: (Array.isArray(input && input.toKeys) ? input.toKeys : [])
        .map((key) => String(key || '').slice(0, 64)).filter(Boolean).slice(0, 40),
      toName: String((input && input.toName) || '').slice(0, 40),
      text,
      attachment,
      attachmentError,
      replyTo: cleanReply(input && input.replyTo),
      read: false,
      editedAt: 0,
    };

    const messages = read();
    messages.push(message);
    /* Whatever the cap pushes off the front takes its clip with it. */
    const dropped = [];
    while (messages.length > MAX_MESSAGES) dropped.push(messages.shift());
    write(messages);
    if (dropped.length) discardClips(dropped, messages);
    return { ok: true, message, messages };
  }

  /** Everything the desk should see, oldest first. */
  function list() {
    return read();
  }

  /**
   * What one device may read: the desk's broadcasts, the desk's replies to it,
   * and its own messages. Another phone's notes are not this phone's business.
   */
  function visibleTo(key) {
    const id = String(key || '');
    if (!id) return [];
    return read().filter((message) => (
      (message.direction === 'out' && (
        message.to === 'all'
        || message.toKey === id
        || (message.to === 'selected' && Array.isArray(message.toKeys) && message.toKeys.includes(id))
      ))
      || (message.direction === 'in' && message.fromKey === id)
    ));
  }

  /**
   * A file the desk picks, from the computer it is already sitting on.
   *
   * Same route as a phone's upload — the media library gets the file, the
   * message carries its id and url — so a clip the operator sends the team is
   * a library entry they can cue later, not a copy floating in a chat.
   */
  function attachFromPath(filePath) {
    const full = String(filePath || '');
    if (!full) return { ok: false, error: 'No file in the message' };
    let stat = null;
    try { stat = fs.statSync(full); } catch { return { ok: false, error: 'That file is not there any more' }; }
    if (!stat.isFile()) return { ok: false, error: 'That is not a file' };
    if (stat.size > MAX_ATTACHMENT_BYTES) {
      return { ok: false, error: 'That file is over 24 MB. Use the Media dock to share something longer.' };
    }

    const original = path.basename(full);
    const kind = kindFor(path.extname(original).toLowerCase());
    if (!kind) return { ok: false, error: 'Only photos, videos and voice notes can go to a phone' };

    /* A clip the operator forwards from the desk takes the same road as one a
       phone records: it is a file of the chat, not a library entry. */
    if (kind === 'audio') {
      try {
        if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
        const stored = crypto.randomUUID() + path.extname(original).toLowerCase();
        fs.copyFileSync(full, path.join(uploadDir, stored));
        return {
          ok: true,
          attachment: {
            name: path.basename(original, path.extname(original)) || 'Voice note',
            type: 'audio',
            url: '/crew-file/' + stored,
            size: stat.size,
            duration: 0,
          },
        };
      } catch (error) {
        return { ok: false, error: error && error.message ? error.message : 'That file could not be read' };
      }
    }

    let item = null;
    if (mediaService) {
      if (kind === 'image') {
        const optimized = mediaService.importOptimizedImage(full);
        if (optimized && optimized.ok) item = optimized.item;
      }
      if (!item) {
        const imported = mediaService.importPaths([full]);
        if (imported && imported.ok && imported.items && imported.items[0]) item = imported.items[0];
      }
    }
    if (!item) return { ok: false, error: 'That file could not be added to the media library' };

    return {
      ok: true,
      attachment: {
        name: path.basename(original, path.extname(original)) || original,
        type: kind,
        mediaId: item.id,
        url: item.url,
        size: item.size || stat.size,
      },
    };
  }

  /**
   * Rewriting a message that is already in the thread.
   *
   * Only its author may do it: a phone's own note, keyed by the device that
   * sent it, or the desk's own reply. `editedAt` is kept so both ends can say
   * the words changed — an edit that silently rewrites what someone already
   * read is worse than the typo it fixed.
   */
  function edit(id, input) {
    const safeId = String(id || '').slice(0, 64);
    const text = String((input && input.text) || '').trim().slice(0, MAX_TEXT);
    if (!safeId) return { ok: false, error: 'No message to edit' };
    if (!text) return { ok: false, error: 'A message cannot be empty' };

    const messages = read();
    const index = messages.findIndex((message) => message.id === safeId);
    if (index === -1) return { ok: false, error: 'That message is no longer in the inbox' };

    const message = messages[index];
    const key = String((input && input.key) || '').slice(0, 64);
    const owns = input && input.desk
      ? message.direction === 'out'
      : message.direction === 'in' && message.fromKey === key;
    if (!owns) return { ok: false, error: 'Only your own message can be edited' };

    messages[index] = { ...message, text, editedAt: Date.now() };
    write(messages);
    return { ok: true, message: messages[index], messages };
  }

  /* ── The clip on disk ──────────────────────────────────────────────────
   * A voice note is a file of the chat, so when its message goes the file
   * goes with it: unsent, cleared, or pushed off the end of the capped
   * thread. Left behind they pile up unseen in userData — and a clip nobody
   * can reach is still the team's voice sitting on the desk's disk.
   * ─────────────────────────────────────────────────────────────────────── */

  /** Where a chat attachment lives, if it is one of ours at all. */
  function clipOf(attachment) {
    const url = attachment && typeof attachment.url === 'string' ? attachment.url : '';
    if (!url.startsWith('/crew-file/')) return '';
    const name = path.basename(decodeURIComponent(url.slice('/crew-file/'.length)));
    return name && !name.startsWith('.') ? path.join(uploadDir, name) : '';
  }

  /** Files of messages that are no longer in the thread, unless a survivor
   *  still points at the same file. */
  function discardClips(removed, kept) {
    const inUse = new Set((kept || []).map((message) => clipOf(message && message.attachment)).filter(Boolean));
    const stale = new Set((removed || [])
      .map((message) => clipOf(message && message.attachment))
      .filter((full) => full && !inUse.has(full)));
    for (const full of stale) {
      try { fs.unlinkSync(full); } catch { /* already gone */ }
    }
  }

  /**
   * Clips no message points at any more.
   *
   * A crash between writing the clip and writing the inbox, or a quit while a
   * message was being trimmed, leaves a file the thread cannot reach. Once at
   * startup is enough: nothing else is writing to this folder at that moment.
   */
  function pruneOrphanClips() {
    let names = [];
    try { names = fs.readdirSync(uploadDir); } catch { return; }
    const inUse = new Set(read().map((message) => clipOf(message && message.attachment)).filter(Boolean));
    for (const name of names) {
      if (inUse.has(path.join(uploadDir, name))) continue;
      try { fs.unlinkSync(path.join(uploadDir, name)); } catch { /* already gone */ }
    }
  }

  function remove(id) {
    const messages = read();
    const next = messages.filter((message) => message.id !== id);
    if (next.length !== messages.length) {
      write(next);
      discardClips(messages.filter((message) => message.id === id), next);
    }
    return { ok: true };
  }

  function clear() {
    const messages = read();
    write([]);
    discardClips(messages, []);
    return { ok: true };
  }

  /** Where a message's voice note sits on this machine, so the desk can keep
   *  a copy of it. Library files are the operator's already; only the chat's
   *  own uploads need this. */
  function attachmentPath(id) {
    const message = read().find((item) => item.id === String(id || ''));
    const full = clipOf(message && message.attachment);
    return full && fs.existsSync(full) ? full : null;
  }

  /* Before anything is served, not after: a clip the inbox does not mention is
     a leftover from a write that did not finish. */
  pruneOrphanClips();

  return { add, attachFromPath, attachmentPath, edit, list, visibleTo, remove, clear };
}

module.exports = { createCrewInbox, MAX_ATTACHMENT_BYTES };
