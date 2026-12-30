// Tern main process: window, sessions, internal pages, shortcuts, downloads, permissions.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const {
  app, BrowserWindow, session, protocol, ipcMain, Menu, clipboard, dialog, shell, webContents,
} = require('electron');
const store = require('./store');
const protection = require('./protection');

const PAGES = path.join(__dirname, 'pages');
const TOKEN = crypto.randomBytes(16).toString('hex'); // guards internal-page actions
const THEME_BARS = {
  fog: { color: '#E5E9EE', symbolColor: '#1C2128' },
  night: { color: '#1D1E21', symbolColor: '#E7E8EA' },
  dune: { color: '#ECE4D7', symbolColor: '#2B241C' },
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'tern', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

// Present as plain Chrome so sites don't serve degraded pages to "Electron".
app.userAgentFallback = app.userAgentFallback
  .replace(/\s?Electron\/\S+/, '')
  .replace(new RegExp(`\\s?${app.getName()}\\/\\S+`, 'i'), '');

let win = null;
const sessions = [];
const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };

// ---------- internal pages (tern://) ----------
function topSites(limit = 8) {
  return [...store.get('history')]
    .filter((h) => /^https?:/.test(h.url))
    .sort((a, b) => b.visits - a.visits || b.last - a.last)
    .slice(0, limit)
    .map(({ url, title }) => ({ url, title }));
}

async function ternHandler(req) {
  const url = new URL(req.url);
  // The API lives on every internal page's own origin (tern://<page>/api/...), so pages can
  // read it same-origin while websites can't (no CORS headers are sent).
  if (url.pathname.startsWith('/api/')) {
    url.pathname = url.pathname.slice(4);
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/state') {
      const s = store.get('settings');
      return json({
        stats: store.get('stats'),
        searchEngine: s.searchEngine,
        theme: s.theme,
        accent: s.accent,
        topSites: topSites(),
        tunnel: protection.getTunnelState(),
        shields: { ads: s.blockAds, malware: s.blockMalware, https: s.httpsOnly },
        threatHosts: protection.threatCount(),
      });
    }
    if (url.searchParams.get('token') !== TOKEN) return json({ error: 'forbidden' }, 403);
    if (url.pathname === '/allow-threat') {
      const host = url.searchParams.get('host') || '';
      protection.allowThreatHost(host);
      return json({ ok: true });
    }
    return json({ error: 'not found' }, 404);
  }
  const name = url.hostname.replace(/[^a-z-]/g, '');
  const asset = url.pathname.replace(/^\/+/, '');
  let file = asset && /^[a-z-]+\.(css|js|svg)$/.test(asset) ? path.join(PAGES, asset) : path.join(PAGES, name + '.html');
  if (!fs.existsSync(file)) file = path.join(PAGES, 'newtab.html');
  const ext = path.extname(file);
  const type = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' }[ext];
  let body = fs.readFileSync(file, 'utf8');
  if (ext === '.html') body = body.replaceAll('{{TOKEN}}', TOKEN);
  return new Response(body, { headers: { 'content-type': type + '; charset=utf-8' } });
}

// ---------- shortcuts (handled here so they work inside web pages too) ----------
const SHORTCUTS = [
  ['palette', 'ctrl+k'], ['newTab', 'ctrl+t'], ['closeTab', 'ctrl+w'], ['reopenTab', 'ctrl+shift+t'],
  ['address', 'ctrl+l'], ['nextTab', 'ctrl+tab'], ['prevTab', 'ctrl+shift+tab'],
  ['reload', 'ctrl+r'], ['reload', 'f5'], ['hardReload', 'ctrl+shift+r'],
  ['sidebar', 'ctrl+b'], ['find', 'ctrl+f'], ['back', 'alt+arrowleft'], ['forward', 'alt+arrowright'],
  ['zoomIn', 'ctrl+='], ['zoomIn', 'ctrl++'], ['zoomOut', 'ctrl+-'], ['zoomReset', 'ctrl+0'],
  ['print', 'ctrl+p'], ['split', 'ctrl+\\'], ['focusMode', 'ctrl+shift+f'], ['bookmark', 'ctrl+d'],
  ['privateTab', 'ctrl+shift+n'], ['settings', 'ctrl+,'], ['devtools', 'f12'], ['fullscreen', 'f11'],
  ['shields', 'ctrl+shift+s'], ['downloads', 'ctrl+j'], ['history', 'ctrl+h'],
  ...Array.from({ length: 9 }, (_, i) => [`tab${i + 1}`, `ctrl+${i + 1}`]),
];

