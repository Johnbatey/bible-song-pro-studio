/* =========================================================================
   crew-devices — the phones the desk has paired, and the keys they hold
   -------------------------------------------------------------------------
   The pairing barcode used to carry the app's own network token. That token is
   minted at launch, so a relaunch dropped every phone off the desk — the worst
   possible moment being a restart mid-service — and a photograph of the
   barcode granted the network surfaces until that same restart.

   So a phone is paired once, from an invite that expires, and then holds a
   credential of its own:

     · the credential is minted here, one per phone, and kept on disk beside
       the inbox, so a restart leaves the team connected;
     · only its SHA-256 is written, so the file is not a list of working keys;
     · the desk lists the phones by name and can revoke one or all of them,
       which is the only way a key gets weaker than "until revoked".

   The key is the phone's own crew key — the one it already keeps in its own
   storage so the desk can answer it by name — and pairing again from the same
   phone rotates its credential rather than adding a second row for it.
   ========================================================================= */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/* Longer than the app's own 18-byte launch key on purpose: the two are
   different credentials, and a test that pins randomBytes(18) must not be able
   to make them the same string. */
const TOKEN_BYTES = 24;
/* A phone on the remote page calls the API on almost every keystroke; the file
   is a list, not a session log, so last-seen is written at most this often. */
const SEEN_WRITE_MS = 60 * 1000;
const MAX_KEY = 64;
const MAX_NAME = 40;

function hashOf(token) {
  return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest();
}

/** Constant-time, on the hashes rather than the keys, so nothing leaks length. */
function sameHash(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cleanName(name, fallback = 'Phone') {
  const text = String(name || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  return text || fallback;
}

function createCrewDeviceStore({ app, clock = Date.now } = {}) {
  const userData = app && app.getPath ? app.getPath('userData') : process.cwd();
  const file = path.join(userData, 'crew-devices.json');

  function normalize(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const key = String(entry.key || '').slice(0, MAX_KEY);
    const tokenHash = String(entry.tokenHash || '').toLowerCase();
    if (!key || !/^[0-9a-f]{64}$/.test(tokenHash)) return null;
    return {
      key,
      name: cleanName(entry.name),
      tokenHash,
      createdAt: Number(entry.createdAt) || 0,
      lastSeenAt: Number(entry.lastSeenAt) || 0,
    };
  }

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.devices) ? parsed.devices : []);
      return list.map(normalize).filter(Boolean);
    } catch {
      return [];
    }
  }

  let devices = load();
  let lastWrite = 0;

  function save() {
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, devices }, null, 2), 'utf8');
      fs.renameSync(tmp, file);
      lastWrite = clock();
    } catch {
      /* A full disk must not drop a phone the operator just paired; the list
         stays in memory and the next write tries again. */
    }
  }

  /** What the desk is allowed to see: never the key itself. */
  function publicView(device) {
    return {
      key: device.key,
      name: device.name,
      createdAt: device.createdAt,
      lastSeenAt: device.lastSeenAt,
    };
  }

  function list() {
    return devices.map(publicView).sort((a, b) => a.name.localeCompare(b.name));
  }

  function get(key) {
    return devices.find((device) => device.key === key) || null;
  }

  function nameFor(key) {
    const device = get(key);
    return device ? device.name : '';
  }

  /**
   * A phone that scanned the invite. The same phone pairing again keeps its key
   * — and with it the thread the desk already answered — and is handed a new
   * credential, so a link from an hour ago stops working the moment it does.
   */
  function pair({ key, name } = {}) {
    const wanted = String(key || '').slice(0, MAX_KEY) || `phone-${crypto.randomBytes(6).toString('hex')}`;
    const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
    const tokenHash = hashOf(token).toString('hex');
    const at = clock();
    const existing = devices.find((device) => device.key === wanted);
    if (existing) {
      existing.tokenHash = tokenHash;
      existing.name = cleanName(name, existing.name);
      existing.lastSeenAt = at;
    } else {
      devices.push({
        key: wanted,
        name: cleanName(name),
        tokenHash,
        createdAt: at,
        lastSeenAt: at,
      });
    }
    save();
    return { token, key: wanted, name: existing ? existing.name : cleanName(name) };
  }

  /** The phone behind a credential, or null. */
  function authorize(token) {
    if (!token) return null;
    const digest = hashOf(token);
    const device = devices.find((entry) => sameHash(digest, Buffer.from(entry.tokenHash, 'hex')));
    if (!device) return null;
    const at = clock();
    device.lastSeenAt = at;
    if (at - lastWrite > SEEN_WRITE_MS) save();
    return publicView(device);
  }

  function rename(key, name) {
    const device = get(key);
    if (!device) return false;
    const next = cleanName(name, device.name);
    if (next === device.name) return false;
    device.name = next;
    save();
    return true;
  }

  function revoke(key) {
    const before = devices.length;
    devices = devices.filter((device) => device.key !== key);
    if (devices.length === before) return false;
    save();
    return true;
  }

  function revokeAll() {
    const had = devices.length;
    devices = [];
    if (had) save();
    return had;
  }

  return { file, list, get, nameFor, pair, authorize, rename, revoke, revokeAll };
}

module.exports = { createCrewDeviceStore };
