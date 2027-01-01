// Tern main process: window, sessions, internal pages, shortcuts, downloads, permissions.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const {
  app, BrowserWindow, session, protocol, ipcMain, Menu, clipboard, dialog, shell, webContents, nativeTheme, nativeImage, net,
} = require('electron');
const store = require('./store');
const protection = require('./protection');
const passwords = require('./passwords');
const QRCode = require('qrcode');
const extensions = require('./extensions');

const PAGES = path.join(__dirname, 'pages');
const TOKEN = crypto.randomBytes(16).toString('hex'); // guards internal-page actions
const IS_MAC = process.platform === 'darwin';
const THEME_BARS = {
  arctic: { color: '#FFFFFF', symbolColor: '#15181D' },
  upwraps: { color: '#000000', symbolColor: '#FFFFFF' },
  fog: { color: '#E8EBEF', symbolColor: '#1A1D22' },
  night: { color: '#1C1D21', symbolColor: '#E8E9EC' },
  midnight: { color: '#0B0B0D', symbolColor: '#E8E9EC' },
  dune: { color: '#EEE7DC', symbolColor: '#2B241C' },
};
const resolveTheme = (t) => (t === 'auto' ? (nativeTheme.shouldUseDarkColors ? 'night' : 'arctic') : t);
const barFor = (t) => THEME_BARS[resolveTheme(t)] || THEME_BARS.arctic;
const PARTITION_RE = /^(persist:tern|tern-private|persist:ws-[a-z0-9]{1,24})$/;
let peekOpen = false;

protocol.registerSchemesAsPrivileged([
  { scheme: 'tern', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

// Present as plain Chrome so sites don't serve degraded pages to "Electron".
app.userAgentFallback = app.userAgentFallback
  .replace(/\s?Electron\/\S+/, '')
  .replace(new RegExp(`\\s?${app.getName()}\\/\\S+`, 'i'), '');

let win = null;            // the window that last had focus
let primaryWin = null;     // the window whose tabs are saved as the session
const windows = new Set();
const sessions = [];
const alive = (w) => w && !w.isDestroyed();
// The window that shows a web contents (a tab's guest or a shell itself).
function winOf(wc) {
  if (!wc || wc.isDestroyed?.()) return null;
  const w = BrowserWindow.fromWebContents(wc.hostWebContents || wc);
  return windows.has(w) ? w : null;
}
// Send to the window that owns `target` (a window or web contents), else the focused one.
const send = (channel, payload, target) => {
  const w = target instanceof BrowserWindow ? target : (winOf(target) || win);
  if (alive(w)) w.webContents.send(channel, payload);
};
const broadcast = (channel, payload, except) => {
  for (const w of windows) if (alive(w) && w.webContents !== except) w.webContents.send(channel, payload);
};

// ---------- internal pages (tern://) ----------
function topSites(limit = 8) {
  const hidden = new Set(store.get('hiddenSites') || []);
  return [...store.get('history')]
    .filter((h) => /^https?:/.test(h.url) && !hidden.has(h.url))
    .sort((a, b) => b.visits - a.visits || b.last - a.last)
    .slice(0, limit)
    .map(({ url, title, favicon }) => ({ url, title, favicon: /^https:/.test(favicon || '') ? favicon : null }));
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
        customSearch: /^https:\/\/[^\s]+%s/.test(s.customSearch || '') ? s.customSearch : '',
        theme: resolveTheme(s.theme),
        accent: s.accent,
        clock: s.ntClock !== false,
        topSites: topSites(),
        tunnel: protection.getTunnelState(),
        shields: { ads: s.blockAds, malware: s.blockMalware, https: s.httpsOnly },
        threatHosts: protection.threatCount(),
      });
    }
    if (url.searchParams.get('token') !== TOKEN) return json({ error: 'forbidden' }, 403);
    if (url.pathname === '/hide-site') {
      const u = url.searchParams.get('url') || '';
      if (/^https?:/.test(u)) store.set('hiddenSites', [...new Set([...(store.get('hiddenSites') || []), u])].slice(-200));
      return json({ ok: true });
    }
    if (url.pathname === '/allow-threat') {
      const host = url.searchParams.get('host') || '';
      protection.allowThreatHost(host);
      return json({ ok: true });
    }
    return json({ error: 'not found' }, 404);
  }
  const name = url.hostname.replace(/[^a-z-]/g, '');
  const asset = url.pathname.replace(/^\/+/, '');
  if (/^[a-z0-9-]+\.woff2$/.test(asset) && fs.existsSync(path.join(PAGES, asset))) {
    return new Response(fs.readFileSync(path.join(PAGES, asset)), { headers: { 'content-type': 'font/woff2' } });
  }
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
  ['savePage', 'ctrl+s'], ['viewSource', 'ctrl+u'], ['mute', 'ctrl+m'], ['bookmarks', 'ctrl+shift+b'],
  ['clearData', 'ctrl+shift+delete'], ['reader', 'ctrl+alt+r'], ['reader', 'f9'], ['copyUrl', 'ctrl+shift+c'],
  ['screenshot', 'ctrl+shift+e'], ['newWindow', 'ctrl+n'], ['privateWindow', 'ctrl+shift+p'], ['nextWorkspace', 'ctrl+alt+arrowright'], ['prevWorkspace', 'ctrl+alt+arrowleft'],
  ['notes', 'ctrl+alt+n'], ['share', 'ctrl+alt+s'], ['readLater', 'ctrl+alt+l'], ['readLaterClose', 'ctrl+alt+shift+l'], ['readingList', 'ctrl+alt+shift+r'],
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

