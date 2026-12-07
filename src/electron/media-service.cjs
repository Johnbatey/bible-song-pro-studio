const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg', '.avif']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);

/** Longest edge after resize — enough for 1080p output without a 40 MB string. */
const MAX_IMAGE_EDGE = 1920;
const JPEG_QUALITY = 82;
const MAX_SOURCE_BYTES = 80 * 1024 * 1024;
/** SVG/GIF (and Node tests without Electron) are copied as-is up to this size. */
const COPY_AS_IS_MAX_BYTES = 4 * 1024 * 1024;

function tryNativeImage() {
  try {
    return require('electron').nativeImage;
  } catch {
    return null;
  }
}

/**
 * Resize a photo to MAX_IMAGE_EDGE. Vector/animated formats, and environments
 * without Electron's nativeImage, are copied as-is when they are small enough.
 */
function optimizeImageFile(sourcePath, ext, sourceSize) {
  const copyAsIs = ext === '.svg' || ext === '.gif';
  const nativeImage = tryNativeImage();

  if (copyAsIs || !nativeImage) {
    if (sourceSize > COPY_AS_IS_MAX_BYTES) {
      return {
        ok: false,
        error: nativeImage
          ? 'That image cannot be resized. Export a JPEG or PNG under 4 MB.'
          : 'That image is too large to import without Electron.',
      };
    }
    return { ok: true, buffer: fs.readFileSync(sourcePath), ext: ext || '.bin' };
  }

  const image = nativeImage.createFromPath(sourcePath);
  if (image.isEmpty()) {
    return { ok: false, error: 'Could not read that image' };
  }

  const size = image.getSize();
  let processed = image;
  const longest = Math.max(size.width, size.height);
  if (longest > MAX_IMAGE_EDGE) {
    const scale = MAX_IMAGE_EDGE / longest;
    processed = image.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      quality: 'best',
    });
  }

  const keepPng = ext === '.png' || ext === '.webp' || ext === '.avif';
  if (keepPng) {
    return { ok: true, buffer: processed.toPNG(), ext: '.png' };
  }
  return { ok: true, buffer: processed.toJPEG(JPEG_QUALITY), ext: '.jpg' };
}

function kindFor(ext) {
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  return null;
}

/**
 * Owns the user's imported backgrounds.
 *
 * The library **references files where they already live**. It used to copy
 * every import into userData/media, which quietly doubled the disk cost of a
 * media folder — a single 173 MB loop costs 346 MB — and left the operator with
 * two copies to keep in step. A church media drive is already organised; the
 * app's job is to point at it, not to reorganise it.
 *
 * What that trades away is the guarantee that a service always resolves. So the
 * library is honest instead: an entry whose file has moved or been deleted is
 * reported `missing`, stays in the library rather than vanishing from it, and
 * can be pointed at the file's new home with `relink`. Losing the path is a
 * recoverable mistake; silently dropping the entry is not.
 *
 * Files are served over the app's HTTP server at /media/<id> so the display
 * window and any browser or NDI client can reach them.
 *
 * Entries imported by older builds carry `file` and live in userData/media.
 * They keep working: `resolve` falls back to that copy, and they are never
 * reported missing while it exists.
 */
