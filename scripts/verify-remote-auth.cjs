/* ── The network surfaces are gated, checked against the running server ────
 *
 * verify:remote-architecture greps main.cjs for the shape of the auth gate.
 * This one boots the real main process — with `electron` stubbed, so no window
 * and no display is involved — and asks the actual server: does it refuse the
 * API, the projector pages and the WebSocket handshake from a client that was
 * never handed the token, and allow a client that was?
 *
 * It then asks the same of a paired phone: the credential the pair endpoint
 * hands out has to open the API, the remote page and the socket, must not be
 * the app's own key, and re-pairing the same phone has to retire the one it
 * replaces rather than leaving two live keys for one device.
 *
 * The token is generated with crypto.randomBytes at startup, so the harness
 * pins that call before requiring main.cjs. Nothing else in the process needs
 * randomness for this to work, and the real generator is restored immediately.
 * ────────────────────────────────────────────────────────────────────────── */
'use strict';

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const Module = require('node:module');
const assert = require('node:assert/strict');

const TOKEN = '61'.repeat(18); // 18 bytes of 0x61, hex-encoded

/* The invite's window is ten minutes in the app, which no check can wait out.
 * main.cjs reads this before it mints anything, and it can only shorten the
 * window — a credential cannot be made to live longer from here. */
process.env.BSP_CREW_INVITE_MS = '800';
const realRandomBytes = crypto.randomBytes;
crypto.randomBytes = (size, cb) => {
  if (size === 18) {
    const buf = Buffer.from('a'.repeat(18), 'utf8');
    return cb ? cb(null, buf) : buf;
  }
  return realRandomBytes(size, cb);
};

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bsp-auth-'));

function fakeContents() {
  return {
    id: 1,
    send() {}, on() {}, once() {}, removeListener() {},
    openDevTools() {}, setAudioMuted() {}, setVisualZoomLevelLimits() {},
    setWindowOpenHandler() {}, reload() {},
    getURL: () => '',
    session: {},
  };
}

function fakeWin() {
  const win = {
    webContents: fakeContents(),
    __isFrameless: true,
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isMaximized: () => false,
    isFullScreen: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1400, height: 900 }),
  };
  const noops = [
    'loadURL', 'once', 'on', 'setResizable', 'setMinimumSize', 'setBounds',
    'setContentBounds', 'setAspectRatio', 'setMenuBarVisibility', 'setAudioMuted',
    'center', 'setAlwaysOnTop', 'destroy', 'show', 'hide', 'focus', 'maximize',
    'unmaximize', 'restore', 'close', 'setFullScreen', 'openDevTools',
  ];
  for (const name of noops) win[name] = () => {};
  return win;
}

const mainWin = fakeWin();

const electronStub = {
  app: {
    name: 'Bible Song Pro Studio',
    isPackaged: false,
    commandLine: { appendSwitch() {} },
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    quit() {},
    on() {},
    getVersion: () => '3.5.2-test',
    getPath: () => userData,
    getAppPath: () => process.cwd(),
  },
  BrowserWindow: Object.assign(function BrowserWindow() { return fakeWin(); }, {
    getAllWindows: () => [mainWin],
    fromWebContents: () => mainWin,
  }),
  ipcMain: { handle() {}, on() {}, removeHandler() {}, removeListener() {} },
  screen: {
    getAllDisplays: () => [{
      id: 1, internal: true, scaleFactor: 2, label: 'Built-in',
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
    }],
    getPrimaryDisplay: () => ({ id: 1, internal: true, bounds: { x: 0, y: 0, width: 1440, height: 900 } }),
    on() {},
  },
  session: {
    defaultSession: {
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      webRequest: { onHeadersReceived() {} },
    },
  },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
  MenuItem: function MenuItem() {},
  shell: { openExternal: async () => {}, showItemInFolder() {}, openPath() {} },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    showMessageBox: async () => ({ response: 0 }),
  },
  systemPreferences: { askForMediaAccess: async () => true },
  desktopCapturer: { getSources: async () => [] },
  nativeTheme: { themeSource: '' },
  globalShortcut: { register() {}, unregisterAll() {} },
};

/* The handlers main registers, so this harness can ask the app for the very
 * link an operator would scan: the invite lives with the display status, not on
 * the HTTP surface, and a check that guessed it would not be checking the app. */
const ipcHandlers = new Map();
electronStub.ipcMain = {
  handle(channel, handler) { ipcHandlers.set(channel, handler); },
  on() {},
  removeHandler() {},
  removeListener() {},
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return originalLoad.apply(this, arguments);
};

require('../src/electron/main.cjs');

function request(port, pathname, headers = {}) {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method: 'GET', headers },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: body.slice(0, 400),
        }));
      },
    );
    req.on('error', () => resolve({ status: 0, headers: {}, body: '' }));
    req.end();
  });
}