// The user's own keys replace every default key for that command.
let recordingKeys = false;
function activeShortcuts() {
  const custom = store.get('settings').shortcuts || {};
  const ids = new Set(Object.keys(custom));
  return [...SHORTCUTS.filter(([id]) => !ids.has(id)), ...Object.entries(custom).filter(([, c]) => c)];
}
function handleShortcut(event, input, source, owner) {
  if (input.type !== 'keyDown' || recordingKeys) return;
  const w = owner || winOf(source) || win;
  const combo = comboOf(input);
  if (combo === 'escape' && peekOpen) { event.preventDefault(); send('shortcut', 'closePeek', w); return; }
  const hit = activeShortcuts().find(([, c]) => c === combo);
  if (!hit) return;
  const [id] = hit;
  if (id === 'fullscreen') { if (alive(w)) w.setFullScreen(!w.isFullScreen()); event.preventDefault(); return; }
  if (id === 'devtools' && source) { source.toggleDevTools(); event.preventDefault(); return; }
  if (id === 'newWindow') { createWindow(); event.preventDefault(); return; }
  if (id === 'privateWindow') { createWindow({ private: true }); event.preventDefault(); return; }
  event.preventDefault();
  send('shortcut', id, w);
}

// ---------- web page contents ----------
function wireGuest(contents) {
  passwords.wire(contents, () => contents.session === session.fromPartition('tern-private'));
  const tunnelOn = store.get('settings').tunnel.enabled;
  contents.setWebRTCIPHandlingPolicy(tunnelOn ? 'disable_non_proxied_udp' : 'default_public_interface_only');

  contents.setWindowOpenHandler(({ url, disposition, features }) => {
    // Shift+click on a link arrives as a new window without features: show it in Peek.
    if (disposition === 'new-window' && !features && /^https?:/.test(url)) { send('peek', { url, openerId: contents.id }, contents); return { action: 'deny' }; }
    if (/^(https?|tern):/.test(url)) send('open-tab', { url, background: disposition === 'background-tab', openerId: contents.id }, contents);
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
    if (p.misspelledWord) {
      for (const w of p.dictionarySuggestions.slice(0, 5)) items.push({ label: w, click: () => contents.replaceMisspelling(w) });
      if (!p.dictionarySuggestions.length) items.push({ label: 'No spelling suggestions', enabled: false });
      items.push({ label: 'Add to dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' });
    }
    if (p.linkURL) {
      items.push(
        { label: 'Open link in new tab', click: () => send('open-tab', { url: p.linkURL, background: true }, contents) },
        { label: 'Open link in new window', click: () => createWindow({ url: p.linkURL }) },
        { label: 'Peek link', click: () => send('peek', { url: p.linkURL, openerId: contents.id }, contents) },
        { label: 'Open link in split view', click: () => send('open-split', { url: p.linkURL }, contents) },
        { label: 'Open link in private tab', click: () => send('open-tab', { url: p.linkURL, private: true }, contents) },
        { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) },
        { label: 'Download linked file', click: () => contents.downloadURL(p.linkURL) },
        { type: 'separator' },
      );
    }
    if (p.hasImageContents && p.srcURL) {
      items.push(
        { label: 'Open image in new tab', click: () => send('open-tab', { url: p.srcURL }, contents) },
        { label: 'Save image', click: () => contents.downloadURL(p.srcURL) },
        { label: 'Copy image', click: () => contents.copyImageAt(p.x, p.y) },
        { label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) },
        { type: 'separator' },
      );
    }
    if (p.selectionText) {
      const q = p.selectionText.trim().slice(0, 200);
      items.push(
        { role: 'copy' },
        { label: `Search for “${q.length > 30 ? q.slice(0, 30) + '…' : q}”`, click: () => send('search', q, contents) },
        { type: 'separator' },
      );
    }
    if (p.mediaType === 'video') {
      items.push(
        { label: 'Picture-in-picture', click: () => contents.executeJavaScript(`(() => { const v = [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth - a.clientWidth)[0]; if (v) (document.pictureInPictureElement ? document.exitPictureInPicture() : v.requestPictureInPicture()); })()`, true).catch(() => {}) },
        { label: p.mediaFlags.isLoop ? 'Stop looping' : 'Loop', click: () => contents.executeJavaScript(`(() => { const v = document.querySelector('video'); if (v) v.loop = !v.loop; })()`, true).catch(() => {}) },
        { type: 'separator' },
      );
    }
    const extItems = extensions.contextItems(contents, p);
    if (extItems.length) items.push(...extItems, { type: 'separator' });
    if (p.isEditable) items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
    items.push(
      { label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
      { label: 'Forward', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
      { label: 'Reload', click: () => contents.reload() },
      { type: 'separator' },
      { label: 'Save page as…', click: () => savePage(contents) },
      { label: 'Print…', click: () => contents.print() },
      { label: 'View page source', click: () => send('open-tab', { url: 'view-source:' + contents.getURL() }, contents) },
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

const downloadItems = new Map();
function onDownload(_e, item, sourceWc) {
  const id = ++downloadSeq;
  downloadItems.set(id, item);
  const name = item.getFilename();
  const source = item.getURL();
  let host = '';
  try { host = new URL(source).hostname; } catch {}
  const report = (state, extra = {}) => send('download', {
    id, name, state, url: source, path: item.getSavePath(),
    received: item.getReceivedBytes(), total: item.getTotalBytes(), ...extra,
  }, sourceWc);

  if (host && protection.threatFor(host)) {
    item.cancel();
    report('blocked', { reason: `${host} is on the malware list.` });
    return;
  }
  if (!store.get('settings').askDownloadPath) item.setSavePath(uniquePath(app.getPath('downloads'), name));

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
  item.on('updated', (_ev, state) => report(state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing'));
  item.once('done', (_ev, state) => {
    if (state !== 'completed') return report(state);
    const hash = crypto.createHash('sha256');
    fs.createReadStream(item.getSavePath())
      .on('data', (d) => hash.update(d))
      .on('end', () => report('completed', { sha256: hash.digest('hex') }))
      .on('error', () => report('completed'));
  });
}

async function savePage(contents) {
  const title = (contents.getTitle() || 'page').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'page';
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('downloads'), title + '.html'),
    filters: [{ name: 'Web page, complete', extensions: ['html'] }],
  });
  if (!canceled && filePath) await contents.savePage(filePath, 'HTMLComplete').catch(() => {});
}

// ---------- bookmarks file format (Netscape HTML, read by every browser) ----------
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
async function exportBookmarks(list) {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'), 'tern-bookmarks.html'),
    filters: [{ name: 'Bookmarks', extensions: ['html'] }],
  });
  if (canceled || !filePath) return false;
  const rows = list.map((b) => `    <DT><A HREF="${esc(b.url)}" ADD_DATE="${Math.floor((b.added || Date.now()) / 1000)}">${esc(b.title || b.url)}</A>`);
  fs.writeFileSync(filePath, `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${rows.join('\n')}\n</DL><p>\n`);
  return true;
}
async function importBookmarks() {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile'], filters: [{ name: 'Bookmarks file', extensions: ['html', 'htm'] }],
  });
  if (canceled || !filePaths[0]) return [];
  const html = fs.readFileSync(filePaths[0], 'utf8');
  const out = [];
  for (const m of html.matchAll(/<A\s[^>]*HREF="([^"]+)"[^>]*>([\s\S]*?)<\/A>/gi)) {
    const url = unesc(m[1]);
    if (/^https?:/i.test(url)) out.push({ url, title: unesc(m[2].replace(/<[^>]+>/g, '')).trim(), added: Date.now() });
  }
  return out;
}