function comboOf(input) {
  const parts = [];
  if (input.control || input.meta) parts.push('ctrl');
  if (input.alt) parts.push('alt');
  if (input.shift && !(input.key === '+' )) parts.push('shift');
  parts.push(input.key.toLowerCase());
  return parts.join('+');
}

function handleShortcut(event, input, source) {
  if (input.type !== 'keyDown') return;
  const combo = comboOf(input);
  const hit = SHORTCUTS.find(([, c]) => c === combo);
  if (!hit) return;
  const [id] = hit;
  if (id === 'fullscreen') { win.setFullScreen(!win.isFullScreen()); event.preventDefault(); return; }
  if (id === 'devtools' && source) { source.toggleDevTools(); event.preventDefault(); return; }
  event.preventDefault();
  send('shortcut', id);
}

// ---------- web page contents ----------
function wireGuest(contents) {
  const tunnelOn = store.get('settings').tunnel.enabled;
  contents.setWebRTCIPHandlingPolicy(tunnelOn ? 'disable_non_proxied_udp' : 'default_public_interface_only');

  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (/^(https?|tern):/.test(url)) send('open-tab', { url, background: disposition === 'background-tab', openerId: contents.id });
    return { action: 'deny' };
  });

  contents.on('before-input-event', (e, input) => handleShortcut(e, input, contents));

  // Web pages may not open internal pages; only Tern itself can.
  contents.on('will-navigate', (e, url) => {
    if (url.startsWith('tern:') && !contents.getURL().startsWith('tern:')) e.preventDefault();
    if (/^(file|javascript|chrome):/i.test(url)) e.preventDefault();
  });

  contents.on('context-menu', (_e, p) => {
    const items = [];
    if (p.linkURL) {
      items.push(
        { label: 'Open link in new tab', click: () => send('open-tab', { url: p.linkURL, background: true }) },
        { label: 'Open link in split view', click: () => send('open-split', { url: p.linkURL }) },
        { label: 'Open link in private tab', click: () => send('open-tab', { url: p.linkURL, private: true }) },
        { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) },
        { type: 'separator' },
      );
    }
    if (p.hasImageContents && p.srcURL) {
      items.push(
        { label: 'Open image in new tab', click: () => send('open-tab', { url: p.srcURL }) },
        { label: 'Save image', click: () => contents.downloadURL(p.srcURL) },
        { label: 'Copy image', click: () => contents.copyImageAt(p.x, p.y) },
        { type: 'separator' },
      );
    }
    if (p.selectionText) {
      const q = p.selectionText.trim().slice(0, 200);
      items.push(
        { role: 'copy' },
        { label: `Search for “${q.length > 30 ? q.slice(0, 30) + '…' : q}”`, click: () => send('search', q) },
        { type: 'separator' },
      );
    }
    if (p.isEditable) items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
    items.push(
      { label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
      { label: 'Forward', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
      { label: 'Reload', click: () => contents.reload() },
      { type: 'separator' },
      { label: 'Inspect', click: () => contents.inspectElement(p.x, p.y) },
    );
    Menu.buildFromTemplate(items).popup({ window: win });
  });
}

app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() === 'webview') wireGuest(contents);
});