function postJson(port, pathname, body, headers = {}) {
  return new Promise((resolve) => {
    const payload = JSON.stringify(body || {});
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...headers },
    }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on('error', () => resolve({ status: 0, headers: {}, body: {} }));
    req.end(payload);
  });
}

/*
 * Find the port this process's server actually bound. It is not necessarily
 * 8942: the installed app — or an earlier BSP instance — may already hold it,
 * and the server walks up the range in that case. Anything listening on 8942
 * would answer an unauthenticated probe with 401, so "the first port that
 * replies" is the wrong question. Only our own server accepts our own token,
 * which makes the token the identity check as well as the credential.
 */
async function findPort() {
  for (let attempt = 0; attempt < 60; attempt++) {
    for (let port = 8942; port < 8950; port++) {
      const probe = await request(port, `/api/status?token=${TOKEN}`);
      if (probe.status === 200) return port;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

/** 200 for a built dist, 302 when the server is in vite-dev mode. */
const served = (status) => status === 200 || status === 302;

(async () => {
  const port = await findPort();
  if (!port) {
    console.error(
      'Remote auth FAILED: no server on 8942-8949 accepted this process\'s token. '
      + 'Another Bible Song Pro instance may hold the whole range.',
    );
    process.exit(1);
  }

  const unauthorizedBody = await request(port, '/api/status');
  assert.equal(unauthorizedBody.status, 401, 'GET /api/status must refuse a client with no token');

  assert.equal(
    (await request(port, '/api/status', { 'x-bsp-token': TOKEN })).status, 200,
    'GET /api/status must accept the token as a header',
  );
  assert.equal(
    (await request(port, `/api/status?token=${TOKEN}`)).status, 200,
    'GET /api/status must accept the token in the query string',
  );
  assert.equal(
    (await request(port, '/api/status', { 'x-bsp-token': 'b'.repeat(36) })).status, 401,
    'a wrong token must be refused',
  );

  const authorizedStatus = await request(port, `/api/status?token=${TOKEN}`);
  assert.equal(
    authorizedStatus.headers['access-control-allow-origin'], undefined,
    'REST responses must not carry wildcard CORS now that they are token-gated',
  );

  assert.equal((await request(port, '/display.html')).status, 403, 'the projector page must refuse a tokenless load');
  assert.equal((await request(port, '/remote.html')).status, 403, 'the phone remote must refuse a tokenless load');

  const page = await request(port, `/display.html?token=${TOKEN}`);
  assert.ok(served(page.status), `an authorized page load must be served, got ${page.status}`);
  assert.match(
    String(page.headers['set-cookie']),
    /bsp_token=.+HttpOnly/,
    'an authorized page load must hand the page an HttpOnly cookie so its fetches and socket work',
  );

  assert.equal(
    (await request(port, '/api/status', { cookie: `bsp_token=${TOKEN}` })).status, 200,
    'the cookie must be enough for the API — that is what the page itself uses',
  );

  const WebSocket = require('ws');
  const wsAttempt = (url) => new Promise((resolve) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      try { socket.terminate(); } catch { /* already gone */ }
      resolve('timeout');
    }, 2500);
    socket.on('open', () => { clearTimeout(timer); socket.close(); resolve('open'); });
    socket.on('error', (err) => { clearTimeout(timer); resolve(err.message.includes('401') ? '401' : err.message.slice(0, 40)); });
  });

  assert.equal(
    await wsAttempt(`ws://127.0.0.1:${port}/`), '401',
    'the WebSocket handshake must be refused before the socket opens without a token',
  );
  assert.equal(
    await wsAttempt(`ws://127.0.0.1:${port}/?token=${TOKEN}`), 'open',
    'the WebSocket handshake must open for an authorized client',
  );

  /* ── A paired phone: its own credential, not the app's key ──────────────── */

  assert.equal(
    (await postJson(port, '/api/crew/pair', { key: 'phone-harness', name: 'Harness' })).status, 401,
    'pairing must refuse a client with no credential',
  );

  const paired = await postJson(
    port, '/api/crew/pair', { key: 'phone-harness', name: 'Harness' }, { 'x-bsp-token': TOKEN },
  );
  assert.equal(
    paired.status, 200,
    `pairing must succeed for the desk's own key, got ${paired.status}: ${JSON.stringify(paired.body)}`,
  );
  assert.equal(paired.body.ok, true);
  assert.equal(typeof paired.body.token, 'string', 'pairing must hand the phone a credential');
  assert.notEqual(paired.body.token, TOKEN, 'a phone must never be handed the app key');
  assert.equal(paired.body.token.length, 48, 'the credential is its own 24-byte key');

  const deviceToken = paired.body.token;
  assert.equal(
    (await request(port, '/api/status', { 'x-bsp-token': deviceToken })).status, 200,
    'the phone credential must open the API',
  );

  const remoteWithCredential = await request(port, `/remote.html?token=${deviceToken}`);
  assert.ok(
    served(remoteWithCredential.status),
    `the remote page must be served to a paired phone, got ${remoteWithCredential.status}`,
  );
  assert.match(
    String(remoteWithCredential.headers['set-cookie']),
    new RegExp(`bsp_token=${deviceToken}`),
    'the page load must hand the phone a cookie for its own credential, so a reload and the https twin work',
  );
  assert.equal(
    await wsAttempt(`ws://127.0.0.1:${port}/?token=${deviceToken}`), 'open',
    'the socket must open for a paired phone',
  );

  /* The same phone scanning again is the same phone, with a new key: the one
     it replaced must stop working, or a revoked link would stay live through
     the credential it was traded for. */
  const rotated = await postJson(
    port, '/api/crew/pair', { key: 'phone-harness', name: 'Harness' }, { 'x-bsp-token': TOKEN },
  );
  assert.equal(rotated.body.ok, true);
  assert.notEqual(rotated.body.token, deviceToken, 're-pairing must mint a new credential');
  assert.equal(
    (await request(port, '/api/status', { 'x-bsp-token': deviceToken })).status, 401,
    're-pairing must retire the credential it replaced',
  );
  assert.equal(
    (await request(port, '/api/status', { 'x-bsp-token': rotated.body.token })).status, 200,
    'the new credential must work',
  );

  /* ── The invite's window, waited out rather than assumed ──────────────── */

  const statusHandler = ipcHandlers.get('display:getStatus');
  assert.equal(typeof statusHandler, 'function', 'the display status handler must be registered');
  const firstStatus = statusHandler();
  const inviteUrl = firstStatus.secureRemoteUrl || firstStatus.remoteUrl;
  assert.ok(inviteUrl, 'this machine must hand out a phone link to pair from');
  const inviteToken = new URL(inviteUrl).searchParams.get('token');
  assert.ok(inviteToken && inviteToken !== TOKEN, 'the barcode must carry an invite, not the app key');

  const insideWindow = await postJson(
    port, '/api/crew/pair', { key: 'phone-expiry-a', name: 'Expiring' }, { 'x-bsp-token': inviteToken },
  );
  assert.equal(insideWindow.body.ok, true, 'an invite inside its window must pair');
  const fromInvite = insideWindow.body.token;

  await new Promise((resolve) => setTimeout(resolve, 1200));

  const afterWindow = await postJson(
    port, '/api/crew/pair', { key: 'phone-expiry-b', name: 'Late' }, { 'x-bsp-token': inviteToken },
  );
  assert.equal(afterWindow.status, 401, 'an invite must stop pairing once its window ends');
  assert.equal(afterWindow.body.ok, false);
  assert.equal(
    (await request(port, '/api/status', { 'x-bsp-token': inviteToken })).status, 401,
    'an expired invite must open nothing else either',
  );
  assert.equal(
    (await request(port, '/api/status', { 'x-bsp-token': fromInvite })).status, 200,
    'a credential handed out before the invite expired must outlive it',
  );

  /* The panel keeps a code on screen by renewing it, so the app has to be able
     to mint one after the old window closed. */
  const renewedStatus = statusHandler();
  const renewedInvite = new URL(renewedStatus.secureRemoteUrl || renewedStatus.remoteUrl)
    .searchParams.get('token');
  assert.notEqual(renewedInvite, inviteToken, 'the desk must mint a fresh invite once the old one is over');
  assert.equal(
    (await postJson(port, '/api/crew/pair', { key: 'phone-expiry-c', name: 'After' }, { 'x-bsp-token': renewedInvite })).body.ok,
    true,
    'the fresh invite must pair',
  );

  const deviceFile = path.join(userData, 'crew-devices.json');
  assert.ok(fs.existsSync(deviceFile), 'a paired phone must be written to the profile');
  const saved = fs.readFileSync(deviceFile, 'utf8');
  assert.ok(saved.includes('phone-harness'), 'the paired phone must be listed by its key');
  assert.ok(!saved.includes(rotated.body.token), 'the credential must be stored hashed, not as the key itself');

  fs.rmSync(userData, { recursive: true, force: true });
  console.log(`Remote auth verified against the running server (port ${port}): API, projector pages and WebSocket all refuse a tokenless client and accept the session token; a paired phone holds its own revocable credential, its page and socket answer to that instead, and re-pairing retires the key it replaced.`);
  process.exit(0);
})().catch((err) => {
  console.error('Remote auth FAILED:', err?.message || err);
  process.exit(1);
});