function createMediaService({ app }) {
  const userData = app ? app.getPath('userData') : process.cwd();
  const mediaDir = path.join(userData, 'media');
  const indexPath = path.join(mediaDir, 'index.json');
  /* Folders live beside the index rather than inside it: an index.json written
     by an older build is a bare array, and rewriting that file's shape would
     make every earlier library unreadable to roll back to. */
  const foldersPath = path.join(mediaDir, 'folders.json');

  function ensureDir() {
    if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });
  }

  function readIndex() {
    try {
      if (!fs.existsSync(indexPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeIndex(items) {
    ensureDir();
    const tmp = indexPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), 'utf8');
    fs.renameSync(tmp, indexPath);
  }

  function readFolders() {
    try {
      if (!fs.existsSync(foldersPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(foldersPath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeFolders(folders) {
    ensureDir();
    const tmp = foldersPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(folders, null, 2), 'utf8');
    fs.renameSync(tmp, foldersPath);
  }

  /** The path an entry actually plays from: its own location, or a legacy copy. */
  function locate(item) {
    if (!item) return null;
    if (item.sourcePath && fs.existsSync(item.sourcePath)) return item.sourcePath;
    if (item.file) {
      const legacy = path.join(mediaDir, item.file);
      if (fs.existsSync(legacy)) return legacy;
    }
    return null;
  }

  /**
   * Every entry, each flagged with whether its file is reachable right now.
   * Nothing is pruned — a missing file is a prompt to relink, not a reason to
   * throw away the name, the type and the place it sits in the operator's
   * library.
   */
  function list() {
    const items = readIndex().map((item) => ({
      ...item,
      missing: locate(item) === null,
    }));
    return { ok: true, items, folders: readFolders() };
  }

  /**
   * Copy an image into userData/media, resized to 1920 on the long edge.
   *
   * Slide import used to `readAsDataURL` the original file. A 33 MB phone
   * JPEG becomes a ~44 MB string, the editor history copies it, and sending
   * the scene over IPC abort()s Electron (`node::OnFatalError` in
   * ValueDeserializer) — especially on 8 GB machines. The slide stores a
   * `/media/<id>` URL; the display server already knows how to serve it.
   *
   * Unlike `importPaths`, this *does* write a copy: the original stays where
   * it is, and the playable file is the resized one. `locate` therefore uses
   * `file`, not `sourcePath`.
   */
  function importOptimizedImage(sourcePath) {
    ensureDir();
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      return { ok: false, error: 'File not found' };
    }
    const stat = fs.statSync(sourcePath);
    if (stat.isDirectory()) return { ok: false, error: 'Choose a file, not a folder' };
    if (stat.size > MAX_SOURCE_BYTES) {
      return { ok: false, error: 'That image is over 80 MB. Export a 1920×1080 JPEG and try again.' };
    }

    const rawExt = path.extname(sourcePath);
    const ext = rawExt.toLowerCase();
    if (!IMAGE_EXTS.has(ext)) {
      return { ok: false, error: `Unsupported image type (${ext || 'no extension'})` };
    }

    const optimized = optimizeImageFile(sourcePath, ext, stat.size);
    if (!optimized.ok) return optimized;

    const id = crypto.randomUUID();
    const destName = id + optimized.ext;
    const destPath = path.join(mediaDir, destName);
    fs.writeFileSync(destPath, optimized.buffer);

    const items = readIndex();
    const item = {
      id,
      file: destName,
      name: path.basename(sourcePath, rawExt),
      type: 'image',
      size: optimized.buffer.length,
      addedAt: Date.now(),
      url: '/media/' + id,
    };
    items.push(item);
    writeIndex(items);
    return { ok: true, item: { ...item, missing: false } };
  }

  function importPaths(paths, folderId) {
    ensureDir();
    const items = readIndex();
    /* An import lands in the folder the operator is looking at, so filing is a
       side effect of importing rather than a second step nobody remembers. */
    const into = folderId && readFolders().some((folder) => folder.id === folderId) ? folderId : null;
    const added = [];
    const errors = [];

    (paths || []).forEach((sourcePath) => {
      try {
        if (!sourcePath || !fs.existsSync(sourcePath)) {
          errors.push(`${path.basename(String(sourcePath))}: file not found`);
          return;
        }
        const stat = fs.statSync(sourcePath);
        if (stat.isDirectory()) {
          errors.push(`${path.basename(sourcePath)}: folders are not supported`);
          return;
        }
        const rawExt = path.extname(sourcePath);
        const ext = rawExt.toLowerCase();
        const kind = kindFor(ext);
        if (!kind) {
          errors.push(`${path.basename(sourcePath)}: unsupported type (${ext || 'no extension'})`);
          return;
        }

        const absolute = path.resolve(sourcePath);
        /* Importing the same file twice would give the operator two rows that
           relink and remove independently — one library entry per file. */
        const existing = items.find((item) => item.sourcePath && path.resolve(item.sourcePath) === absolute);
        if (existing) {
          errors.push(`${path.basename(sourcePath)}: already in the library`);
          return;
        }

        const item = {
          id: crypto.randomUUID(),
          sourcePath: absolute,
          // strip using the on-disk extension, not the lowercased one, or "photo.PNG" keeps its suffix
          name: path.basename(sourcePath, rawExt),
          type: kind,
          size: stat.size,
          addedAt: Date.now(),
          ...(into ? { folderId: into } : {}),
        };
        item.url = '/media/' + item.id;
        items.push(item);
        added.push({ ...item, missing: false });
      } catch (err) {
        errors.push(`${path.basename(String(sourcePath))}: ${err.message}`);
      }
    });

    if (added.length > 0) writeIndex(items);
    return { ok: added.length > 0, items: added, errors };
  }

  /**
   * Point an entry at the file's new home — the fix for a drive that remounted
   * somewhere else, or a folder someone tidied. Everything about the entry
   * survives except the path, so scenes already built on it keep working.
   */
  function relink(id, newPath) {
    const items = readIndex();
    const target = items.find((item) => item.id === id);
    if (!target) return { ok: false, error: 'Not found' };
    if (!newPath || !fs.existsSync(newPath)) return { ok: false, error: 'That file does not exist' };

    const stat = fs.statSync(newPath);
    if (stat.isDirectory()) return { ok: false, error: 'Choose a file, not a folder' };

    const kind = kindFor(path.extname(newPath).toLowerCase());
    if (!kind) return { ok: false, error: 'Unsupported file type' };
    /* Relinking a video to an image would leave every scene built on this entry
       rendering the wrong element. Re-import instead — that is a new item. */
    if (kind !== target.type) {
      return { ok: false, error: `That is ${kind === 'image' ? 'an image' : 'a video'}, and this entry is ${target.type === 'image' ? 'an image' : 'a video'}` };
    }

    target.sourcePath = path.resolve(newPath);
    target.size = stat.size;
    /* A legacy copy is now dead weight — the entry plays from its own file. */
    if (target.file) {
      try {
        const legacy = path.join(mediaDir, target.file);
        if (fs.existsSync(legacy)) fs.unlinkSync(legacy);
      } catch { /* leaving a stale copy behind is not worth failing the relink */ }
      delete target.file;
    }
    target.url = '/media/' + target.id;
    writeIndex(items);
    return { ok: true, item: { ...target, missing: false } };
  }

  /**
   * Drop an entry from the library. The operator's own file is left exactly
   * where it is — the library never held the only copy, so deleting it here
   * would be destroying something the app was only ever pointing at. A legacy
   * copy inside userData/media is ours to clean up, and is.
   */
  function remove(id) {
    const items = readIndex();
    const target = items.find((item) => item.id === id);
    if (!target) return { ok: false, error: 'Not found' };
    if (target.file) {
      try {
        const legacy = path.join(mediaDir, target.file);
        if (fs.existsSync(legacy)) fs.unlinkSync(legacy);
      } catch { /* the index entry still goes */ }
    }
    writeIndex(items.filter((item) => item.id !== id));
    return { ok: true };
  }

  function rename(id, name) {
    const items = readIndex();
    const target = items.find((item) => item.id === id);
    if (!target) return { ok: false, error: 'Not found' };
    target.name = String(name || '').trim() || target.name;
    writeIndex(items);
    return { ok: true, item: target };
  }

  /* ── Folders ───────────────────────────────────────────────────────────
   * A bin in the library's sidebar. It is a label on entries, not a directory
   * on disk: the library points at the operator's own files and never moves
   * them, so a folder here must not either. Removing one therefore returns its
   * media to the unfiled list rather than deleting anything.
   * ─────────────────────────────────────────────────────────────────────── */
  function cleanFolderName(name) {
    const clean = String(name || '').trim().replace(/\s+/g, ' ');
    if (!clean) return { error: 'Give the folder a name' };
    if (clean.length > 60) return { error: 'That name is too long — 60 characters is plenty' };
    return { clean };
  }

  function createFolder(name) {
    const named = cleanFolderName(name);
    if (named.error) return { ok: false, error: named.error };
    const folders = readFolders();
    if (folders.some((folder) => folder.name.toLowerCase() === named.clean.toLowerCase())) {
      return { ok: false, error: `There is already a folder called "${named.clean}"` };
    }
    const folder = { id: crypto.randomUUID(), name: named.clean, createdAt: Date.now() };
    folders.push(folder);
    writeFolders(folders);
    return { ok: true, folder };
  }

  function renameFolder(id, name) {
    const named = cleanFolderName(name);
    if (named.error) return { ok: false, error: named.error };
    const folders = readFolders();
    const target = folders.find((folder) => folder.id === id);
    if (!target) return { ok: false, error: 'Not found' };
    if (folders.some((folder) => folder.id !== id && folder.name.toLowerCase() === named.clean.toLowerCase())) {
      return { ok: false, error: `There is already a folder called "${named.clean}"` };
    }
    target.name = named.clean;
    writeFolders(folders);
    return { ok: true, folder: target };
  }

  function deleteFolder(id) {
    const folders = readFolders();
    if (!folders.some((folder) => folder.id === id)) return { ok: false, error: 'Not found' };
    /* The entries are unfiled *before* the folder record goes. The two files
       cannot be written as one, and a crash between them must not leave
       folderIds pointing at a bin that no longer exists — that would be media
       that is in the library and in no view. */
    const items = readIndex();
    let freed = 0;
    items.forEach((item) => {
      if (item.folderId !== id) return;
      delete item.folderId;
      freed += 1;
    });
    if (freed > 0) writeIndex(items);
    writeFolders(folders.filter((folder) => folder.id !== id));
    return { ok: true, freed };
  }

  /** File an entry, or return it to the unfiled list with `null`. */
  function moveItem(id, folderId) {
    const items = readIndex();
    const target = items.find((item) => item.id === id);
    if (!target) return { ok: false, error: 'Not found' };
    const wanted = folderId ? String(folderId) : null;
    if (wanted && !readFolders().some((folder) => folder.id === wanted)) {
      return { ok: false, error: 'That folder is gone' };
    }
    if (wanted) target.folderId = wanted;
    else delete target.folderId;
    writeIndex(items);
    return { ok: true, item: { ...target, missing: locate(target) === null } };
  }

  /**
   * Resolves a /media/<key> request to an on-disk path.
   *
   * The key is matched against the index — an id, or a legacy copy's filename —
   * and never joined onto a path. That is the whole traversal defence now that
   * entries can live anywhere on the disk: the only paths this can return are
   * ones already in the library because the operator imported them.
   */
  function resolve(key) {
    const raw = String(key || '');
    if (!raw) return null;
    const items = readIndex();
    const idCandidate = raw.replace(/\.[a-zA-Z0-9]+$/, '');
    const byId = items.find((item) => item.id === raw || item.id === idCandidate);
    if (byId) return locate(byId);
    const safe = path.basename(raw);
    const byFile = items.find((item) => item.file && (item.file === safe || item.file === raw));
    if (byFile) return locate(byFile);
    const byPath = items.find((item) => item.sourcePath && (item.sourcePath === raw || path.basename(item.sourcePath) === safe));
    return byPath ? locate(byPath) : null;
  }

  function clearAll() {
    for (const file of [indexPath, foldersPath]) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch (_) {}
    }
    return { ok: true };
  }

  return {
    list, importPaths, importOptimizedImage, relink, remove, rename, resolve, clearAll,
    createFolder, renameFolder, deleteFolder, moveItem,
    mediaDir, IMAGE_EXTS, VIDEO_EXTS,
  };
}

module.exports = { createMediaService, IMAGE_EXTS, VIDEO_EXTS };