// ---------- downloads ----------
const RISKY_EXT = /\.(exe|msi|msix|bat|cmd|com|scr|pif|ps1|vbs|vbe|js|jse|wsf|hta|jar|lnk|reg|cpl|dll|apk|dmg|pkg|iso|img)$/i;
let downloadSeq = 0;

function uniquePath(dir, name) {
  const { name: base, ext } = path.parse(name);
  let p = path.join(dir, name);
  for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

function onDownload(_e, item) {
  const id = ++downloadSeq;
  const name = item.getFilename();
  const source = item.getURL();
  let host = '';
  try { host = new URL(source).hostname; } catch {}
  const report = (state, extra = {}) => send('download', {
    id, name, state, url: source, path: item.getSavePath(),
    received: item.getReceivedBytes(), total: item.getTotalBytes(), ...extra,
  });

  if (host && protection.threatFor(host)) {
    item.cancel();
    report('blocked', { reason: `${host} is on the malware list.` });
    return;
  }
  item.setSavePath(uniquePath(app.getPath('downloads'), name));

  const s = store.get('settings');
  const insecure = source.startsWith('http:');
  if (s.downloadGuard && (RISKY_EXT.test(name) || insecure)) {
    item.pause();
    const why = [];
    if (RISKY_EXT.test(name)) why.push('This type of file can run programs on your computer.');
    if (insecure) why.push('It is being downloaded over an unencrypted connection and could have been tampered with.');
    dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Cancel download', 'Keep file'],
      defaultId: 0, cancelId: 0,
      title: 'Check this download',
      message: `Keep “${name}”?`,
      detail: `${why.join(' ')}\n\nFrom: ${host || source}\nOnly keep it if you trust where it came from.`,
    }).then(({ response }) => {
      if (response === 1) item.resume();
      else { item.cancel(); report('cancelled'); }
    });
  }

  report('progressing');
  item.on('updated', (_ev, state) => report(state === 'interrupted' ? 'interrupted' : 'progressing'));
  item.once('done', (_ev, state) => {
    if (state !== 'completed') return report(state);
    const hash = crypto.createHash('sha256');
    fs.createReadStream(item.getSavePath())
      .on('data', (d) => hash.update(d))
      .on('end', () => report('completed', { sha256: hash.digest('hex') }))
      .on('error', () => report('completed'));
  });
}

// ---------- permissions ----------
const ALWAYS_ALLOW = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock']);
const ASKABLE = {
  media: 'use your camera or microphone', geolocation: 'know your location', notifications: 'show notifications',
  'clipboard-read': 'read your clipboard', 'display-capture': 'share your screen', midi: 'use MIDI devices',
  midiSysex: 'control MIDI devices', openExternal: 'open an app on your computer', 'idle-detection': 'detect when you are idle',
};

function onPermissionRequest(_wc, permission, callback, details) {
  if (ALWAYS_ALLOW.has(permission)) return callback(true);
  if (!ASKABLE[permission]) return callback(false);
  let origin = 'This site';
  try { origin = new URL(details.requestingUrl).origin; } catch {}
  const perms = store.get('permissions');
  const saved = perms[origin] && perms[origin][permission];
  if (typeof saved === 'boolean') return callback(saved);
  dialog.showMessageBox(win, {
    type: 'question', buttons: ['Block', 'Allow'], defaultId: 0, cancelId: 0,
    title: 'Permission request', message: `${origin} wants to ${ASKABLE[permission]}.`,
    checkboxLabel: 'Remember for this site', checkboxChecked: true,
  }).then(({ response, checkboxChecked }) => {
    const allow = response === 1;
    if (checkboxChecked) { perms[origin] = { ...perms[origin], [permission]: allow }; store.save(); }
    callback(allow);
  });
}

// ---------- session setup ----------
function setupSession(ses) {
  ses.protocol.handle('tern', ternHandler);
  ses.setPermissionRequestHandler(onPermissionRequest);
  ses.on('will-download', onDownload);
  protection.protectSession(ses);
  sessions.push(ses);
  return ses;
}