// ---------- HTTP and proxy sign-in ----------
const authRequests = new Map();
let authSeq = 0;
app.on('login', (event, authWc, details, authInfo, callback) => {
  event.preventDefault();
  const id = ++authSeq;
  authRequests.set(id, callback);
  send('auth-request', { id, host: authInfo.host, realm: authInfo.realm, isProxy: authInfo.isProxy, url: details.url }, authWc);
});

// ---------- links from other apps ----------
const pendingUrls = [];
const urlFromArgs = (argv) => argv.filter((a) => /^https?:\/\//i.test(a) || /\.(html?|pdf)$/i.test(a))
  .map((a) => (/^https?:/i.test(a) ? a : 'file:///' + path.resolve(a).replace(/\\/g, '/')))
  .filter((u) => /^https?:/i.test(u));
function openExternalUrls(urls) {
  if (!urls.length) return;
  const target = alive(win) ? win : primaryWin;
  if (alive(target) && shellReady) urls.forEach((url) => send('open-tab', { url }, target));
  else pendingUrls.push(...urls);
  if (alive(target)) { if (target.isMinimized()) target.restore(); target.focus(); }
}
let shellReady = false;
app.on('open-url', (e, url) => { e.preventDefault(); openExternalUrls([url]); });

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
const sessionsByPartition = new Map();
async function ensureSession(partition) {
  if (!PARTITION_RE.test(partition)) return false;
  if (sessionsByPartition.has(partition)) return true;
  const ses = setupSession(session.fromPartition(partition));
  sessionsByPartition.set(partition, ses);
  await protection.applyCurrentProxy(ses);
  return true;
}

function setupSession(ses) {
  ses.protocol.handle('tern', ternHandler);
  ses.setPermissionRequestHandler(onPermissionRequest);
  ses.on('will-download', onDownload);
  protection.protectSession(ses);
  sessions.push(ses);
  return ses;
}

function createWindow(opts = {}) {
  const s = store.get('settings');
  const bar = barFor(s.theme);
  const isPrimary = !alive(primaryWin);
  const offset = windows.size ? 28 * (windows.size % 8) : 0;
  const ref = alive(win) ? win.getBounds() : null;
  const w = new BrowserWindow({
    width: ref ? ref.width : 1320, height: ref ? ref.height : 860, minWidth: 640, minHeight: 420,
    ...(ref ? { x: ref.x + offset, y: ref.y + offset } : {}),
    backgroundColor: bar.color,
    show: false,
    titleBarStyle: 'hidden',
    ...(IS_MAC ? { trafficLightPosition: { x: 16, y: 14 } } : { titleBarOverlay: { ...bar, height: 40 } }),
    icon: path.join(__dirname, 'shell', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      webviewTag: true,
      spellcheck: true,
    },
  });
  windows.add(w);
  win = w;
  if (isPrimary) primaryWin = w;
  w.on('focus', () => { win = w; });
  w.on('closed', () => {
    windows.delete(w);
    if (win === w) win = [...windows].pop() || null;
    if (primaryWin === w && !appQuitting) {
      // Hand session saving to another open window.
      primaryWin = [...windows][0] || null;
      if (alive(primaryWin)) primaryWin.webContents.send('role', 'primary');
    }
  });
  w.once('ready-to-show', () => w.show());
  w.webContents.on('before-input-event', (e, input) => handleShortcut(e, input, null, w));
  w.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    // Videos with sound wait for a click unless the user allows autoplay.
    prefs.autoplayPolicy = store.get('settings').blockAutoplay ? 'document-user-activation-required' : 'no-user-gesture-required';
    if (!PARTITION_RE.test(params.partition || '')) params.partition = 'persist:tern';
    if (params.src && !/^(https?|tern|about|view-source|chrome-extension):/.test(params.src)) e.preventDefault();
    if (params.src && params.src.startsWith('chrome-extension:') && params.partition !== extensions.PARTITION) e.preventDefault();
  });
  w.webContents.on('did-attach-webview', (_e, guest) => extensions.attachTab(guest, w));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.on('enter-full-screen', () => send('fullscreen', true, w));
  w.on('leave-full-screen', () => send('fullscreen', false, w));
  const query = { primary: isPrimary ? '1' : '0' };
  if (opts.url && /^(https?|tern):/.test(opts.url)) query.open = opts.url;
  if (opts.private) query.private = '1';
  w.loadFile(path.join(__dirname, 'shell', 'index.html'), { query });
  return w;
}

