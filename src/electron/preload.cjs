const { contextBridge, ipcRenderer, webUtils } = require('electron');

/* Recorded here, at load, rather than at subscribe time: the main process hands
   over exactly once, and a renderer that attaches its listener a moment later
   still has to learn that the splash is gone. */
let bootHandedOver = false;
ipcRenderer.on('boot:hand-over', () => { bootHandedOver = true; });

contextBridge.exposeInMainWorld('BSP', {
  platform: () => ipcRenderer.invoke('get:platform'),
  userDataPath: () => ipcRenderer.invoke('get:userDataPath'),
  version: () => ipcRenderer.invoke('get:version'),

  /* The console's window is on screen and the splash is dissolving over it, so
     the boot screen inside the window can go. Returns an unsubscribe. */
  onBootHandOver: (cb) => {
    const handler = () => { bootHandedOver = true; cb(); };
    ipcRenderer.on('boot:hand-over', handler);
    if (bootHandedOver) queueMicrotask(cb);
    return () => ipcRenderer.removeListener('boot:hand-over', handler);
  },

  /* Opens a link in the operator's own browser. The main process refuses
     anything that is not https and on its allowlist. */
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),

  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    isFullScreen: () => ipcRenderer.invoke('window:isFullScreen'),
    onFullScreenChange: (cb) => { ipcRenderer.on('fullscreen:changed', (_, val) => cb(val)); },
  },

  display: {
    open: (target) => ipcRenderer.invoke('display:open', target),
    getActive: () => ipcRenderer.invoke('display:getActive'),
    onListChanged: (cb) => {
      const handler = (_, displays) => cb(displays);
      ipcRenderer.on('display:listChanged', handler);
      return () => ipcRenderer.removeListener('display:listChanged', handler);
    },
    /* The output opening and closing without the button: a monitor unplugged
       under it, a window closed with Cmd+W, the output returning with the
       cable. The main process is where that is known. */
    onOutputChanged: (cb) => {
      const handler = (_, state) => cb(state);
      ipcRenderer.on('display:output', handler);
      return () => ipcRenderer.removeListener('display:output', handler);
    },
    close: () => ipcRenderer.invoke('display:close'),
    toggleFullScreen: () => ipcRenderer.invoke('display:toggleFullScreen'),
    getDisplays: () => ipcRenderer.invoke('display:getDisplays'),
    sendState: (state) => ipcRenderer.invoke('display:sendState', state),
    getState: () => ipcRenderer.invoke('display:getState'),
    isOpen: () => ipcRenderer.invoke('display:isOpen'),
    getStatus: () => ipcRenderer.invoke('display:getStatus'),
    onMessage: (cb) => {
      const handler = (_, msg) => cb(msg);
      ipcRenderer.on('display:message', handler);
      return () => ipcRenderer.removeListener('display:message', handler);
    },
    /* A verse the phone remote projected. Separate from onMessage because it
       is not display state: it tells the operator window what is now on
       screen, so its own copy of the program does not drift. */
    onRemoteProject: (cb) => {
      const handler = (_, scene) => cb(scene);
      ipcRenderer.on('display:remote-project', handler);
      return () => ipcRenderer.removeListener('display:remote-project', handler);
    },
    /* The phone's FS/LT buttons. The renderer owns the audience screen's mode
       and pushes it outward, so the request arrives as a message here rather
       than as a write to the main process's copy. */
    onOutputMode: (cb) => {
      const handler = (_, mode) => cb(mode);
      ipcRenderer.on('display:set-output-mode', handler);
      return () => ipcRenderer.removeListener('display:set-output-mode', handler);
    },
    /* FX from the phone: the store owns fxSettings, so this arrives as a patch
       for it rather than as a write to the main process. */
    onFxSettings: (cb) => {
      const handler = (_, patch) => cb(patch);
      ipcRenderer.on('display:set-fx-settings', handler);
      return () => ipcRenderer.removeListener('display:set-fx-settings', handler);
    },
  },

  /* The stage display's own feed. Deliberately the same shape as `display`
     above: the two windows are siblings, and an operator message reaches the
     stage the same way program state reaches the projector. */
  stage: {
    sendState: (message) => ipcRenderer.invoke('stage:sendState', message),
    getState: () => ipcRenderer.invoke('stage:getState'),
    onMessage: (cb) => {
      const handler = (_, msg) => cb(msg);
      ipcRenderer.on('stage:message', handler);
      return () => ipcRenderer.removeListener('stage:message', handler);
    },
  },

  /* The operator's own saved layouts. Kept in a file rather than in the
     renderer's storage because the Stage Layout Designer is a separate window
     and has to read and write the same library the operator panel does. */
  stageLayouts: {
    list: () => ipcRenderer.invoke('stage-layouts:list'),
    save: (layout) => ipcRenderer.invoke('stage-layouts:save', layout),
    delete: (id) => ipcRenderer.invoke('stage-layouts:delete', id),
    setActive: (id) => ipcRenderer.invoke('stage-layouts:setActive', id),
    onChanged: (cb) => {
      const handler = (_, payload) => cb(payload);
      ipcRenderer.on('stage-layouts:changed', handler);
      return () => ipcRenderer.removeListener('stage-layouts:changed', handler);
    },
  },

  bible: {
    getVersions: () => ipcRenderer.invoke('bible:getVersions'),
    getBooks: (versionId) => ipcRenderer.invoke('bible:getBooks', versionId),
    getChapter: (payload) => ipcRenderer.invoke('bible:getChapter', payload),
    search: (payload) => ipcRenderer.invoke('bible:search', payload),
    parseReference: (payload) => ipcRenderer.invoke('bible:parseReference', payload),
    pick: () => ipcRenderer.invoke('bible:pick'),
    importFile: (payload) => ipcRenderer.invoke('bible:importFile', payload),
    deleteVersion: (payload) => ipcRenderer.invoke('bible:deleteVersion', payload),
    updateVersion: (payload) => ipcRenderer.invoke('bible:updateVersion', payload),
    /* The dock move is a window event, so it stops at the window that asked.
       These two are the hop that carries it to the windows showing another
       dock — see utils/bible-sync.ts and hooks/useBibleSyncBridge.ts. */
    relaySync: (detail) => {
      if (detail && detail.book && detail.chapter) ipcRenderer.send('bible:sync', detail);
    },
    onSync: (cb) => {
      const handler = (_event, detail) => cb(detail);
      ipcRenderer.on('bible:sync-remote', handler);
      return () => ipcRenderer.removeListener('bible:sync-remote', handler);
    },
  },

  verse: {
    detect: (payload) => ipcRenderer.invoke('verse:detect', payload),
    matcherStatus: () => ipcRenderer.invoke('verse:matcherStatus'),
    buildEmbeddings: () => ipcRenderer.invoke('verse:buildEmbeddings'),
  },

  /* No `audio` bridge — see main.cjs. Microphones are enumerated in the
     renderer, which is the only side that can see them. */

  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    warmup: (payload) => ipcRenderer.invoke('ai:warmup', payload),
    transcribe: (payload) => ipcRenderer.invoke('ai:transcribe', payload),
    dispose: (payload) => ipcRenderer.invoke('ai:dispose', payload),
    setEngine: (engine) => ipcRenderer.invoke('ai:setEngine', engine),
    setLocalModel: (model) => ipcRenderer.invoke('ai:setLocalModel', model),
    /* Parakeet is 640 MB of its own, so downloading it is a button, not a
       side effect of choosing it. Progress is read from ai.status(). */
    downloadParakeet: () => ipcRenderer.invoke('ai:downloadParakeet'),
    /** Stops a 640 MB fetch (or its unpack) where it is, and leaves nothing
        half unpacked for the recogniser to open. */
    cancelParakeetDownload: () => ipcRenderer.invoke('ai:cancelParakeetDownload'),
  },

  ndi: {
    start: (payload) => ipcRenderer.invoke('ndi:start', payload),
    stop: () => ipcRenderer.invoke('ndi:stop'),
    status: () => ipcRenderer.invoke('ndi:status'),
    startFeed: (feed) => ipcRenderer.invoke('ndi:startFeed', feed),
    stopFeed: (feedId) => ipcRenderer.invoke('ndi:stopFeed', feedId),
    saveFeeds: (feeds) => ipcRenderer.invoke('ndi:saveFeeds', feeds),
    getFeeds: () => ipcRenderer.invoke('ndi:getFeeds'),
    setSuppressBranding: (suppress) => ipcRenderer.invoke('ndi:setSuppressBranding', suppress),
  },

  session: {
    start: (payload) => ipcRenderer.invoke('session:start', payload),
    rename: (payload) => ipcRenderer.invoke('session:rename', payload),
    armEnd: (payload) => ipcRenderer.invoke('session:armEnd', payload),
    onEndArm: (cb) => {
      const handler = (_event, payload) => cb(payload);
      ipcRenderer.on('session:end-arm', handler);
      return () => ipcRenderer.removeListener('session:end-arm', handler);
    },
    end: () => ipcRenderer.invoke('session:end'),
    addEntry: (payload) => ipcRenderer.invoke('session:addEntry', payload),
    list: () => ipcRenderer.invoke('session:list'),
    get: (id) => ipcRenderer.invoke('session:get', id),
    export: (payload) => ipcRenderer.invoke('session:export', payload),
    status: () => ipcRenderer.invoke('session:status'),
    /* A service started, ended, was renamed, or the end-arm changed — in
       another window, from the phone, or from a popped-out History. */
    onChanged: (cb) => {
      const handler = (_event, payload) => cb(payload);
      ipcRenderer.on('session:changed', handler);
      return () => ipcRenderer.removeListener('session:changed', handler);
    },
  },

  song: {
    importFile: (payload) => ipcRenderer.invoke('song:importFile', payload),
    importText: (payload) => ipcRenderer.invoke('song:importText', payload),
    arrangeText: (payload) => ipcRenderer.invoke('song:arrangeText', payload),
    searchOnline: (payload) => ipcRenderer.invoke('song:searchOnline', payload),
    pick: () => ipcRenderer.invoke('song:pick'),
  },

  store: {
    load: () => ipcRenderer.invoke('store:load'),
    save: (value) => ipcRenderer.invoke('store:save', { value }),
    clear: () => ipcRenderer.invoke('store:clear'),
    broadcast: (snapshot) => ipcRenderer.send('store:broadcast', snapshot),
    requestSync: () => ipcRenderer.send('store:requestSync'),
    onRemote: (cb) => {
      const handler = (_, snapshot) => cb(snapshot);
      ipcRenderer.on('store:remote', handler);
      return () => ipcRenderer.removeListener('store:remote', handler);
    },
    onSyncRequest: (cb) => {
      const handler = () => cb();
      ipcRenderer.on('store:syncRequest', handler);
      return () => ipcRenderer.removeListener('store:syncRequest', handler);
    },
  },

  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    clearSecret: (key) => ipcRenderer.invoke('settings:clearSecret', { key }),
    onUpdated: (cb) => {
      const handler = (_, settings) => cb(settings);
      ipcRenderer.on('settings:updated', handler);
      return () => ipcRenderer.removeListener('settings:updated', handler);
    },
  },

  stt: {
    start: (payload) => ipcRenderer.invoke('stt:start', payload || {}),
    stop: () => ipcRenderer.invoke('stt:stop'),
    status: () => ipcRenderer.invoke('stt:status'),
    sendAudio: (chunk) => ipcRenderer.send('stt:audio', chunk),
    onEvent: (cb) => {
      const handler = (_, event) => cb(event);
      ipcRenderer.on('stt:event', handler);
      return () => ipcRenderer.removeListener('stt:event', handler);
    },
  },

  obs: {
    connect: (payload) => ipcRenderer.invoke('obs:connect', payload || {}),
    disconnect: () => ipcRenderer.invoke('obs:disconnect'),
    status: () => ipcRenderer.invoke('obs:status'),
    setScene: (sceneName) => ipcRenderer.invoke('obs:setScene', { sceneName }),
    toggleStream: () => ipcRenderer.invoke('obs:toggleStream'),
    toggleRecord: () => ipcRenderer.invoke('obs:toggleRecord'),
    refresh: () => ipcRenderer.invoke('obs:refresh'),
    onEvent: (cb) => {
      const handler = (_, event) => cb(event);
      ipcRenderer.on('obs:event', handler);
      return () => ipcRenderer.removeListener('obs:event', handler);
    },
  },

  /* Notes from the media team's phones, and the desk's answers. Nothing here
     projects anything: a message becomes a slide only when the operator says
     so. */
  crew: {
    list: () => ipcRenderer.invoke('crew:list'),
    send: (payload) => ipcRenderer.invoke('crew:send', payload),
    edit: (id, text) => ipcRenderer.invoke('crew:edit', { id, text }),
    remove: (id) => ipcRenderer.invoke('crew:remove', { id }),
    /** Keep a voice note on disk, wherever the operator picks. */
    saveAttachment: (id, name) => ipcRenderer.invoke('crew:saveAttachment', { id, name }),
    clear: () => ipcRenderer.invoke('crew:clear'),
    /** The phones the desk has paired, connected or not, and when the code
        on screen stops pairing. */
    paired: () => ipcRenderer.invoke('crew:paired'),
    /** A fresh barcode, and with it a fresh invite; the phones already paired
        keep the credentials they hold. */
    newInvite: () => ipcRenderer.invoke('crew:newInvite'),
    revokeDevice: (key) => ipcRenderer.invoke('crew:revokeDevice', { key }),
    /** Every phone at once, and a barcode that pairs nothing until a new
        invite is asked for. */
    lock: () => ipcRenderer.invoke('crew:lock'),
    /** The whole inbox and the connected devices, whenever either changes. */
    onChanged: (cb) => {
      const handler = (_, payload) => cb(payload);
      ipcRenderer.on('crew:changed', handler);
      return () => ipcRenderer.removeListener('crew:changed', handler);
    },
    /** The paired list, whenever a phone pairs, connects, drops or is
        revoked — so the dock counts what is actually there. */
    onPairedChanged: (cb) => {
      const handler = (_, payload) => cb(payload);
      ipcRenderer.on('crew:paired-changed', handler);
      return () => ipcRenderer.removeListener('crew:paired-changed', handler);
    },
    /** One message from a phone, for the desk's notice. */
    onMessage: (cb) => {
      const handler = (_, message) => cb(message);
      ipcRenderer.on('crew:message', handler);
      return () => ipcRenderer.removeListener('crew:message', handler);
    },
  },

  media: {
    list: () => ipcRenderer.invoke('media:list'),
    pick: (folderId) => ipcRenderer.invoke('media:pick', { folderId }),
    pickSingleFile: (options) => ipcRenderer.invoke('media:pickSingleFile', options),
    import: (paths, folderId) => ipcRenderer.invoke('media:import', { paths, folderId }),
    /* The library's bins. A folder is a label on entries, not a directory: the
       library never moves the operator's files. */
    createFolder: (name) => ipcRenderer.invoke('media:folders:create', { name }),
    renameFolder: (id, name) => ipcRenderer.invoke('media:folders:rename', { id, name }),
    removeFolder: (id) => ipcRenderer.invoke('media:folders:remove', { id }),
    move: (id, folderId) => ipcRenderer.invoke('media:move', { id, folderId }),
    importOptimized: (filePath) => ipcRenderer.invoke('media:importOptimized', { path: filePath }),
    remove: (id) => ipcRenderer.invoke('media:remove', { id }),
    rename: (id, name) => ipcRenderer.invoke('media:rename', { id, name }),
    /* Relink points an entry at the file's new home. `relink` takes a known
       path; `pickRelink` opens a chooser on the last known folder first. */
    relink: (id, path) => ipcRenderer.invoke('media:relink', { id, path }),
    pickRelink: (id, currentPath, name) => ipcRenderer.invoke('media:pickRelink', { id, currentPath, name }),
    reveal: (path) => ipcRenderer.invoke('media:reveal', { path }),
    baseUrl: () => ipcRenderer.invoke('media:baseUrl'),
    // Electron 32+ removed File.path; webUtils is the sanctioned replacement and must
    // be called here in the preload, with the real File object.
    pathForFile: (file) => {
      try { return webUtils.getPathForFile(file); } catch { return ''; }
    },
  },

  lut: {
    parseFile: (filePath) => ipcRenderer.invoke('lut:parseFile', filePath),
  },

  deck: {
    // Reads a .pptx back from disk so the editor can reopen an imported deck.
    // Only the path is persisted; the package itself never enters app state.
    read: (filePath) => ipcRenderer.invoke('deck:read', { filePath }),
    pick: () => ipcRenderer.invoke('deck:pick'),
    // Electron 32+ removed File.path; webUtils must be called here, in the
    // preload, with the real File object.
    pathForFile: (file) => {
      try { return webUtils.getPathForFile(file); } catch { return ''; }
    },
  },

  dock: {
    /**
     * Fire-and-forget: push the current set of open dock ids so the native
     * menu can update its checkmarks. Called on every dockview layout change.
     */
    syncMenu: (openIds) => ipcRenderer.send('dock:syncMenu', openIds),

    /**
     * Subscribe to native-menu toggle events. The main process sends the dock
     * id that was clicked. Returns an unsubscribe function.
     */
    onToggle: (cb) => {
      const handler = (_, id) => cb(id);
      ipcRenderer.on('dock:toggle', handler);
      return () => ipcRenderer.removeListener('dock:toggle', handler);
    },

    /**
     * Subscribe to the native-menu "Reset Layout" item. Returns an unsubscribe
     * function.
     */
    onResetLayout: (cb) => {
      const handler = () => cb();
      ipcRenderer.on('dock:resetLayout', handler);
      return () => ipcRenderer.removeListener('dock:resetLayout', handler);
    },
    popOut: (id) => ipcRenderer.invoke('dock:popOut', { id }),
    closePopout: (id) => ipcRenderer.invoke('dock:closePopout', { id }),
    /** Close the popout and close the panel too, instead of docking it back. */
    discardPopout: (id) => ipcRenderer.invoke('dock:discardPopout', { id }),
    /* A panel in a window of its own has no dockview of its own, so a button
       in it that opens another dock (Crew's "To Announce", Transcript's "Open
       Live Scripture") has to ask the operator window to do it. */
    reveal: (id) => {
      if (id) ipcRenderer.send('dock:reveal', String(id));
    },
    onReveal: (cb) => {
      const handler = (_, id) => cb(id);
      ipcRenderer.on('dock:reveal-request', handler);
      return () => ipcRenderer.removeListener('dock:reveal-request', handler);
    },
    focusPopout: (id) => ipcRenderer.invoke('dock:focusPopout', { id }),
    listPopouts: () => ipcRenderer.invoke('dock:listPopouts'),
    /* bsp:sync-song is a window event as well, so a Queue or Songs dock in a
       window of its own could not move the panel in another. Same hop as the
       Bible's — see utils/song-sync.ts and hooks/useSongSyncBridge.ts. */
    relaySongSync: (detail) => {
      if (detail && (detail.songId || detail.songTitle || detail.text)) {
        ipcRenderer.send('song:sync', detail);
      }
    },
    onSongSync: (cb) => {
      const handler = (_event, detail) => cb(detail);
      ipcRenderer.on('song:sync-remote', handler);
      return () => ipcRenderer.removeListener('song:sync-remote', handler);
    },
    /* bsp:sync-message has the same boundary: a Queue row or a crew message
       loads text into Announce, which can be in a window of its own. */
    relayMessageSync: (detail) => {
      if (detail && (detail.text || detail.title)) {
        ipcRenderer.send('message:sync', detail);
      }
    },
    onMessageSync: (cb) => {
      const handler = (_event, detail) => cb(detail);
      ipcRenderer.on('message:sync-remote', handler);
      return () => ipcRenderer.removeListener('message:sync-remote', handler);
    },
    onPopoutsChanged: (cb) => {
      const handler = (_, ids, closed) => cb(ids, closed);
      ipcRenderer.on('dock:popouts', handler);
      return () => ipcRenderer.removeListener('dock:popouts', handler);
    },
  },

  /** Keep the native app menu in the same UI locale as the renderer. */
  i18n: {
    setLocale: (locale) => ipcRenderer.send('ui:setLocale', locale),
  },

  /* Named dock arrangements. The renderer owns the layout trees and the file
     format; this side only carries the menu's view of the list, the menu's
     commands back, and the two operations that need a native file dialog. */
  workspace: {
    /** Push the list and the active id so the Workspace menu can be rebuilt. */
    sync: (payload) => ipcRenderer.send('workspace:sync', payload),
    /** Subscribe to Workspace menu clicks. Returns an unsubscribe function. */
    onCommand: (cb) => {
      const handler = (_, payload) => cb(payload);
      ipcRenderer.on('workspace:command', handler);
      return () => ipcRenderer.removeListener('workspace:command', handler);
    },
    exportFile: (payload) => ipcRenderer.invoke('workspace:export', payload),
    importFile: () => ipcRenderer.invoke('workspace:import'),
  },

  /* A monitor unplugged under the projector or the stage screen, and the output
     returning with it. Reported so the desk hears about it as a notice rather
     than from a dark projector. */
  outputs: {
    onNotice: (cb) => {
      const handler = (_, notice) => cb(notice);
      ipcRenderer.on('output:notice', handler);
      return () => ipcRenderer.removeListener('output:notice', handler);
    },
  },

  openStageDisplay: (target) => ipcRenderer.invoke('stage-display:open', target),
  closeStageDisplay: () => ipcRenderer.invoke('stage-display:close'),
  openStageDesigner: () => ipcRenderer.invoke('stage-designer:open'),

  /* The stage screen can also be closed from its own title bar, so the panel
     asks once on mount and then listens rather than assuming its own toggle
     is the only thing that ever changes the answer. */
  isStageDisplayOpen: () => ipcRenderer.invoke('stage-display:isOpen'),
  onStageDisplayState: (cb) => {
    const handler = (_, payload) => cb(!!payload?.open);
    ipcRenderer.on('stage-display:state', handler);
    return () => ipcRenderer.removeListener('stage-display:state', handler);
  },

  /* The designer tells the main process when it holds unsaved work, because
     only the main process can stop a window closing long enough to ask. */
  stageDesigner: {
    setDirty: (dirty) => ipcRenderer.send('stage-designer:dirty', !!dirty),
    close: () => ipcRenderer.invoke('stage-designer:close'),
  },
  /* Blackout is toggled in three places — the BLACK button, Cmd+Shift+B, and
     POST /api/display/blackout — and the renderer's store is the one authority
     on it, because the renderer is what pushes display state outward. The
     other two therefore ask the renderer rather than writing the main
     process's copy, which the next state push would have overwritten. */
  onBlackoutToggle: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('shortcut:blackout', handler);
    return () => ipcRenderer.removeListener('shortcut:blackout', handler);
  },
  getDisplayUrl: () => ipcRenderer.invoke('get:displayUrl'),
  onDisplayMessage: (cb) => {
    const handler = (_, msg) => cb(msg);
    ipcRenderer.on('display:message', handler);
    return () => ipcRenderer.removeListener('display:message', handler);
  },
  sendDisplayMessage: (msg) => { ipcRenderer.send('display:message', msg); },
  lexicon: {
    lookup: (query) => ipcRenderer.invoke('lexicon:lookup', query),
    detect: (text) => ipcRenderer.invoke('lexicon:detect', text),
    annotate: (text, book) => ipcRenderer.invoke('lexicon:annotate', { text, book }),
    /* The phone's Strong's questions arrive here because the word table this
       window tags with is the only one that should be answering them. */
    onRemoteRequest: (cb) => {
      const handler = (_, request) => cb(request);
      ipcRenderer.on('lexicon:remote-request', handler);
      return () => ipcRenderer.removeListener('lexicon:remote-request', handler);
    },
    replyRemoteRequest: (id, value) => ipcRenderer.send('lexicon:remote-reply', { id, value }),
  },
  feedback: {
    send: (payload) => ipcRenderer.invoke('feedback:send', payload),
  },
  updates: {
    check: () => ipcRenderer.invoke('app:checkForUpdates'),
    download: () => ipcRenderer.invoke('app:downloadUpdate'),
    install: () => ipcRenderer.invoke('app:installUpdate'),
    /* Progress arrives as events rather than one long promise, so the dialog
       can move while the bytes do. */
    onStatus: (cb) => {
      const handler = (_, status) => cb(status);
      ipcRenderer.on('app:updateStatus', handler);
      return () => ipcRenderer.removeListener('app:updateStatus', handler);
    },
  },
  recordings: {
    getDir: () => ipcRenderer.invoke('recordings:get-dir'),
    chooseDir: () => ipcRenderer.invoke('recordings:choose-dir'),
    openFolder: (dir) => ipcRenderer.invoke('recordings:open-folder', dir),
    startVideo: (cfg) => ipcRenderer.invoke('recordings:start-video', cfg),
    stopVideo: () => ipcRenderer.invoke('recordings:stop-video'),
    startAudio: (cfg) => ipcRenderer.invoke('recordings:start-audio', cfg),
    stopAudio: () => ipcRenderer.invoke('recordings:stop-audio'),
  },
  desktop: {
    getSources: (opts) => ipcRenderer.invoke('desktop:get-sources', opts),
  },
  dialog: {
    openMediaFile: (filters) => ipcRenderer.invoke('dialog:open-media-file', filters),
  },
  fonts: {
    getSystemFonts: () => ipcRenderer.invoke('fonts:getSystemFonts'),
  },
});