function createWindow() {
  const s = store.get('settings');
  const bar = THEME_BARS[s.theme] || THEME_BARS.fog;
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 640, minHeight: 420,
    backgroundColor: bar.color,
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...bar, height: 40 },
    icon: path.join(__dirname, 'shell', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      webviewTag: true,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('before-input-event', (e, input) => handleShortcut(e, input, null));
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    if (!['persist:tern', 'tern-private'].includes(params.partition)) params.partition = 'persist:tern';
    if (params.src && !/^(https?|tern|about):/.test(params.src)) e.preventDefault();
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('enter-full-screen', () => send('fullscreen', true));
  win.on('leave-full-screen', () => send('fullscreen', false));
  win.loadFile(path.join(__dirname, 'shell', 'index.html'));
}

// ---------- IPC from the shell ----------
const WRITABLE = new Set(['settings', 'workspaces', 'activeWorkspace', 'session', 'bookmarks', 'history', 'permissions']);

function registerIpc() {
  const fromShell = (e) => win && e.sender === win.webContents;
  const handle = (ch, fn) => ipcMain.handle(ch, (e, ...a) => (fromShell(e) ? fn(...a) : null));

  handle('store:all', () => store.get());
  handle('store:set', async (key, value) => {
    if (!WRITABLE.has(key)) return false;
    const before = key === 'settings' ? JSON.stringify(store.get('settings').tunnel) : null;
    store.set(key, value);
    if (key === 'settings') {
      const bar = THEME_BARS[value.theme] || THEME_BARS.fog;
      win.setTitleBarOverlay({ ...bar, height: 40 });
      win.setBackgroundColor(bar.color);
      if (before !== JSON.stringify(value.tunnel)) applyTunnel();
    }
    return true;
  });
  handle('tunnel:apply', () => applyTunnel());
  handle('tunnel:state', () => protection.getTunnelState());
  handle('https:allow', (host) => {
    const list = store.get('httpsExceptions');
    if (!list.includes(host)) { list.push(host); store.save(); }
    return true;
  });
  handle('https:wasUpgraded', (host) => protection.wasUpgraded(host));
  handle('data:clear', async (what) => {
    for (const ses of sessions) {
      if (what.cache) await ses.clearCache();
      if (what.cookies) await ses.clearStorageData();
    }
    if (what.history) store.set('history', []);
    return true;
  });
  handle('shields:info', () => ({ blocker: protection.blockerReady(), threatHosts: protection.threatCount() }));
  handle('download:open', (p) => shell.openPath(p));
  handle('download:show', (p) => shell.showItemInFolder(p));
  handle('guest:devtools', (id) => webContents.fromId(id)?.toggleDevTools());
  handle('guest:print', (id) => webContents.fromId(id)?.print());
  handle('app:version', () => app.getVersion());
}

async function applyTunnel() {
  const on = store.get('settings').tunnel.enabled;
  for (const wc of webContents.getAllWebContents()) {
    if (wc.getType() === 'webview') wc.setWebRTCIPHandlingPolicy(on ? 'disable_non_proxied_udp' : 'default_public_interface_only');
  }
  return protection.applyTunnel(sessions);
}

app.whenReady().then(async () => {
  store.load();
  protection.setEventSink((type, payload) => send('shield-event', { type, ...payload }));
  setupSession(session.fromPartition('persist:tern'));
  setupSession(session.fromPartition('tern-private'));
  registerIpc();
  Menu.setApplicationMenu(null);
  // Kill switch applies before any page loads.
  if (store.get('settings').tunnel.enabled) await applyTunnel();
  createWindow();
  protection.initBlocker();
  protection.loadThreatFeeds();
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('before-quit', () => store.flush());
app.on('window-all-closed', () => app.quit());