// ---------- reader view, screenshots, update check ----------
const READER_JS = fs.readFileSync(path.join(__dirname, 'inject', 'reader.js'), 'utf8');

async function takeScreenshot(id, full) {
  const wc = webContents.fromId(id);
  if (!wc) return null;
  let image;
  if (full) {
    // Full page: ask Chromium for a capture beyond the viewport.
    const dbg = wc.debugger;
    const attached = dbg.isAttached();
    try {
      if (!attached) dbg.attach('1.3');
      const m = await dbg.sendCommand('Page.getLayoutMetrics');
      const size = m.cssContentSize || m.contentSize;
      const width = Math.ceil(size.width), height = Math.min(Math.ceil(size.height), 16000);
      const shot = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
      image = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'));
    } catch (err) {
      console.error('[tern] full-page screenshot failed:', err.message);
    } finally {
      if (!attached && dbg.isAttached()) dbg.detach();
    }
  }
  if (!image || image.isEmpty()) image = await wc.capturePage();
  if (image.isEmpty()) return null;
  try {
    clipboard.writeImage(image);
  } catch (err) { console.error('[tern] copying screenshot failed:', err.message); }
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
  let host = 'page';
  try { host = new URL(wc.getURL()).hostname.replace(/^www\./, '') || 'page'; } catch {}
  const dir = app.getPath('pictures');
  const file = path.join(fs.existsSync(dir) ? dir : app.getPath('downloads'), `Tern ${host} ${stamp}.png`);
  await fs.promises.writeFile(file, image.toPNG());
  return file;
}

const RELEASES_API = 'https://api.github.com/repos/upwraps/tern-browser/releases/latest';
const newer = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
};
// In-app updates. The Windows installer build and the Linux AppImage can replace themselves.
// macOS only installs updates for code-signed apps, and the portable .exe and .deb can't
// rewrite themselves, so those builds get a direct download link instead.
function canSelfUpdate() {
  if (!app.isPackaged) return false;
  if (process.platform === 'win32') return !process.env.PORTABLE_EXECUTABLE_DIR;
  if (process.platform === 'linux') return !!process.env.APPIMAGE;
  return false;
}
function downloadFor(rel) {
  const assets = rel.assets || [];
  const want = process.platform === 'darwin' ? new RegExp(`mac-${process.arch === 'arm64' ? 'arm64' : 'x64'}\\.dmg$`)
    : process.platform === 'win32' ? (process.env.PORTABLE_EXECUTABLE_DIR ? /Portable\.exe$/ : /Setup-.*\.exe$/)
    : /\.deb$/;
  const a = assets.find((x) => want.test(x.name));
  return a ? a.browser_download_url : rel.html_url;
}
let updater = null;
function getUpdater() {
  if (updater || !canSelfUpdate()) return updater;
  updater = require('electron-updater').autoUpdater;
  updater.autoDownload = false;          // Tern decides when to download
  updater.autoInstallOnAppQuit = true;   // a downloaded update installs when you quit
  updater.on('download-progress', (p) => broadcast('update-progress', { percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', (info) => broadcast('update-ready', { version: info.version }));
  updater.on('error', (err) => broadcast('update-error', { message: String(err && err.message || err).slice(0, 200) }));
  return updater;
}
let updateDownloading = false;
async function downloadUpdate() {
  const u = getUpdater();
  if (!u) return { error: 'This version of Tern can’t update itself' };
  if (updateDownloading) return { ok: true };
  updateDownloading = true;
  try {
    const r = await u.checkForUpdates();
    if (!r || !r.updateInfo || !newer(r.updateInfo.version, app.getVersion())) { updateDownloading = false; return { error: 'No update found' }; }
    u.downloadUpdate().catch(() => {}).finally(() => { updateDownloading = false; });
    return { ok: true, version: r.updateInfo.version };
  } catch (err) {
    updateDownloading = false;
    return { error: err.message };
  }
}

async function checkForUpdate() {
  try {
    const res = await net.fetch(RELEASES_API, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Tern-Browser' } });
    if (!res.ok) return { error: `GitHub answered ${res.status}` };
    const rel = await res.json();
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    const available = !!latest && newer(latest, app.getVersion());
    return { current: app.getVersion(), latest, available, url: rel.html_url, canInstall: canSelfUpdate(), download: available ? downloadFor(rel) : null };
  } catch (err) {
    return { error: err.message };
  }
}

// ---------- IPC from the shell ----------
const WRITABLE = new Set(['settings', 'workspaces', 'activeWorkspace', 'session', 'bookmarks', 'history', 'permissions', 'siteZoom', 'keywords', 'siteCSS', 'siteDark', 'panels', 'folders', 'hiddenSites', 'siteWorkspace', 'savedSessions', 'notes', 'readingList', 'archivedTabs']);

function registerIpc() {
  const fromShell = (e) => { const w = BrowserWindow.fromWebContents(e.sender); return windows.has(w) && w.webContents === e.sender; };
  const handle = (ch, fn) => ipcMain.handle(ch, (e, ...a) => (fromShell(e) ? fn(...a) : null));
  // Same, but the handler also gets the calling window's web contents.
  const handleFrom = (ch, fn) => ipcMain.handle(ch, (e, ...a) => (fromShell(e) ? fn(e.sender, ...a) : null));
  handle('window:new', (url, priv) => { createWindow({ url: typeof url === 'string' ? url : '', private: !!priv }); return true; });

  // Copying goes through here: the page clipboard refuses to write while a web page has focus.
  handle('clipboard:write', (what) => {
    if (typeof what?.text === 'string') { clipboard.writeText(what.text.slice(0, 100_000)); return true; }
    if (typeof what?.image === 'string' && what.image.startsWith('data:image/png;base64,')) {
      const img = nativeImage.createFromDataURL(what.image);
      if (!img.isEmpty()) { clipboard.writeImage(img); return true; }
    }
    return false;
  });
  handle('store:all', () => { const { logins, neverSave, ...rest } = store.get(); return rest; });
  handleFrom('store:set', async (storeSender, key, value) => {
    if (!WRITABLE.has(key)) return false;
    const before = key === 'settings' ? JSON.stringify(store.get('settings').tunnel) : null;
    store.set(key, value);
    if (key !== 'session' && key !== 'activeWorkspace') broadcast('store-changed', { key, value }, storeSender);
    if (key === 'settings') {
      paintWindow(value.theme);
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
  handle('app:pendingUrls', () => { shellReady = true; return pendingUrls.splice(0); });
  handle('default:get', () => app.isDefaultProtocolClient('https'));
  handle('default:set', async () => {
    app.setAsDefaultProtocolClient('http');
    app.setAsDefaultProtocolClient('https');
    // Windows 10/11 and recent macOS make the person confirm the choice in system settings.
    if (process.platform === 'win32') await shell.openExternal('ms-settings:defaultapps');
    return app.isDefaultProtocolClient('https');
  });
  handle('auth:respond', (id, user, pass) => {
    const cb = authRequests.get(id);
    authRequests.delete(id);
    if (!cb) return false;
    if (typeof user === 'string') cb(user, String(pass || '')); else cb();
    return true;
  });
  handle('page:save', (id) => { const wc = webContents.fromId(id); if (wc) savePage(wc); });
  handle('reader:toggle', async (id, opts) => {
    const wc = webContents.fromId(id);
    if (!wc || !/^https?:/.test(wc.getURL())) return 'none';
    const o = { theme: String(opts.theme || 'arctic'), font: opts.font === 'sans' ? 'sans' : 'serif', size: Math.max(14, Math.min(30, Number(opts.size) || 20)) };
    await wc.executeJavaScript(`window.__ternReaderOpts = ${JSON.stringify(o)};`);
    return wc.executeJavaScript(READER_JS, true);
  });
  handle('screenshot:take', (id, full) => takeScreenshot(id, !!full));
  handle('updates:check', () => checkForUpdate());
  handle('updates:download', () => downloadUpdate());
  handle('updates:install', () => { const u = getUpdater(); if (!u) return false; setTimeout(() => u.quitAndInstall(true, true), 400); return true; });
  handle('shortcuts:defaults', () => SHORTCUTS);
  handle('shortcuts:recording', (on) => { recordingKeys = !!on; return true; });
  handle('tab:thumb', async (id) => {
    const wc = webContents.fromId(Number(id));
    if (!wc || wc.getType() !== 'webview') return null;
    try {
      let img = await wc.capturePage();
      if (img.isEmpty()) {
        // capturePage is empty while the window is in the background; Chromium's own capture still works.
        const dbg = wc.debugger;
        const attached = dbg.isAttached();
        try {
          if (!attached) dbg.attach('1.3');
          const shot = await dbg.sendCommand('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
          img = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'));
        } finally { if (!attached && dbg.isAttached()) dbg.detach(); }
      }
      if (img.isEmpty()) return null;
      return img.resize({ width: 320, quality: 'good' }).toJPEG(70).toString('base64');
    } catch { return null; }
  });
  handle('ext:list', () => extensions.list());
  handle('ext:select', (wcId) => extensions.selectTab(wcId));
  handleFrom('ext:loadUnpacked', (sender) => extensions.loadUnpacked(BrowserWindow.fromWebContents(sender)));
  handle('ext:remove', (id) => extensions.remove(id));
  handle('ext:update', () => extensions.update());
  handle('qr:make', async (text) => {
    text = String(text || '');
    if (!text || text.length > 2000) return null;
    try { return await QRCode.toDataURL(text, { margin: 2, width: 480, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } }); } catch { return null; }
  });
  handleFrom('shields:site', (sender, host, on) => { const ok = protection.setSiteShields(host, !!on); broadcast('store-changed', { key: 'shieldsOff', value: store.get('shieldsOff') }, sender); return ok; });
  handle('pw:status', () => passwords.status());
  handle('pw:list', (origin) => passwords.list(String(origin)));
  handle('pw:all', () => passwords.all());
  handle('pw:save', (id) => passwords.save(String(id)));
  handle('pw:never', (id) => passwords.never(String(id)));
  handle('pw:fill', (wcId, id) => passwords.fill(Number(wcId), String(id)));
  handle('pw:copy', (id, what) => passwords.copy(String(id), what === 'password' ? 'password' : 'username'));
  handle('pw:remove', (id) => passwords.remove(String(id)));
  handle('pw:neverList', () => store.get('neverSave') || []);
  handle('pw:removeNever', (origin) => passwords.removeNever(String(origin)));
  handle('bookmarks:export', (list) => exportBookmarks(Array.isArray(list) ? list : []));
  handle('bookmarks:import', () => importBookmarks());
  handle('download:control', (id, action) => {
    const item = downloadItems.get(id);
    if (!item) return false;
    if (action === 'pause') item.pause();
    else if (action === 'resume' && item.canResume()) item.resume();
    else if (action === 'cancel') item.cancel();
    return true;
  });
  handle('site:clear', async (origin, partition) => {
    if (!/^https?:\/\/[^/]+$/.test(origin) || !PARTITION_RE.test(partition)) return false;
    await session.fromPartition(partition).clearStorageData({ origin });
    return true;
  });
  handle('theme:system', () => (nativeTheme.shouldUseDarkColors ? 'night' : 'arctic'));
  handle('session:ensure', (partition) => ensureSession(partition));
  handle('peek:state', (open) => { peekOpen = !!open; return true; });
  // Native menus for the shell (tab right-click). Resolves with the chosen item id, or null.
  handle('menu:popup', (items) => new Promise((resolve) => {
    let chosen = null;
    const build = (list) => list.map((it) => (it.type === 'separator' ? { type: 'separator' } : {
      label: String(it.label).slice(0, 80), enabled: it.enabled !== false, type: it.checked != null ? 'checkbox' : 'normal',
      checked: !!it.checked, submenu: it.submenu ? build(it.submenu) : undefined, click: it.submenu ? undefined : () => { chosen = it.id; },
    }));
    const menu = Menu.buildFromTemplate(build(items));
    menu.popup({ window: win, callback: () => setImmediate(() => resolve(chosen)) });
  }));
}

function paintWindow(theme) {
  const bar = barFor(theme);
  for (const w of windows) {
    if (!alive(w)) continue;
    if (!IS_MAC) w.setTitleBarOverlay({ ...bar, height: 40 });
    w.setBackgroundColor(bar.color);
  }
}

function buildAppMenu() {
  if (!IS_MAC) { Menu.setApplicationMenu(null); return; }
  // macOS needs an Edit menu for copy/paste shortcuts in text fields. Tern's own
  // shortcuts are handled in before-input-event, which runs before these accelerators.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] },
  ]));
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
  protection.setEventSink((type, payload) => send('shield-event', { type, ...payload }, payload.webContentsId ? webContents.fromId(payload.webContentsId) : null));
  passwords.setSink((ch, payload, wc) => send(ch, payload, wc));
  for (const p of ['persist:tern', 'tern-private']) sessionsByPartition.set(p, setupSession(session.fromPartition(p)));
  registerIpc();
  buildAppMenu();
  nativeTheme.on('updated', () => {
    broadcast('system-theme', nativeTheme.shouldUseDarkColors ? 'night' : 'arctic');
    if (store.get('settings').theme === 'auto') paintWindow('auto');
  });
  // Kill switch applies before any page loads.
  if (store.get('settings').tunnel.enabled) await applyTunnel();
  openExternalUrls(urlFromArgs(process.argv.slice(app.isPackaged ? 1 : 2)));
  await extensions.init({ send, broadcast, currentWindow: () => (alive(win) ? win : null), createWindow }).catch((err) => console.error('extensions', err));
  createWindow();
  protection.initBlocker();
  protection.loadThreatFeeds();
});

app.on('second-instance', (_e, argv) => {
  const urls = urlFromArgs(argv.slice(1));
  if (urls.length) openExternalUrls(urls);
  else if (alive(win)) { if (win.isMinimized()) win.restore(); win.focus(); }
});
let quitting = false;
let appQuitting = false; // while quitting, the session stays as the primary window left it
app.on('before-quit', (e) => {
  appQuitting = true;
  store.flush();
  if (quitting || !store.get('settings').clearOnExit) return;
  // "Clear when Tern closes": wipe history, cookies and cache, then quit for real.
  e.preventDefault();
  quitting = true;
  store.set('history', []);
  store.set('session', {});
  store.flush();
  Promise.all(sessions.map((s) => s.clearStorageData().then(() => s.clearCache()).catch(() => {})))
    .finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!windows.size) createWindow(); });
