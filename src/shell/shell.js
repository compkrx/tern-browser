'use strict';
/* Tern shell: tabs, workspaces, split view, omnibox, palette, panels. */

const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}
const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
};

const ENGINES = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  ecosia: { name: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' },
};
const ACCENTS = ['#C8352B', '#2F6FDF', '#2E9D6A', '#8A5CD6', '#C9861A', '#D14A86', '#3D4F5C'];
const WS_COLORS = ['#D9482B', '#2F6FDF', '#2E9D6A', '#8A5CD6', '#C9861A', '#D14A86'];
const NEWTAB = 'tern://newtab/';

let db;            // snapshot of the persisted store
let S;             // settings shortcut
const tabs = new Map();
let order = [];    // tab ids in display order (all workspaces)
let seq = 0;
const activeByWs = {};
const splitByWs = {};
const closed = [];
const downloads = new Map();
let tunnel = { status: 'off' };
let sheetKind = null;

const ws = () => db.activeWorkspace;
const wsTabs = (w = ws()) => order.map((id) => tabs.get(id)).filter((t) => t && t.ws === w);
const activeTab = () => tabs.get(activeByWs[ws()]);
const split = () => {
  const sp = splitByWs[ws()];
  if (sp && tabs.has(sp.left) && tabs.has(sp.right)) return sp;
  delete splitByWs[ws()];
  return null;
};
const visibleIds = () => { const sp = split(); return sp ? [sp.left, sp.right] : [activeByWs[ws()]]; };

// ---------- persistence ----------
const saveTimers = {};
// Each window runs its own shell. Only the primary window saves its tabs as the session.
const WIN_PARAMS = new URLSearchParams(location.search);
let PRIMARY = WIN_PARAMS.get('primary') !== '0';
const PRIVATE_WINDOW = WIN_PARAMS.get('private') === '1';
const OPEN_URL = WIN_PARAMS.get('open') || '';
function saveSoon(key, delay = 600) {
  if (!PRIMARY && (key === 'session' || key === 'activeWorkspace')) return;
  clearTimeout(saveTimers[key]);
  saveTimers[key] = setTimeout(() => {
    if (key === 'session') db.session = buildSession();
    tern.set(key, db[key]);
  }, delay);
}
function buildSession() {
  const out = {};
  for (const w of db.workspaces) {
    const list = wsTabs(w.id).filter((t) => !t.private);
    out[w.id] = {
      tabs: list.map((t) => ({ url: t.url, title: t.title, pinned: t.pinned, favicon: t.favicon, folder: t.folder || undefined, lastActive: t.lastActive })),
      active: Math.max(0, list.findIndex((t) => t.id === activeByWs[w.id])),
    };
  }
  return out;
}
function updateSettings(patch) {
  S = db.settings = { ...S, ...patch };
  tern.set('settings', S);
  applyAppearance();
}

// ---------- URLs ----------
function toUrl(input) {
  const q = input.trim();
  if (!q) return null;
  if (/^(javascript|file|data|chrome):/i.test(q)) return null;
  if (/^(https?|tern|about|view-source):/i.test(q)) return q;
  const kw = keywordFor(q);
  if (kw) return kw.url;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i.test(q)) return 'http://' + q;
  if (!/\s/.test(q) && /^[^\s/]+\.[a-z][a-z0-9-]{1,62}\.?(:\d+)?([/?#].*)?$/i.test(q)) return 'https://' + q;
  return searchUrl(q);
}
function keywordFor(q) {
  const m = q.match(/^(\S+)\s+(.+)$/);
  const k = m && db.keywords && db.keywords[m[1].toLowerCase()];
  return k && /^https?:\/\/.+%s/.test(k.url) ? { name: k.name, query: m[2], url: k.url.replace('%s', encodeURIComponent(m[2])) } : null;
}
const customOk = () => /^https:\/\/[^\s]+%s/.test(S.customSearch || '');
const engineName = () => (S.searchEngine === 'custom' && customOk() ? hostOf(S.customSearch).replace(/^www\./, '') : (ENGINES[S.searchEngine] || ENGINES.duckduckgo).name);
const searchUrl = (q) => (S.searchEngine === 'custom' && customOk() ? S.customSearch : (ENGINES[S.searchEngine] || ENGINES.duckduckgo).url).replace('%s', encodeURIComponent(q));
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
function displayUrl(u) {
  if (!u || u.startsWith(NEWTAB) || u === 'tern://newtab') return '';
  return u;
}
const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// ---------- tabs ----------
// Full screen comes from two places: a page (a video's full-screen button) and the window (F11).
// The chrome stays hidden while either is on, so leaving one doesn't bring it back under the other.
const fullscreenBy = { page: false, window: false };
function setFullscreen(source, on) {
  fullscreenBy[source] = on;
  if (source === 'window' && !on) { fullscreenBy.page = false; document.querySelectorAll('.fs-pane').forEach((v) => v.classList.remove('fs-pane')); }
  document.body.classList.toggle('fullscreen', fullscreenBy.page || fullscreenBy.window);
}

function createTab(url = S.homepage || NEWTAB, opts = {}) {
  // "Always open this site in…" rules pick the workspace for new tabs.
  if (!opts.ws && !opts.private && !PRIVATE_WINDOW && /^https?:/.test(url || '')) {
    const target = workspaceRuleFor(url);
    if (target && target !== ws()) { opts = { ...opts, ws: target, after: undefined, folder: null }; if (!opts.background && !opts.quiet) toast(`Opened in ${db.workspaces.find((w) => w.id === target).name}`); }
  }
  const tab = {
    id: ++seq, ws: opts.ws || ws(), url, title: opts.title || 'New tab', favicon: opts.favicon || null,
    pinned: !!opts.pinned, private: opts.private === undefined ? PRIVATE_WINDOW : !!opts.private, folder: opts.folder || null, loading: false, sleeping: !!opts.sleeping,
    lastActive: Date.now(), blocked: 0, wcId: null, wv: null, error: null, audible: false, zoom: 0,
  };
  tab.view = h('div', { class: 'view', 'data-id': tab.id });
  $('#views').append(tab.view);
  tabs.set(tab.id, tab);
  const anchor = opts.after ? order.indexOf(opts.after) : -1;
  // Links opened from a tab in a folder stay in that folder.
  if (opts.folder === undefined && opts.after && tabs.get(opts.after)?.ws === tab.ws) tab.folder = tabs.get(opts.after).folder || null;
  if (anchor >= 0) order.splice(anchor + 1, 0, tab.id); else order.push(tab.id);
  if (!tab.sleeping) mount(tab);
  if (!opts.background) {
    activate(tab.id);
    if (url.startsWith('tern://newtab') && !opts.quiet) setTimeout(() => openPalette(''), 0);
  } else renderRail();
  saveSoon('session');
  return tab;
}

const ensured = new Set(['persist:tern', 'tern-private']);
function partitionFor(tab) {
  if (tab.private) return 'tern-private';
  const w = db.workspaces.find((x) => x.id === tab.ws);
  return w && w.isolated ? 'persist:ws-' + w.id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24) : 'persist:tern';
}

function mount(tab) {
  const wv = document.createElement('webview');
  tab.partition = partitionFor(tab);
  wv.setAttribute('partition', tab.partition);
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('src', tab.url);
  tab.wv = wv;
  tab.sleeping = false;
  tab.wcId = null;

  const touch = () => { if (tab.id === activeByWs[tab.ws] || visibleIds().includes(tab.id)) refreshToolbar(); renderTabRow(tab); };
  wv.addEventListener('dom-ready', () => {
    tab.wcId = wv.getWebContentsId();
    if (tab.id === activeByWs[ws()]) tern.ext.select(tab.wcId);
    applySiteZoom(tab);
    applySiteStyle(tab);
    if (tab.muted) wv.setAudioMuted(true);
    touch();
  });
  wv.addEventListener('did-start-loading', () => { tab.loading = true; tab.error = null; renderError(tab); touch(); progress(tab); });
  wv.addEventListener('did-stop-loading', () => { tab.loading = false; touch(); progress(tab); });
  wv.addEventListener('page-title-updated', (e) => { tab.title = e.title; touch(); addHistory(tab, true); saveSoon('session'); });
  wv.addEventListener('page-favicon-updated', (e) => {
    tab.favicon = e.favicons[0] || null;
    renderTabRow(tab); saveSoon('session');
    const hist = !tab.private && db.history.find((x) => x.url === tab.url);
    if (hist && tab.favicon) { hist.favicon = tab.favicon; saveSoon('history', 1500); }
  });
  wv.addEventListener('render-process-gone', (e) => {
    if (e.details && e.details.reason === 'clean-exit') return;
    tab.loading = false;
    tab.error = { code: 'crash', desc: (e.details && e.details.reason) || 'crashed', url: tab.url };
    renderError(tab); renderTabRow(tab);
  });
  wv.addEventListener('did-navigate', (e) => { tab.url = e.url; tab.blocked = 0; tab.favicon = null; tab.reader = false; tab.pwForm = false; applySiteZoom(tab); addHistory(tab); touch(); saveSoon('session'); });
  wv.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) { tab.url = e.url; addHistory(tab); touch(); saveSoon('session'); } });
  wv.addEventListener('did-fail-load', (e) => {
    if (!e.isMainFrame || e.errorCode === -3) return;
    tab.error = { code: e.errorCode, desc: e.errorDescription, url: e.validatedURL };
    renderError(tab);
  });
  wv.addEventListener('found-in-page', (e) => {
    const r = e.result;
    if (r.finalUpdate) $('#find-count').textContent = r.matches ? `${r.activeMatchOrdinal}/${r.matches}` : 'None';
  });
  wv.addEventListener('media-started-playing', () => { tab.audible = true; tab.playing = true; mediaTabId = tab.id; renderTabRow(tab); renderMedia(); });
  wv.addEventListener('media-paused', () => { tab.audible = false; tab.playing = false; renderTabRow(tab); renderMedia(); });
  // The pane is marked too: in split view it has to grow from half the window to all of it.
  wv.addEventListener('enter-html-full-screen', () => { wv.closest('.view')?.classList.add('fs-pane'); setFullscreen('page', true); });
  wv.addEventListener('leave-html-full-screen', () => { wv.closest('.view')?.classList.remove('fs-pane'); setFullscreen('page', false); });
  wv.addEventListener('focus', () => {
    if (split() && activeByWs[tab.ws] !== tab.id) { activeByWs[tab.ws] = tab.id; renderViews(); refreshToolbar(); renderRail(); }
  });
  if (ensured.has(tab.partition)) tab.view.prepend(wv);
  else {
    const part = tab.partition;
    tern.ensureSession(part).then(() => { ensured.add(part); if (tab.wv === wv) tab.view.prepend(wv); });
  }
}

function remount(tab) {
  if (!tab.wv) return;
  tab.wv.remove(); tab.wv = null; tab.sleeping = true;
  if (visibleIds().includes(tab.id)) mount(tab);
}

function sleepTab(tab) {
  if (!tab.wv || visibleIds().includes(tab.id)) return;
  tab.wv.remove();
  tab.wv = null;
  tab.sleeping = true;
  tab.loading = false;
  renderTabRow(tab);
}

function activate(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  const prev = activeTab();
  if (prev && prev !== tab) captureThumb(prev);
  if (S.autoPip !== false && prev && prev !== tab && prev.playing && prev.wv && !(split() && (split().left === id || split().right === id))) autoPip(prev);
  if (tab.wcId && tab.wv && tab.autoPipped) { tab.autoPipped = false; tab.wv.executeJavaScript('document.pictureInPictureElement && document.exitPictureInPicture()', true).catch(() => {}); }
  if (tab.ws !== ws()) { db.activeWorkspace = tab.ws; saveSoon('activeWorkspace'); }
  const sp = split();
  if (sp && sp.left !== id && sp.right !== id) delete splitByWs[ws()];
  activeByWs[tab.ws] = id;
  tab.lastActive = Date.now();
  if (tab.sleeping) mount(tab);
  if (tab.wcId) tern.ext.select(tab.wcId);
  renderViews();
  renderRail();
  refreshToolbar();
  if (!tab.url.startsWith('tern://newtab')) tab.wv?.focus();
  saveSoon('session');
  renderMedia();
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  if (!tab.private) closed.push({ url: tab.url, title: tab.title, ws: tab.ws });
  const list = wsTabs(tab.ws);
  const idx = list.indexOf(tab);
  tab.view.remove();
  tabs.delete(id);
  order = order.filter((x) => x !== id);
  const sp = splitByWs[tab.ws];
  if (sp && (sp.left === id || sp.right === id)) {
    delete splitByWs[tab.ws];
    activeByWs[tab.ws] = sp.left === id ? sp.right : sp.left;
  } else if (activeByWs[tab.ws] === id) {
    const rest = list.filter((t) => t.id !== id);
    const next = rest[Math.min(idx, rest.length - 1)];
    activeByWs[tab.ws] = next ? next.id : null;
  }
  if (!wsTabs(tab.ws).length) { createTab(); return; }
  activate(activeByWs[tab.ws]);
}

function reopenTab() {
  const t = closed.pop();
  if (t) createTab(t.url, { title: t.title, ws: db.workspaces.some((w) => w.id === t.ws) ? t.ws : ws() });
}

function navigate(input, { newTab = false } = {}) {
  const url = toUrl(input);
  if (!url) return;
  let tab = activeTab();
  if (newTab || !tab) { createTab(url); return; }
  tab.url = url;
  if (tab.sleeping || !tab.wv) mount(tab); else tab.wv.loadURL(url).catch(() => {});
  tab.wv.focus();
  refreshToolbar();
}

const call = (fn) => { const t = activeTab(); if (t && t.wv && t.wcId) try { return fn(t.wv, t); } catch {} };

// ---------- history & bookmarks ----------
function addHistory(tab, titleOnly = false) {
  if (tab.private || !/^https?:/.test(tab.url)) return;
  const hist = db.history;
  const i = hist.findIndex((x) => x.url === tab.url);
  if (i >= 0) {
    if (tab.title && tab.title !== 'New tab') hist[i].title = tab.title;
    if (!titleOnly) { hist[i].visits++; hist[i].last = Date.now(); hist.unshift(...hist.splice(i, 1)); }
  } else if (!titleOnly) {
    hist.unshift({ url: tab.url, title: tab.title, visits: 1, last: Date.now() });
    if (hist.length > 5000) hist.length = 5000;
  }
  saveSoon('history', 1500);
}
const isBookmarked = (url) => db.bookmarks.some((b) => b.url === url);
function toggleBookmark() {
  const t = activeTab();
  if (!t || !/^https?:/.test(t.url)) return;
  if (isBookmarked(t.url)) { db.bookmarks = db.bookmarks.filter((b) => b.url !== t.url); toast('Bookmark removed'); }
  else { db.bookmarks.unshift({ url: t.url, title: t.title, added: Date.now() }); toast('Bookmarked'); }
  saveSoon('bookmarks', 100);
  refreshToolbar();
}

// ---------- rendering ----------
function renderViews() {
  const sp = split();
  const vis = visibleIds();
  $('#views').classList.toggle('split', !!sp);
  for (const t of tabs.values()) {
    const shown = vis.includes(t.id);
    t.view.classList.toggle('shown', shown);
    t.view.classList.toggle('left', !!sp && sp.left === t.id);
    t.view.classList.toggle('right', !!sp && sp.right === t.id);
    t.view.classList.toggle('focused', !!sp && activeByWs[ws()] === t.id);
    if (shown) { t.lastActive = Date.now(); if (t.sleeping) mount(t); }
  }
  $('#btn-split').classList.toggle('on', !!sp);
}

function favEl(tab) {
  const f = h('span', { class: 'fav' });
  if (tab.private) { f.textContent = 'P'; return f; }
  if (tab.favicon) {
    const img = h('img', { src: tab.favicon, alt: '' });
    img.onerror = () => { img.remove(); f.textContent = letter(tab); };
    f.append(img);
  } else if (tab.url.startsWith('tern:')) {
    f.append(icon('tern')); f.firstChild.style.cssText = 'width:12px;height:12px;fill:var(--accent);stroke:none';
  } else f.textContent = letter(tab);
  return f;
}
const letter = (tab) => (hostOf(tab.url).replace(/^www\./, '')[0] || '•').toUpperCase();

function tabRow(tab) {
  const sp = split();
  const el = h('div', {
    class: ['tab', tab.id === activeByWs[ws()] && 'active', tab.loading && 'loading', tab.sleeping && 'sleeping',
      tab.private && 'private', sp && (sp.left === tab.id || sp.right === tab.id) && 'in-split'].filter(Boolean).join(' '),
    role: 'listitem', draggable: 'true', 'data-id': tab.id, title: S.tabPreviews === false ? tab.title + (tab.sleeping ? ' (sleeping)' : '') : '',
    onclick: () => { hidePreview(); activate(tab.id); },
    onmouseenter: () => schedulePreview(tab, el),
    onmouseleave: hidePreview,
    onauxclick: (e) => { if (e.button === 1) closeTab(tab.id); },
    oncontextmenu: (e) => { e.preventDefault(); tabMenu(tab); },
    ondragstart: (e) => { e.dataTransfer.setData('text/tern-tab', String(tab.id)); showSplitDrop(tab); },
    ondragend: hideSplitDrop,
    ondragover: (e) => { e.preventDefault(); el.classList.add('drag-over'); },
    ondragleave: () => el.classList.remove('drag-over'),
    ondrop: (e) => {
      e.preventDefault(); el.classList.remove('drag-over');
      const from = Number(e.dataTransfer.getData('text/tern-tab'));
      if (!from || from === tab.id) return;
      order = order.filter((x) => x !== from);
      order.splice(order.indexOf(tab.id), 0, from);
      const moved = tabs.get(from); moved.pinned = tab.pinned;
      renderRail(); saveSoon('session');
    },
  },
  favEl(tab),
  h('span', { class: 'title' }, tab.title || displayUrl(tab.url) || 'New tab'),
  tab.audible || tab.muted ? h('button', { class: 'audio' + (tab.muted ? ' muted' : ''), title: tab.muted ? 'Unmute tab' : 'Mute tab', onclick: (e) => { e.stopPropagation(); toggleMute(tab); } }, icon(tab.muted ? 'mute' : 'volume')) : null,
  h('button', { class: 'close', title: 'Close tab (Ctrl+W)', onclick: (e) => { e.stopPropagation(); closeTab(tab.id); } }, icon('close')));
  return el;
}
function renderTabRow(tab) {
  const old = document.querySelector(`.tab[data-id="${tab.id}"]`);
  if (old && tab.ws === ws()) old.replaceWith(tabRow(tab));
}

// ---------- tab folders ----------
function folderBlock(f, members) {
  const head = h('div', {
    class: 'folder-head' + (f.open ? ' open' : ''), role: 'button', tabindex: '0', title: f.open ? 'Collapse folder' : 'Expand folder',
    onclick: () => { f.open = !f.open; saveSoon('folders', 100); renderRail(); },
    onkeydown: (e) => { if (e.key === 'Enter') { f.open = !f.open; saveSoon('folders', 100); renderRail(); } },
    oncontextmenu: (e) => { e.preventDefault(); folderMenu(f); },
    ondragover: (e) => { e.preventDefault(); head.classList.add('drag-over'); },
    ondragleave: () => head.classList.remove('drag-over'),
    ondrop: (e) => {
      e.preventDefault(); head.classList.remove('drag-over');
      const t = tabs.get(Number(e.dataTransfer.getData('text/tern-tab')));
      if (t) { t.folder = f.id; t.pinned = false; f.open = true; saveSoon('folders', 100); saveSoon('session'); renderRail(); }
    },
  }, h('span', { class: 'chev' }), icon('folder'), h('span', { class: 'title' }, f.name), h('span', { class: 'count' }, members.length ? String(members.length) : ''));
  const activeId = activeByWs[ws()];
  const shown = f.open ? members : members.filter((t) => t.id === activeId);
  return h('div', { class: 'folder', 'data-folder': f.id }, head, h('div', { class: 'folder-tabs' }, ...shown.map(tabRow)));
}
async function newFolder(withTab) {
  const name = await ask('Folder name', 'New folder');
  if (!name || !name.trim()) return;
  const f = { id: 'f' + Date.now().toString(36), ws: ws(), name: name.trim().slice(0, 40), open: true };
  db.folders = [...(db.folders || []), f];
  if (withTab) { withTab.folder = f.id; withTab.pinned = false; saveSoon('session'); }
  saveSoon('folders', 100);
  renderRail();
  return f;
}
async function folderMenu(f) {
  const members = wsTabs().filter((t) => t.folder === f.id);
  const id = await tern.popupMenu([
    { id: 'rename', label: 'Rename folder' },
    { id: 'add', label: 'Add current tab', enabled: !!activeTab() && activeTab().folder !== f.id },
    { id: 'newtab', label: 'New tab in folder' },
    { type: 'separator' },
    { id: 'sleep', label: 'Put tabs to sleep', enabled: members.length > 0 },
    { id: 'ungroup', label: 'Remove folder, keep tabs' },
    { id: 'close', label: 'Close folder and its tabs' },
  ]);
  if (!id) return;
  if (id === 'rename') { const n = await ask('Folder name', f.name); if (n && n.trim()) f.name = n.trim().slice(0, 40); }
  if (id === 'add') { const t = activeTab(); t.folder = f.id; t.pinned = false; f.open = true; }
  if (id === 'newtab') { const t = createTab(undefined, { folder: f.id }); f.open = true; t.folder = f.id; }
  if (id === 'sleep') members.forEach(sleepTab);
  if (id === 'ungroup' || id === 'close') {
    if (id === 'close') members.forEach((t) => closeTab(t.id));
    else members.forEach((t) => { t.folder = null; });
    db.folders = db.folders.filter((x) => x.id !== f.id);
  }
  saveSoon('folders', 100); saveSoon('session'); renderRail();
}

function renderRail() {
  const pinned = $('#pinned'); const list = $('#tabs');
  pinned.replaceChildren(); list.replaceChildren();
  const folders = (db.folders || []).filter((f) => f.ws === ws());
  const done = new Set();
  const all = wsTabs();
  for (const t of all) {
    if (t.pinned) { pinned.append(tabRow(t)); continue; }
    const f = t.folder && folders.find((x) => x.id === t.folder);
    if (!f) { list.append(tabRow(t)); continue; }
    if (done.has(f.id)) continue;
    done.add(f.id);
    list.append(folderBlock(f, all.filter((x) => !x.pinned && x.folder === f.id)));
  }
  for (const f of folders) if (!done.has(f.id)) list.append(folderBlock(f, []));
  list.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest' });
  const cur = db.workspaces.find((w) => w.id === ws()) || db.workspaces[0];
  document.documentElement.style.setProperty('--ws', cur.color);
  $('#ws-name').textContent = cur.name;
  $('#ws-name').parentElement.ondblclick = () => renameWorkspace(cur.id);
  const wsBox = $('#workspaces');
  wsBox.replaceChildren(
    ...db.workspaces.map((w) => h('button', {
      class: 'ws' + (w.id === ws() ? ' active' : ''), title: `${w.name} workspace (double-click to rename)`,
      onclick: () => switchWorkspace(w.id), ondblclick: () => renameWorkspace(w.id),
    }, h('i', { style: `background:${w.color}` }))),
    h('button', { class: 'ws add', title: 'New workspace', onclick: () => newWorkspace() }, icon('plus')),
  );
}

function refreshToolbar() {
  const t = activeTab();
  const shown = t ? displayUrl(t.url) : '';
  let pretty = shown;
  try { if (/^https?:/.test(shown)) { const u = new URL(shown); pretty = u.hostname.replace(/^www\./, '') + (u.pathname.length > 1 ? u.pathname : ''); } } catch {}
  $('#url-text').textContent = pretty || 'Search or enter address';
  $('#urlbar').classList.toggle('has-url', !!pretty);
  $('#urlbar').title = shown || 'Search or enter address (Ctrl+L)';
  $('#page-title').textContent = t && shown ? t.title : '';
  const ready = t && t.wv && t.wcId;
  let back = false, fwd = false;
  if (ready) try { back = t.wv.canGoBack(); fwd = t.wv.canGoForward(); } catch {}
  $('#btn-back').disabled = !back;
  $('#btn-forward').disabled = !fwd;
  $('#btn-reload').replaceChildren(icon(t && t.loading ? 'stop' : 'reload'));
  $('#btn-reload').title = t && t.loading ? 'Stop' : 'Reload (Ctrl+R)';
  $('#btn-star').classList.toggle('on', !!t && isBookmarked(t.url));
  const badge = $('#site-badge');
  const proto = t ? t.url.split(':')[0] : '';
  badge.classList.toggle('insecure', proto === 'http');
  badge.replaceChildren(icon(proto === 'http' ? 'warn' : proto === 'https' ? 'lock' : 'search'));
  badge.title = proto === 'https' ? 'Encrypted connection' : proto === 'http' ? 'Not secure: this connection is not encrypted' : '';
  $('#shield-count').textContent = t ? String(t.blocked) : '0';
  $('#btn-shields').classList.toggle('off', !!(t && shieldsOff(hostOf(t.url))));
  $('#btn-reader').hidden = !(t && /^https?:/.test(t.url));
  $('#btn-key').hidden = !(t && t.pwForm);
  $('#btn-key').classList.toggle('on', !!(t && t.pwCount));
  $('#btn-reader').classList.toggle('on', !!(t && t.reader));
  const web = !!(t && /^https?:/.test(t.url));
  $('#btn-notes').hidden = !web || !!(t && t.private);
  $('#btn-notes').classList.toggle('on', web && !!noteFor(t.url));
  $('#btn-share').hidden = !web;
  const extOk = extList.length > 0 && !!t && (t.partition || 'persist:tern') === 'persist:tern' && !t.private;
  $('#ext-actions').hidden = !extOk;
  $('#btn-ext').hidden = !extList.length;
  $('#btn-shields').classList.toggle('on', S.blockAds || S.blockMalware);
  document.title = t ? `${t.title} – Tern` : 'Tern';
}

function renderTunnel() {
  const b = $('#btn-tunnel');
  const st = S.tunnel.enabled ? tunnel.status : 'off';
  b.classList.toggle('connected', st === 'on');
  b.classList.toggle('warn', st === 'error');
  $('#tunnel-label').textContent = { on: 'Tunnel on', connecting: 'Connecting…', error: 'Tunnel down', off: 'Tunnel off' }[st] || 'Tunnel off';
  b.title = st === 'on' ? `Tunnel on${tunnel.exitIp ? ', exit IP ' + tunnel.exitIp : ''}` : st === 'error' ? `Tunnel not connected: ${tunnel.error || ''}` : 'Tunnel off';
  if (sheetKind === 'tunnel') openSheet('tunnel', true);
}

function progress(tab) {
  if (tab.id !== activeByWs[ws()]) return;
  const p = $('#progress');
  if (tab.loading) { p.className = ''; void p.offsetWidth; p.className = 'run'; }
  else p.className = 'done';
}

const ERRORS = {
  '-105': ['Tern can’t find this site', (host) => `No server answered for ${host}. Check the address for typos.`],
  '-106': ['You’re offline', () => 'Check your network connection, then try again.'],
  '-102': ['The site refused to connect', (host) => `${host} is not accepting connections right now.`],
  '-118': ['The site took too long to answer', (host) => `${host} didn’t respond in time.`],
  '-130': ['The tunnel isn’t connected', () => 'The kill switch is blocking pages until the tunnel connects. Open the tunnel panel to fix the address or turn it off.'],
  '-109': ['Address unreachable', (host) => `${host} can’t be reached from this network.`],
  '-21': ['Your network changed', () => 'Reload to try again on the new network.'],
};
async function renderError(tab) {
  tab.view.querySelector('.error')?.remove();
  if (!tab.error) return;
  const { code, desc, url } = tab.error;
  const host = hostOf(url) || url;
  const cert = typeof code === 'number' && code <= -200 && code > -300;
  const [title, body] = code === 'crash' ? ['This tab crashed', () => 'Reload the page to try again. Your other tabs aren’t affected.'] : ERRORS[String(code)] || (cert
    ? ['This site’s security certificate isn’t valid', (h2) => `Tern stopped the connection to ${h2} because its identity couldn’t be confirmed. Someone could be intercepting it.`]
    : ['This page didn’t load', (h2) => `Something went wrong reaching ${h2}.`]);
  const actions = [h('button', { class: 'btn primary', onclick: () => { tab.error = null; renderError(tab); if (code === 'crash') remount(tab); else tab.wv?.reload(); } }, code === 'crash' ? 'Reload tab' : 'Try again')];
  if (url.startsWith('https:') && await tern.wasUpgraded(hostOf(url))) {
    actions.push(h('button', {
      class: 'btn', onclick: async () => { await tern.allowHttp(hostOf(url)); tab.error = null; renderError(tab); tab.wv.loadURL(url.replace(/^https:/, 'http:')); },
    }, 'Open without encryption'));
  }
  if (code === -130) actions.push(h('button', { class: 'btn', onclick: () => openSheet('tunnel') }, 'Open tunnel panel'));
  tab.view.append(h('div', { class: 'error' },
    h('h1', {}, title), h('p', {}, body(host)),
    url.startsWith('https:') && actions.length > 1 ? h('p', {}, 'Tern tried the encrypted version of this site because HTTPS-only mode is on. You can open the unencrypted version if you trust this network.') : null,
    h('code', {}, `${desc} (${code})`), h('div', { class: 'row' }, actions)));
}

// ---------- workspaces ----------
function switchWorkspace(id) {
  if (id === ws()) return;
  db.activeWorkspace = id;
  saveSoon('activeWorkspace', 100);
  if (!wsTabs(id).length) createTab();
  else activate(activeByWs[id] && tabs.get(activeByWs[id])?.ws === id ? activeByWs[id] : wsTabs(id)[0].id);
}
async function newWorkspace() {
  const name = await ask('Name the new workspace', 'Work');
  if (!name) return;
  const w = { id: 'w' + Date.now().toString(36), name: name.slice(0, 24), color: WS_COLORS[db.workspaces.length % WS_COLORS.length] };
  db.workspaces.push(w);
  saveSoon('workspaces', 100);
  switchWorkspace(w.id);
}
async function renameWorkspace(id = ws()) {
  const w = db.workspaces.find((x) => x.id === id);
  const name = await ask(`Rename “${w.name}”`, w.name);
  if (!name) return;
  w.name = name.slice(0, 24);
  saveSoon('workspaces', 100);
  renderRail();
}
function setIsolation(id, on) {
  const w = db.workspaces.find((x) => x.id === id);
  if (!w) return;
  w.isolated = !!on;
  saveSoon('workspaces', 100);
  for (const t of wsTabs(id)) if (!t.private) remount(t);
  toast(on ? `${w.name} now keeps its own cookies and logins` : `${w.name} now shares cookies with other workspaces`);
  if (sheetKind === 'settings') prefsRefresh();
}
function deleteWorkspace() {
  if (db.workspaces.length < 2) { toast('Tern needs at least one workspace'); return; }
  const id = ws();
  for (const t of wsTabs(id)) { t.view.remove(); tabs.delete(t.id); }
  order = order.filter((x) => tabs.has(x));
  db.workspaces = db.workspaces.filter((w) => w.id !== id);
  saveSoon('workspaces', 100);
  db.activeWorkspace = '';
  switchWorkspace(db.workspaces[0].id);
}
function moveTabToWorkspace(targetId, t = activeTab()) {
  if (!t || targetId === t.ws) return;
  const from = t.ws;
  const rest = wsTabs(from).filter((x) => x !== t);
  t.ws = targetId;
  t.folder = null;
  if (t.wv && partitionFor(t) !== t.partition) { t.wv.remove(); t.wv = null; t.sleeping = true; }
  delete splitByWs[from];
  activeByWs[from] = rest[0]?.id || null;
  if (!rest.length) { db.activeWorkspace = from; createTab(undefined, { background: true, ws: from }); activeByWs[from] = wsTabs(from)[0].id; }
  activate(t.id);
}

// ---------- site rules ----------
function workspaceRuleFor(url) {
  const rules = db.siteWorkspace || {};
  let host = bareHost(hostOf(url));
  while (host) {
    const id = rules[host];
    if (id && db.workspaces.some((w) => w.id === id)) return id;
    const dot = host.indexOf('.');
    if (dot < 0 || host.indexOf('.', dot + 1) < 0) break;
    host = host.slice(dot + 1);
  }
  return null;
}
function setWorkspaceRule(host, id) {
  const rules = { ...(db.siteWorkspace || {}) };
  if (id) rules[host] = id; else delete rules[host];
  db.siteWorkspace = rules;
  saveSoon('siteWorkspace', 100);
}

// ---------- saved sessions ----------
async function saveSession() {
  const list = wsTabs().filter((t) => /^(https?|tern):/.test(t.url) && t.url !== NEWTAB && !t.private);
  if (!list.length) return toast('No pages to save in this workspace');
  const wsName = (db.workspaces.find((w) => w.id === ws()) || {}).name || 'Tabs';
  const name = await ask(`Save ${list.length} tab${list.length > 1 ? 's' : ''} as`, `${wsName}, ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`);
  if (!name) return;
  const entry = { id: 's' + Date.now().toString(36), name: name.slice(0, 60), created: Date.now(), tabs: list.map((t) => ({ url: t.url, title: t.title, pinned: !!t.pinned })) };
  db.savedSessions = [entry, ...(db.savedSessions || [])].slice(0, 50);
  saveSoon('savedSessions', 100);
  toast(`Saved “${entry.name}”`, { label: 'View', run: () => openSheet('sessions') });
}
function openSession(id, inNewWorkspace) {
  const s = (db.savedSessions || []).find((x) => x.id === id);
  if (!s) return;
  let target = ws();
  if (inNewWorkspace) {
    const w = { id: 'w' + Date.now().toString(36), name: s.name.slice(0, 24), color: WS_COLORS[db.workspaces.length % WS_COLORS.length] };
    db.workspaces.push(w);
    saveSoon('workspaces', 100);
    target = w.id;
  }
  // Only the first page loads now; the rest wake when you open them.
  let first = null;
  s.tabs.forEach((st, i) => {
    const t = createTab(st.url, { ws: target, title: st.title, pinned: st.pinned, background: true, sleeping: i > 0 });
    if (!first) first = t;
  });
  if (first) activate(first.id);
  renderRail(); saveSoon('session');
  closeSheet();
}

// ---------- tab previews ----------
// A small card with the page's last picture, shown when you rest the pointer on a tab.
let previewTimer = 0;
async function captureThumb(tab) {
  if (!tab || !tab.wcId || tab.sleeping || tab.private || S.tabPreviews === false) return;
  const b64 = await tern.thumb(tab.wcId).catch(() => null);
  if (b64) { tab.thumb = 'data:image/jpeg;base64,' + b64; tab.thumbAt = Date.now(); }
}
function schedulePreview(tab, el) {
  if (S.tabPreviews === false) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => showPreview(tab, el), $('#tab-preview') && !$('#tab-preview').hidden ? 80 : 550);
}
function showPreview(tab, el) {
  if (!el.isConnected || !tabs.has(tab.id)) return;
  let card = $('#tab-preview');
  if (!card) { card = h('div', { id: 'tab-preview', role: 'tooltip' }); document.body.append(card); }
  const active = tab.id === activeByWs[ws()];
  const img = !active && tab.thumb ? h('img', { src: tab.thumb, alt: '' }) : null;
  card.replaceChildren(...[
    img,
    h('div', { class: 'pv-text' },
      h('div', { class: 'pv-title' }, tab.title || 'New tab'),
      h('div', { class: 'pv-url' }, displayUrl(tab.url) || ''),
      tab.sleeping ? h('div', { class: 'pv-note' }, 'Sleeping to save memory') : null)].filter(Boolean));
  card.classList.toggle('has-img', !!img);
  const r = el.getBoundingClientRect();
  const right = document.body.classList.contains('rail-right');
  card.hidden = false;
  if (document.body.classList.contains('tabs-top')) {
    card.style.top = (r.bottom + 6) + 'px';
    card.style.left = Math.max(8, Math.min(r.left, innerWidth - card.offsetWidth - 8)) + 'px';
    return;
  }
  const top = Math.min(r.top, innerHeight - card.offsetHeight - 8);
  card.style.top = Math.max(8, top) + 'px';
  card.style.left = right ? (r.left - card.offsetWidth - 8) + 'px' : (r.right + 8) + 'px';
}
function hidePreview() {
  clearTimeout(previewTimer);
  const card = $('#tab-preview');
  if (card) card.hidden = true;
}

// ---------- custom keyboard shortcuts ----------
const SHORTCUT_NAMES = {
  palette: 'Command palette', address: 'Address bar', newTab: 'New tab', privateTab: 'New private tab', closeTab: 'Close tab',
  reopenTab: 'Reopen closed tab', nextTab: 'Next tab', prevTab: 'Previous tab', newWindow: 'New window', privateWindow: 'New private window',
  nextWorkspace: 'Next workspace', prevWorkspace: 'Previous workspace', split: 'Split view', focusMode: 'Focus mode', sidebar: 'Sidebar',
  find: 'Find in page', reload: 'Reload', hardReload: 'Reload without cache', back: 'Back', forward: 'Forward',
  zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomReset: 'Reset zoom', print: 'Print', bookmark: 'Bookmark this page', bookmarks: 'Bookmarks',
  savePage: 'Save page', viewSource: 'View source', mute: 'Mute tab', reader: 'Reader view', screenshot: 'Screenshot', copyUrl: 'Copy link',
  shields: 'Shields', downloads: 'Downloads', history: 'History', settings: 'Settings', clearData: 'Clear browsing data',
  fullscreen: 'Full screen', devtools: 'Developer tools', notes: 'Notes for this site', share: 'Share page', readLater: 'Add to reading list', readLaterClose: 'Save to reading list and close', readingList: 'Reading list',
};
function prettyCombo(c) {
  if (!c) return 'None';
  const mac = tern.platform === 'darwin';
  return (c.match(/[^+]+|\+$/g) || []).map((p) => ({ ctrl: mac ? '⌘' : 'Ctrl', alt: mac ? '⌥' : 'Alt', shift: mac ? '⇧' : 'Shift', arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓', ' ': 'Space', delete: 'Del', escape: 'Esc' }[p] || (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))).join(mac ? '' : '+');
}
function comboFromEvent(e) {
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey && e.key !== '+') parts.push('shift');
  parts.push(e.key.toLowerCase());
  return parts.join('+');
}
function recordShortcut(id, btn, defaults) {
  btn.textContent = 'Press keys…';
  btn.classList.add('recording');
  tern.recordShortcuts(true);
  const done = (combo) => {
    removeEventListener('keydown', onKey, true);
    tern.recordShortcuts(false);
    if (combo === undefined) return refreshShortcuts();
    const custom = { ...(S.shortcuts || {}) };
    const all = { ...Object.fromEntries(defaults.map(([i, c]) => [c, i])) };
    for (const [i, c] of Object.entries(custom)) { for (const [k, v] of Object.entries(all)) if (v === i) delete all[k]; if (c) all[c] = i; }
    const clash = combo && all[combo] && all[combo] !== id ? all[combo] : null;
    if (clash) custom[clash] = '';   // the other command loses this key
    custom[id] = combo;
    updateSettings({ shortcuts: custom });
    if (clash) toast(`${prettyCombo(combo)} moved from ${SHORTCUT_NAMES[clash] || clash}`);
    refreshShortcuts();
  };
  const onKey = (e) => {
    e.preventDefault(); e.stopPropagation();
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey) return done(undefined);
    if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey) return done('');
    const combo = comboFromEvent(e);
    // Plain letters would break typing in pages.
    if (!/^(ctrl|alt)\+/.test(combo) && !/^(shift\+)?f\d{1,2}$/.test(combo)) { btn.textContent = 'Add Ctrl or Alt'; return; }
    done(combo);
  };
  addEventListener('keydown', onKey, true);
}

// ---------- windows ----------
function applyStoreChange({ key, value }) {
  db[key] = value;
  if (key === 'settings') { S = db.settings; applyAppearance(); renderTunnel(); }
  if (key === 'workspaces' && !db.workspaces.some((w) => w.id === ws())) db.activeWorkspace = db.workspaces[0].id;
  if (['workspaces', 'folders', 'settings'].includes(key)) renderRail();
  if (key === 'panels') renderPanels();
  if (['bookmarks', 'shieldsOff', 'settings'].includes(key)) refreshToolbar();
  if (key === 'siteCSS' || key === 'siteDark') for (const t of tabs.values()) applySiteStyle(t);
  if (key === 'siteZoom') for (const t of tabs.values()) applySiteZoom(t);
  if (sheetKind && ['settings', 'bookmarks', 'keywords', 'style'].includes(sheetKind)) openSheet(sheetKind, true);
}
function moveToNewWindow(tab = activeTab()) {
  if (!tab || !tab.url) return;
  tern.newWindow(tab.url, tab.private);
  closeTab(tab.id);
}

// ---------- drag a tab onto the page to split ----------
function showSplitDrop(tab) {
  if (tab.id === activeByWs[ws()]) return;
  let z = document.getElementById('split-drop');
  if (!z) {
    z = h('div', { id: 'split-drop' }, h('span', {}, 'Drop to open in split view'));
    z.addEventListener('dragover', (e) => { e.preventDefault(); z.classList.add('over'); });
    z.addEventListener('dragleave', () => z.classList.remove('over'));
    z.addEventListener('drop', (e) => {
      e.preventDefault();
      const t = tabs.get(Number(e.dataTransfer.getData('text/tern-tab')));
      hideSplitDrop();
      if (t) splitWith(t);
    });
    $('#views').append(z);
  }
  z.hidden = false;
}
function hideSplitDrop() { const z = document.getElementById('split-drop'); if (z) { z.hidden = true; z.classList.remove('over'); } }

// ---------- tab actions ----------
function toggleMute(tab = activeTab()) {
  if (!tab) return;
  tab.muted = !tab.muted;
  try { tab.wv?.setAudioMuted(tab.muted); } catch {}
  renderTabRow(tab);
}
const PIP_JS = `(() => { if (document.pictureInPictureElement) return document.exitPictureInPicture();
  const v = [...document.querySelectorAll('video')].filter((x) => x.readyState > 0).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!v) return 'none'; return v.requestPictureInPicture().then(() => 'ok'); })()`;
function pictureInPicture() {
  call((wv) => wv.executeJavaScript(PIP_JS, true).then((r) => { if (r === 'none') toast('There’s no video on this page'); }).catch(() => toast('This video can’t play in picture-in-picture')));
}
function autoPip(tab) {
  // Only for videos that are playing and big enough to matter; audio stays where it is.
  const js = `(() => { if (document.pictureInPictureElement) return 'already';
    const v = [...document.querySelectorAll('video')].find((x) => !x.paused && x.readyState > 1 && x.clientWidth > 200 && !x.disablePictureInPicture);
    if (!v) return 'none'; return v.requestPictureInPicture().then(() => 'ok', () => 'fail'); })()`;
  tab.wv.executeJavaScript(js, true).then((r) => { if (r === 'ok') tab.autoPipped = true; }).catch(() => {});
}
function translatePage() {
  const t = activeTab();
  if (!t || !/^https?:/.test(t.url)) return;
  const lang = (navigator.language || 'en').split('-')[0];
  createTab(`https://translate.google.com/translate?sl=auto&tl=${lang}&u=${encodeURIComponent(t.url)}`, { after: t.id });
}
function viewSource() { const t = activeTab(); if (t && /^https?:/.test(t.url)) createTab('view-source:' + t.url, { after: t.id }); }
function savePage() { const t = activeTab(); if (t && t.wcId) tern.savePage(t.wcId); }
function splitWith(tab) {
  const cur = activeTab();
  if (!cur || cur.id === tab.id) return;
  splitByWs[ws()] = { left: cur.id, right: tab.id };
  if (tab.sleeping) mount(tab);
  activeByWs[ws()] = tab.id;
  renderViews(); renderRail(); refreshToolbar();
}

async function tabMenu(tab) {
  const others = db.workspaces.filter((w) => w.id !== tab.ws);
  const list = wsTabs(tab.ws);
  const id = await tern.popupMenu([
    { id: 'reload', label: 'Reload' },
    { id: 'dup', label: 'Duplicate tab' },
    { id: 'pin', label: tab.pinned ? 'Unpin tab' : 'Pin tab' },
    { id: 'mute', label: tab.muted ? 'Unmute tab' : 'Mute tab' },
    { id: 'split', label: 'Open in split view', enabled: tab.id !== activeByWs[ws()] },
    { type: 'separator' },
    { id: 'bookmark', label: isBookmarked(tab.url) ? 'Remove bookmark' : 'Bookmark tab', enabled: /^https?:/.test(tab.url) },
    { id: 'copy', label: 'Copy address' },
    { id: 'readLater', label: 'Add to reading list', enabled: /^https?:/.test(tab.url) },
    { label: 'Add to folder', submenu: [
      ...(db.folders || []).filter((f) => f.ws === tab.ws && f.id !== tab.folder).map((f) => ({ id: 'folder:' + f.id, label: f.name })),
      { id: 'newFolder', label: 'New folder…' },
    ] },
    ...(tab.folder ? [{ id: 'unfolder', label: 'Remove from folder' }] : []),
    { id: 'newWindow', label: 'Move to new window' },
    ...(others.length ? [{ label: 'Move to workspace', submenu: others.map((w) => ({ id: 'move:' + w.id, label: w.name })) }] : []),
    { type: 'separator' },
    { id: 'sleep', label: 'Put tab to sleep', enabled: !tab.sleeping && !visibleIds().includes(tab.id) },
    { id: 'closeOthers', label: 'Close other tabs', enabled: list.length > 1 },
    { id: 'closeBelow', label: 'Close tabs below', enabled: list.indexOf(tab) < list.length - 1 },
    { id: 'close', label: 'Close tab' },
  ]);
  if (!id) return;
  if (id.startsWith('move:')) return moveTabToWorkspace(id.slice(5), tab);
  if (id.startsWith('folder:')) { tab.folder = id.slice(7); tab.pinned = false; const f = db.folders.find((x) => x.id === tab.folder); if (f) f.open = true; saveSoon('folders', 100); saveSoon('session'); return renderRail(); }
  if (id === 'newFolder') return newFolder(tab);
  if (id === 'newWindow') return moveToNewWindow(tab);
  if (id === 'unfolder') { tab.folder = null; saveSoon('session'); return renderRail(); }
  ({
    reload: () => { if (tab.wv && tab.wcId) tab.wv.reload(); else activate(tab.id); },
    dup: () => createTab(tab.url, { after: tab.id, private: tab.private, ws: tab.ws }),
    pin: () => { tab.pinned = !tab.pinned; if (tab.pinned) tab.folder = null; renderRail(); saveSoon('session'); },
    mute: () => toggleMute(tab),
    split: () => splitWith(tab),
    bookmark: () => { if (isBookmarked(tab.url)) db.bookmarks = db.bookmarks.filter((b) => b.url !== tab.url); else db.bookmarks.unshift({ url: tab.url, title: tab.title, added: Date.now() }); saveSoon('bookmarks', 100); refreshToolbar(); },
    copy: () => tern.copyText(tab.url).then(() => toast('Address copied')),
    readLater: () => addToReadingList(tab),
    sleep: () => sleepTab(tab),
    closeOthers: () => { for (const t of list) if (t !== tab && !t.pinned) closeTab(t.id); },
    closeBelow: () => { for (const t of list.slice(list.indexOf(tab) + 1)) if (!t.pinned) closeTab(t.id); },
    close: () => closeTab(tab.id),
  })[id]?.();
}

// ---------- peek: preview a link in a floating card ----------
let peek = null;
function openPeek(url, opener) {
  closePeek();
  const src = opener || activeTab();
  const wv = document.createElement('webview');
  const part = src ? (src.partition || partitionFor(src)) : 'persist:tern';
  wv.setAttribute('partition', part);
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('src', url);
  const title = h('span', { class: 'peek-title' }, hostOf(url));
  const state = { url };
  wv.addEventListener('page-title-updated', (e) => { title.textContent = e.title; });
  wv.addEventListener('did-navigate', (e) => { state.url = e.url; });
  const take = (fn) => () => { const u = state.url; closePeek(); fn(u); };
  const el = h('div', { id: 'peek', onmousedown: (e) => { if (e.target.id === 'peek') closePeek(); } },
    h('div', { class: 'peek-card' },
      h('div', { class: 'peek-bar' }, title,
        h('div', { class: 'peek-actions' },
          h('button', { class: 'btn small', onclick: take((u) => createTab(u, { after: activeByWs[ws()] })) }, 'Open in new tab'),
          h('button', { class: 'btn small', onclick: take((u) => toggleSplit(u)) }, 'Open in split view'),
          h('button', { class: 'icon small', title: 'Close (Esc)', onclick: closePeek }, icon('close')))),
      wv));
  document.body.append(el);
  peek = { el, state };
  tern.setPeek(true);
}
function closePeek() {
  if (!peek) return;
  peek.el.remove(); peek = null;
  tern.setPeek(false);
  activeTab()?.wv?.focus();
}

// ---------- HTTP sign-in ----------
function showAuth(req) {
  const user = h('input', { type: 'text', autocomplete: 'username', spellcheck: 'false' });
  const pass = h('input', { type: 'password', autocomplete: 'current-password' });
  let done = false;
  const finish = (ok) => { if (done) return; done = true; tern.answerAuth(req.id, ok ? user.value : null, ok ? pass.value : null); el.remove(); };
  const el = h('div', { class: 'modal' },
    h('form', { class: 'modal-box', onsubmit: (e) => { e.preventDefault(); finish(true); } },
      h('h2', {}, req.isProxy ? 'Sign in to the tunnel server' : 'Sign in to ' + req.host),
      h('p', { class: 'note' }, req.isProxy ? `${req.host} needs a username and password.` : `${req.host} needs a username and password${req.realm ? ' for “' + req.realm + '”' : ''}.`
        + (/^http:/.test(req.url || '') ? ' This connection isn’t encrypted, so others on the network could see them.' : '')),
      h('label', {}, 'Username', user), h('label', {}, 'Password', pass),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => finish(false) }, 'Cancel'), h('button', { type: 'submit', class: 'btn primary' }, 'Sign in'))));
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') finish(false); });
  document.body.append(el);
  user.focus();
}

// ---------- media player in the sidebar ----------
let mediaTabId = null;
const MEDIA_JS = (play) => `(() => {
  const all = [...document.querySelectorAll('video, audio')];
  if (${play}) { const m = window.__ternPaused || all.find((x) => x.paused && x.currentTime > 0) || all[0]; if (m) m.play(); return !!m; }
  const playing = all.filter((x) => !x.paused);
  playing.forEach((x) => x.pause());
  if (playing[0]) window.__ternPaused = playing[0];
  return playing.length > 0;
})()`;
function renderMedia() {
  const box = $('#media');
  const t = mediaTabId && tabs.get(mediaTabId);
  if (!t || !t.wv || (!t.playing && !t.mediaPausedByUs) || visibleIds().includes(t.id)) { box.hidden = true; return; }
  box.hidden = false;
  box.replaceChildren(
    h('button', { class: 'media-info', title: 'Go to tab', onclick: () => { if (t.ws !== ws()) switchWorkspace(t.ws); activate(t.id); } },
      favEl(t), h('span', { class: 'media-text' }, h('span', { class: 'media-title' }, t.title || 'Playing'), h('span', { class: 'media-host' }, hostOf(t.url).replace(/^www\./, '')))),
    h('button', { class: 'icon small', title: t.playing ? 'Pause' : 'Play', onclick: () => {
      t.mediaPausedByUs = t.playing;
      t.wv.executeJavaScript(MEDIA_JS(!t.playing), true).catch(() => {});
    } }, icon(t.playing ? 'pause2' : 'play2')),
    h('button', { class: 'icon small' + (t.muted ? ' on' : ''), title: t.muted ? 'Unmute' : 'Mute', onclick: () => { toggleMute(t); renderMedia(); } }, icon(t.muted ? 'mute' : 'volume')),
    h('button', { class: 'icon small', title: 'Hide', onclick: () => { t.mediaPausedByUs = false; mediaTabId = null; renderMedia(); } }, icon('close')));
}

// ---------- recently closed ----------
async function closedMenu() {
  if (!closed.length) return toast('No recently closed tabs');
  const recent = closed.slice(-12).reverse();
  const id = await tern.popupMenu(recent.map((c, i) => ({ id: String(i), label: (c.title || c.url).slice(0, 70) })));
  if (id === null || id === undefined) return;
  const c = recent[Number(id)];
  closed.splice(closed.lastIndexOf(c), 1);
  createTab(c.url, { title: c.title, ws: db.workspaces.some((w) => w.id === c.ws) ? c.ws : ws() });
}
function cycleWorkspace(dir) {
  const i = db.workspaces.findIndex((w) => w.id === ws());
  const next = db.workspaces[(i + dir + db.workspaces.length) % db.workspaces.length];
  if (next && next.id !== ws()) { switchWorkspace(next.id); toast(next.name); }
}

// ---------- passwords ----------
async function keyMenu() {
  const t = activeTab();
  if (!t) return;
  let origin = '';
  try { origin = new URL(t.url).origin; } catch {}
  const list = origin ? await tern.passwords.list(origin) : [];
  const id = await tern.popupMenu([
    ...(list.length ? list.map((l) => ({ id: 'fill:' + l.id, label: 'Fill ' + (l.username || 'saved password') })) : [{ label: 'No saved passwords for this site', enabled: false }]),
    { type: 'separator' },
    { id: 'manage', label: 'Manage passwords' },
  ]);
  if (!id) return;
  if (id === 'manage') return openSheet('passwords');
  if (id.startsWith('fill:') && t.wcId) {
    const ok = await tern.passwords.fill(t.wcId, id.slice(5));
    if (!ok) toast('Couldn’t find the password field on this page');
  }
}
function offerSave(req) {
  const host = hostOf(req.origin).replace(/^www\./, '');
  const who = req.username ? ` for ${req.username}` : '';
  toast(`${req.update ? 'Update' : 'Save'} password${who} on ${host}?`, [
    { label: req.update ? 'Update' : 'Save', run: async () => { if (await tern.passwords.save(req.id)) toast('Password saved'); } },
    { label: 'Never for this site', run: () => tern.passwords.never(req.id) },
  ], 15000);
}

// ---------- per-site shields ----------
const bareHost = (h) => (h || '').toLowerCase().replace(/^www\./, '');
function shieldsOff(host) {
  const list = db.shieldsOff || [];
  let h = bareHost(host);
  while (h) { if (list.includes(h)) return h; const i = h.indexOf('.'); if (i < 0) break; h = h.slice(i + 1); }
  return '';
}
async function setSiteShields(host, on) {
  host = on ? shieldsOff(host) : bareHost(host);
  if (!host) return;
  await tern.setSiteShields(host, on);
  const list = new Set(db.shieldsOff || []);
  if (on) list.delete(host); else list.add(host);
  db.shieldsOff = [...list];
  for (const t of tabs.values()) if (bareHost(hostOf(t.url)).endsWith(host) && t.wv && t.wcId) t.wv.reload();
  toast(on ? `Shields are on for ${host}` : `Shields are off for ${host}. Malware and HTTPS protection still apply.`);
  refreshToolbar();
}

// ---------- site styles and dark pages ----------
const DARK_CSS = 'html{filter:invert(.92) hue-rotate(180deg)!important;background:#fff!important}img,video,picture,canvas,iframe,svg image,[style*="background-image"]{filter:invert(1) hue-rotate(180deg)!important}';
async function applySiteStyle(tab, preview) {
  if (!tab.wv || !tab.wcId) return;
  const host = bareHost(hostOf(tab.url));
  const css = (preview !== undefined ? preview : (db.siteCSS || {})[host] || '') + ((db.siteDark || []).includes(host) ? DARK_CSS : '');
  try {
    if (tab.cssKey) { await tab.wv.removeInsertedCSS(tab.cssKey); tab.cssKey = null; }
    if (css && /^https?:/.test(tab.url)) tab.cssKey = await tab.wv.insertCSS(css);
  } catch {}
}
function toggleDarkPage() {
  const t = activeTab();
  const host = t && bareHost(hostOf(t.url));
  if (!host) return;
  const list = new Set(db.siteDark || []);
  const on = !list.has(host);
  if (on) list.add(host); else list.delete(host);
  db.siteDark = [...list];
  saveSoon('siteDark', 100);
  for (const x of tabs.values()) if (bareHost(hostOf(x.url)) === host) applySiteStyle(x);
  toast(on ? `${host} now shows dark` : `${host} shows its own colours`);
}

// ---------- web panels ----------
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
let openPanelId = null;
const panelViews = new Map(); // id -> webview, kept alive while Tern runs
function renderPanels() {
  const strip = $('#panel-strip');
  strip.replaceChildren(
    ...(db.panels || []).map((p) => {
      const img = h('img', { src: `https://${hostOf(p.url)}/favicon.ico`, alt: '' });
      const b = h('button', { class: 'panel-btn' + (p.id === openPanelId ? ' on' : ''), title: p.title || hostOf(p.url),
        onclick: () => togglePanel(p.id),
        oncontextmenu: async (e) => {
          e.preventDefault();
          const id = await tern.popupMenu([{ id: 'reload', label: 'Reload panel' }, { id: 'tab', label: 'Open in a tab' }, { type: 'separator' }, { id: 'remove', label: 'Remove panel' }]);
          if (id === 'reload') panelViews.get(p.id)?.reload();
          if (id === 'tab') createTab(p.url);
          if (id === 'remove') removePanel(p.id);
        } }, img);
      img.onerror = () => { img.remove(); b.textContent = (hostOf(p.url).replace(/^www\./, '')[0] || '?').toUpperCase(); };
      return b;
    }),
    h('button', { class: 'panel-btn add', title: 'Add a web panel', onclick: addPanel }, icon('plus')));
}
async function addPanel() {
  const t = activeTab();
  const suggestion = t && /^https?:/.test(t.url) ? t.url : '';
  const raw = await ask('Web panel address', suggestion);
  const url = raw && toUrl(raw);
  if (!url || !/^https?:/.test(url)) return;
  const p = { id: 'p' + Date.now().toString(36), url, title: hostOf(url).replace(/^www\./, '') };
  db.panels = [...(db.panels || []), p];
  saveSoon('panels', 100);
  renderPanels();
  togglePanel(p.id);
}
function removePanel(id) {
  if (openPanelId === id) closePanel();
  panelViews.get(id)?.remove(); panelViews.delete(id);
  db.panels = (db.panels || []).filter((p) => p.id !== id);
  saveSoon('panels', 100);
  renderPanels();
}
function closePanel() {
  openPanelId = null;
  const box = document.getElementById('panel');
  if (box) box.hidden = true;
  renderPanels();
}
function togglePanel(id) {
  if (openPanelId === id) return closePanel();
  const p = (db.panels || []).find((x) => x.id === id);
  if (!p) return;
  let box = document.getElementById('panel');
  if (!box) {
    box = h('div', { id: 'panel' },
      h('div', { class: 'panel-bar' }, h('span', { class: 'panel-title' }),
        h('button', { class: 'icon small', title: 'Open in a tab', onclick: () => { const v = panelViews.get(openPanelId); if (v) createTab(v.getURL()); } }, icon('plus')),
        h('button', { class: 'icon small', title: 'Close panel (Esc)', onclick: closePanel }, icon('close'))),
      h('div', { class: 'panel-body' }));
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });
    document.body.append(box);
  }
  box.hidden = false;
  box.querySelector('.panel-title').textContent = p.title || hostOf(p.url);
  let wv = panelViews.get(id);
  if (!wv) {
    wv = document.createElement('webview');
    wv.setAttribute('partition', 'persist:tern');
    wv.setAttribute('useragent', MOBILE_UA);
    wv.setAttribute('src', p.url);
    wv.addEventListener('page-title-updated', (e) => { if (openPanelId === id) box.querySelector('.panel-title').textContent = e.title; });
    panelViews.set(id, wv);
    box.querySelector('.panel-body').append(wv);
  }
  for (const [k, v] of panelViews) v.classList.toggle('shown', k === id);
  openPanelId = id;
  renderPanels();
  setTimeout(() => wv.focus(), 50);
}

// ---------- reader view, screenshots, links ----------
async function toggleReader(tab = activeTab()) {
  if (!tab || !tab.wcId || !/^https?:/.test(tab.url)) return;
  const r = await tern.toggleReader(tab.wcId, { theme: resolvedTheme(), font: S.readerFont, size: S.readerSize });
  if (r === 'none') { toast('Reader view isn’t available on this page'); return; }
  tab.reader = r === 'on';
  refreshToolbar();
}
async function screenshot(full) {
  const t = activeTab();
  if (!t || !t.wcId) return;
  toast(full ? 'Capturing the whole page…' : 'Capturing…');
  const file = await tern.screenshot(t.wcId, full);
  if (!file) return toast('Couldn’t capture this page');
  toast('Screenshot copied and saved', { label: 'Show', run: () => tern.showDownload(file) });
}
function copyUrl(markdown) {
  const t = activeTab();
  if (!t || !t.url) return;
  const text = markdown ? `[${(t.title || t.url).replace(/[[\]]/g, '')}](${t.url})` : t.url;
  tern.copyText(text).then(() => toast(markdown ? 'Markdown link copied' : 'Link copied'));
}
// ---------- extensions ----------
let extList = [];
async function refreshExtensions(list) {
  extList = list || await tern.ext.list();
  refreshToolbar();
  if (sheetKind === 'extensions') openSheet('extensions', true);
}
async function loadUnpackedExtension() {
  const r = await tern.ext.loadUnpacked();
  if (r && r.ok) toast(`Loaded ${r.name}`);
  else if (r && r.error) toast(r.error);
}
const WEB_STORE = 'https://chromewebstore.google.com/';

// ---------- reading list and tab archive ----------
function addToReadingList(tab = activeTab(), closeAfter = false) {
  if (!tab || !/^https?:/.test(tab.url)) return;
  const list = (db.readingList || []).filter((r) => r.url !== tab.url);
  db.readingList = [{ url: tab.url, title: tab.title || tab.url, added: Date.now(), read: false }, ...list].slice(0, 500);
  saveSoon('readingList', 100);
  toast(closeAfter ? 'Saved to your reading list and closed' : 'Added to your reading list');
  if (closeAfter) closeTab(tab.id);
}
function archiveStaleTabs() {
  const days = Number(S.archiveAfterDays) || 0;
  if (!days || !PRIMARY) return;
  const cutoff = Date.now() - days * 86400000;
  const vis = visibleIds();
  const stale = [...tabs.values()].filter((t) => !t.private && !t.pinned && !t.audible && !vis.includes(t.id) && t.id !== activeByWs[t.ws] && t.lastActive < cutoff && /^https?:/.test(t.url));
  if (!stale.length) return;
  db.archivedTabs = [...stale.map((t) => ({ url: t.url, title: t.title, ws: t.ws, archived: Date.now() })), ...(db.archivedTabs || [])].slice(0, 300);
  saveSoon('archivedTabs', 100);
  for (const t of stale) closeTab(t.id);
  toast(`Archived ${stale.length} tab${stale.length === 1 ? '' : 's'} you hadn’t used in ${days} day${days === 1 ? '' : 's'}`);
}

// ---------- notes ----------
const noteKey = (url) => bareHost(hostOf(url || ''));
const noteFor = (url) => { const k = noteKey(url); return k && (db.notes || {})[k]; };
function setNote(host, text) {
  const notes = { ...(db.notes || {}) };
  if (text.trim()) notes[host] = { text, updated: Date.now() }; else delete notes[host];
  db.notes = notes;
  saveSoon('notes', 400);
  refreshToolbar();
}
function openNotes() {
  const t = activeTab();
  if (t && t.private) { toast('Notes aren’t saved in private tabs'); return; }
  openSheet('notes');
}

function closeDuplicates() {
  const seen = new Set();
  let n = 0;
  for (const t of wsTabs()) {
    if (seen.has(t.url) && !t.pinned && !visibleIds().includes(t.id)) { closeTab(t.id); n++; }
    else seen.add(t.url);
  }
  toast(n ? `Closed ${n} duplicate tab${n === 1 ? '' : 's'}` : 'No duplicate tabs');
}
let updateState = { phase: 'idle' };   // idle · downloading · ready
async function checkUpdates(manual) {
  if (updateState.phase === 'ready') return offerRestart();
  const r = await tern.checkUpdates();
  if (r.error) { if (manual) toast('Couldn’t check for updates'); return; }
  if (!r.available) { if (manual) toast(`Tern ${r.current} is the latest version`); return; }
  updateState.latest = r.latest;
  if (!r.canInstall) {
    // This build can't replace itself: offer the right file for this computer.
    return toast(`Tern ${r.latest} is available`, [{ label: 'Download', run: () => createTab(r.download || r.url) }, { label: 'What’s new', run: () => createTab(r.url) }], 12000);
  }
  if (S.autoInstallUpdates !== false && !manual) return startUpdate(true);
  toast(`Tern ${r.latest} is available`, [{ label: 'Update', run: () => startUpdate(false) }, { label: 'What’s new', run: () => createTab(r.url) }], 12000);
}
async function startUpdate(quiet) {
  if (updateState.phase !== 'idle') return;
  updateState.phase = 'downloading';
  updateState.quiet = quiet;
  if (!quiet) toast(`Downloading Tern ${updateState.latest}…`);
  const r = await tern.downloadUpdate();
  if (r.error) { updateState.phase = 'idle'; if (!quiet) toast(`Couldn’t download the update: ${r.error}`); }
}
function offerRestart() {
  toast(`Tern ${updateState.latest || ''} is ready to install`.replace('  ', ' '), [{ label: 'Restart to update', run: installUpdate }], 15000);
}
async function installUpdate() {
  saveSoon('session', 0);
  await new Promise((r) => setTimeout(r, 300));
  tern.installUpdate();
}
tern.on.updateProgress(({ percent }) => {
  updateState.percent = percent;
  if (!updateState.quiet && percent % 25 === 0 && percent > 0 && percent < 100) toast(`Downloading update: ${percent}%`);
  renderUpdateStatus();
});
tern.on.updateReady(({ version }) => {
  updateState = { phase: 'ready', latest: version };
  offerRestart();
  renderUpdateStatus();
});
tern.on.updateError(({ message }) => {
  const quiet = updateState.quiet;
  updateState.phase = 'idle';
  if (!quiet) toast(`Update failed: ${message}`);
  renderUpdateStatus();
});
function updateStatusText() {
  if (updateState.phase === 'downloading') return `Downloading Tern ${updateState.latest || ''}… ${updateState.percent || 0}%`;
  if (updateState.phase === 'ready') return `Tern ${updateState.latest} is downloaded and installs when you restart.`;
  return '';
}
function renderUpdateStatus() {
  const el = document.getElementById('update-status');
  if (!el) return;
  el.textContent = updateStatusText();
  const btn = document.getElementById('update-restart');
  if (btn) btn.hidden = updateState.phase !== 'ready';
}

// ---------- split view ----------
function toggleSplit(url) {
  const sp = split();
  if (sp && !url) { delete splitByWs[ws()]; renderViews(); renderRail(); return; }
  const cur = activeTab();
  if (!cur) return;
  let other;
  if (url) other = createTab(url, { background: true, after: cur.id });
  else other = wsTabs().filter((t) => t.id !== cur.id).sort((a, b) => b.lastActive - a.lastActive)[0] || createTab(NEWTAB, { background: true, after: cur.id });
  splitByWs[ws()] = { left: cur.id, right: other.id };
  if (other.sleeping) mount(other);
  activeByWs[ws()] = other.id;
  renderViews(); renderRail(); refreshToolbar();
}
function swapSplit() {
  const sp = split();
  if (sp) { [sp.left, sp.right] = [sp.right, sp.left]; renderViews(); }
}

// ---------- address (the sidebar pill opens the floating bar) ----------
function openAddress() {
  const t = activeTab();
  openPalette(t ? displayUrl(t.url) : '', { select: true });
}
function bindUrlbar() {
  const bar = $('#urlbar');
  bar.addEventListener('click', (e) => { if (!e.target.closest('button')) openAddress(); });
  bar.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAddress(); } });
}

// ---------- palette ----------
function score(nq, title, url) {
  if (!nq) return 1;
  const t = norm(title); const u = norm(url);
  let s = 0;
  for (const w of nq.split(/\s+/).filter(Boolean)) {
    const i = t.indexOf(w);
    if (i >= 0) s += 10 + (i === 0 || t[i - 1] === ' ' ? 6 : 0);
    else if (u.includes(w)) s += 4;
    else return 0;
  }
  return s;
}
const initials = (s) => norm(s).split(/[\s-]+/).map((w) => w[0]).join('');

const COMMANDS = () => [
  ['New tab', 'Ctrl+T', () => createTab()],
  ['New private tab', 'Ctrl+Shift+N', () => createTab(NEWTAB, { private: true })],
  ['Close tab', 'Ctrl+W', () => closeTab(activeByWs[ws()])],
  ['Reopen closed tab', 'Ctrl+Shift+T', reopenTab],
  ['New window', 'Ctrl+N', () => tern.newWindow()],
  ['New private window', 'Ctrl+Shift+P', () => tern.newWindow('', true)],
  ['Move tab to new window', '', () => moveToNewWindow()],
  ['Recently closed tabs…', '', closedMenu],
  ['Next workspace', 'Ctrl+Alt+→', () => cycleWorkspace(1)],
  ['Previous workspace', 'Ctrl+Alt+←', () => cycleWorkspace(-1)],
  [S.railRight ? 'Move sidebar to the left' : 'Move sidebar to the right', '', () => updateSettings({ railRight: !S.railRight })],
  ['Duplicate tab', '', () => { const t = activeTab(); if (t) createTab(t.url, { after: t.id, private: t.private }); }],
  [activeTab()?.pinned ? 'Unpin tab' : 'Pin tab', '', () => { const t = activeTab(); if (t) { t.pinned = !t.pinned; renderRail(); saveSoon('session'); } }],
  ['Close other tabs', '', () => { const a = activeByWs[ws()]; for (const t of wsTabs()) if (t.id !== a && !t.pinned) closeTab(t.id); }],
  ['Toggle split view', 'Ctrl+\\', () => toggleSplit()],
  ['Swap split panes', '', swapSplit],
  ['Toggle focus mode', 'Ctrl+Shift+F', toggleFocus],
  ['Toggle sidebar', 'Ctrl+B', toggleSidebar],
  [activeTab()?.muted ? 'Unmute tab' : 'Mute tab', 'Ctrl+M', () => toggleMute()],
  ['Picture-in-picture', '', pictureInPicture],
  ['Translate page (opens Google Translate)', '', translatePage],
  [activeTab()?.reader ? 'Close reader view' : 'Reader view', 'Ctrl+Alt+R', () => toggleReader()],
  ['Screenshot of visible area', 'Ctrl+Shift+E', () => screenshot(false)],
  ['Screenshot of whole page', '', () => screenshot(true)],
  ['Copy link', 'Ctrl+Shift+C', () => copyUrl(false)],
  ['Copy link as Markdown', '', () => copyUrl(true)],
  ['Share page (QR code)', 'Ctrl+Alt+S', () => openSheet('share')],
  ['Extensions', '', () => openSheet('extensions')],
  ['Add to reading list', 'Ctrl+Alt+L', () => addToReadingList()],
  ['Save to reading list and close tab', 'Ctrl+Alt+Shift+L', () => addToReadingList(activeTab(), true)],
  ['Reading list', '', () => openSheet('reading')],
  ['Archived tabs', '', () => openSheet('archived')],
  ['Get extensions from the Chrome Web Store', '', () => createTab(WEB_STORE + 'category/extensions')],
  ['Load extension from folder…', '', loadUnpackedExtension],
  ['Notes for this site', 'Ctrl+Alt+N', openNotes],
  ['All notes', '', () => openSheet('notes')],
  ['Close duplicate tabs', '', closeDuplicates],
  [activeTab() && shieldsOff(hostOf(activeTab().url)) ? 'Turn shields on for this site' : 'Turn shields off for this site', '', () => { const t = activeTab(); if (t && /^https?:/.test(t.url)) setSiteShields(hostOf(t.url), !!shieldsOff(hostOf(t.url))); }],
  ['Edit this site’s style', '', () => openSheet('style')],
  [(db.siteDark || []).includes(bareHost(hostOf(activeTab()?.url || ''))) ? 'Show this site in its own colours' : 'Make this site dark', '', toggleDarkPage],
  ['Add a web panel', '', addPanel],
  ['Passwords', '', () => openSheet('passwords')],
  ['New tab folder', '', () => newFolder(activeTab())],
  ['Manage search shortcuts', '', () => openSheet('keywords')],
  ['Check for updates', '', () => checkUpdates(true)],
  ['Save page as…', 'Ctrl+S', savePage],
  ['View page source', 'Ctrl+U', viewSource],
  ['Peek current page in a new tab', '', () => { const t = activeTab(); if (t) openPeek(t.url, t); }],
  ['Site information', '', () => openSheet('site')],
  ['Clear browsing data…', 'Ctrl+Shift+Del', () => openSheet('clear')],
  ['Import bookmarks…', '', () => openSheet('bookmarks')],
  ['Export bookmarks…', '', () => tern.exportBookmarks(db.bookmarks).then((ok) => ok && toast('Bookmarks exported'))],
  ['Make Tern the default browser', '', () => tern.makeDefault()],
  [(db.workspaces.find((w) => w.id === ws()) || {}).isolated ? 'Share cookies with other workspaces' : 'Isolate this workspace’s cookies', '', () => { const w = db.workspaces.find((x) => x.id === ws()); setIsolation(w.id, !w.isolated); }],
  ['Theme: Auto (match system)', '', () => updateSettings({ theme: 'auto' })],
  ['Theme: Midnight', '', () => updateSettings({ theme: 'midnight' })],
  ['Sleep inactive tabs now', '', () => { for (const t of tabs.values()) sleepTab(t); toast('Inactive tabs are asleep'); }],
  ['Bookmark this page', 'Ctrl+D', toggleBookmark],
  ['Copy page address', '', () => { const t = activeTab(); if (t) tern.copyText(t.url).then(() => toast('Address copied')); }],
  ['Find in page', 'Ctrl+F', openFind],
  ['Print', 'Ctrl+P', () => call((wv) => wv.print())],
  ['Zoom in', 'Ctrl+=', () => zoom(0.5)], ['Zoom out', 'Ctrl+-', () => zoom(-0.5)], ['Reset zoom', 'Ctrl+0', () => zoom(0)],
  ['Reload', 'Ctrl+R', () => call((wv) => wv.reload())],
  ['Reload without cache', 'Ctrl+Shift+R', () => call((wv) => wv.reloadIgnoringCache())],
  ['Developer tools', 'F12', () => call((wv) => (wv.isDevToolsOpened() ? wv.closeDevTools() : wv.openDevTools()))],
  ['Open settings', 'Ctrl+,', () => openPrefs()],
  ['Change keyboard shortcuts', '', () => openSheet('shortcuts')],
  ['Save tabs as session', '', saveSession],
  ['Saved sessions', '', () => openSheet('sessions')],
  ['Open shields', 'Ctrl+Shift+S', () => openSheet('shields')],
  ['Open tunnel', '', () => openSheet('tunnel')],
  ['Open downloads', 'Ctrl+J', () => openSheet('downloads')],
  ['Open history', 'Ctrl+H', () => openSheet('history')],
  ['Open bookmarks', '', () => openSheet('bookmarks')],
  ['Clear browsing history', '', clearHistory],
  ['New workspace', '', newWorkspace],
  ['Rename workspace', '', () => renameWorkspace()],
  ['Delete this workspace', '', deleteWorkspace],
  ...db.workspaces.filter((w) => w.id !== ws()).map((w) => [`Move tab to ${w.name}`, '', () => moveTabToWorkspace(w.id)]),
  ...db.workspaces.map((w) => [`Switch to ${w.name} workspace`, '', () => switchWorkspace(w.id)]),
  ['Theme: Arctic', '', () => updateSettings({ theme: 'arctic' })],
  ['Theme: Upwraps', '', () => updateSettings({ theme: 'upwraps' })],
  ['Theme: Fog', '', () => updateSettings({ theme: 'fog' })],
  ['Theme: Night', '', () => updateSettings({ theme: 'night' })],
  ['Theme: Dune', '', () => updateSettings({ theme: 'dune' })],
  [S.tunnel.enabled ? 'Disconnect tunnel' : 'Connect tunnel', '', () => setTunnel({ enabled: !S.tunnel.enabled })],
  [`${S.blockAds ? 'Turn off' : 'Turn on'} ad and tracker blocking`, '', () => setShield('blockAds')],
  [`${S.blockMalware ? 'Turn off' : 'Turn on'} malware and phishing protection`, '', () => setShield('blockMalware')],
  [`${S.httpsOnly ? 'Turn off' : 'Turn on'} HTTPS-only mode`, '', () => setShield('httpsOnly')],
].map(([title, keys, run]) => ({ group: 'Commands', title, keys, run }));

let palItems = []; let palSel = 0; let palAsk = null;

function openPalette(prefill = '', { select = false } = {}) {
  palAsk = null;
  $('#palette').hidden = false;
  $('#palette-hint').hidden = false;
  const inp = $('#palette-input');
  inp.placeholder = 'Search or enter address';
  inp.value = prefill;
  inp.focus();
  if (select) inp.select();
  palSel = 0;
  updatePalette();
}
function closePalette(result = null) {
  $('#palette').hidden = true;
  if (palAsk) { const r = palAsk; palAsk = null; r(result); }
  activeTab()?.wv?.focus();
}
function ask(question, value = '') {
  return new Promise((resolve) => {
    openPalette();
    palAsk = resolve;
    const inp = $('#palette-input');
    inp.placeholder = question; inp.value = value; inp.select();
    $('#palette-hint').hidden = true;
    $('#palette-list').replaceChildren(h('li', { class: 'empty' }, `${question}, then press Enter`));
  });
}
function paletteResults(raw) {
  let q = raw.trim();
  let scope = null;
  const m = q.match(/^(@tabs|@history|@bookmarks|@workspaces|>)\s*/i);
  if (m) { scope = m[1].toLowerCase(); q = q.slice(m[0].length); }
  const nq = norm(q);
  const groups = [];
  const add = (name, items, limit) => {
    const scored = items.map((it) => {
      let s = score(nq, it.title, it.sub || '');
      if (nq && !nq.includes(' ') && initials(it.title).startsWith(nq)) s += 18;
      return { it, s };
    }).filter((r) => r.s > 0).sort((a, b) => b.s - a.s).slice(0, limit);
    if (scored.length) groups.push({ name, best: scored[0].s, items: scored.map((r) => r.it) });
  };
  const want = (s) => !scope || scope === s;
  if (want('@tabs')) add('Tabs', [...tabs.values()].map((t) => ({
    title: t.title, sub: (db.workspaces.find((w) => w.id === t.ws)?.name || '') + ' · ' + displayUrl(t.url), run: () => activate(t.id),
  })), scope ? 30 : 5);
  if (want('>')) add('Commands', COMMANDS(), scope ? 60 : 6);
  if (want('@bookmarks')) add('Bookmarks', db.bookmarks.map((b) => ({ title: b.title || b.url, sub: b.url, run: () => navigate(b.url) })), scope ? 40 : 4);
  if (want('@history') && nq) add('History', db.history.slice(0, 3000).map((x) => ({
    title: x.title || x.url, sub: x.url, run: () => navigate(x.url), history: x.url,
  })), scope ? 40 : 5);
  if (want('@workspaces')) add('Workspaces', db.workspaces.map((w) => ({ title: w.name, sub: 'Workspace', run: () => switchWorkspace(w.id) })), 10);
  if (!scope) groups.sort((a, b) => b.best - a.best);
  if (q && !scope) {
    const url = toUrl(q);
    const kw = keywordFor(q);
    const go = kw ? { title: `Search ${kw.name} for “${kw.query}”`, sub: kw.url } : url === searchUrl(q) ? { title: `Search for “${q}”`, sub: engineName() } : { title: `Open ${q}`, sub: url };
    groups.unshift({ name: 'Go', items: [{ ...go, run: () => navigate(q) }, { title: 'Open in a new tab', sub: q, run: () => navigate(q, { newTab: true }) }] });
  }
  return groups;
}
function updatePalette() {
  const list = $('#palette-list');
  if (palAsk) return;
  const groups = paletteResults($('#palette-input').value);
  palItems = groups.flatMap((g) => g.items);
  palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  let i = 0;
  const nodes = [];
  for (const g of groups) {
    nodes.push(h('li', { class: 'grp' }, g.name));
    for (const it of g.items) {
      const idx = i++;
      nodes.push(h('li', {
        class: 'it' + (idx === palSel ? ' sel' : ''), role: 'option',
        onmousemove: () => { if (palSel !== idx) { palSel = idx; updatePalette(); } },
        onclick: () => runPalette(idx),
      }, h('span', { class: 't' }, it.title), h('span', { class: 'u' }, it.sub || ''), it.keys ? h('kbd', {}, it.keys) : null));
    }
  }
  if (!nodes.length) nodes.push(h('li', { class: 'empty' }, 'Nothing matches. Try fewer words.'));
  list.replaceChildren(...nodes);
  list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}
function runPalette(idx) {
  const it = palItems[idx];
  closePalette();
  if (it) it.run();
}
function bindPalette() {
  const inp = $('#palette-input');
  inp.addEventListener('input', () => { palSel = 0; updatePalette(); });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closePalette(null); return; }
    if (palAsk) { if (e.key === 'Enter') { e.preventDefault(); closePalette(inp.value.trim()); } return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!palItems.length) return;
      palSel = (palSel + (e.key === 'ArrowDown' ? 1 : -1) + palItems.length) % palItems.length;
      updatePalette();
    } else if (e.key === 'Enter') { e.preventDefault(); runPalette(palSel); }
    else if (e.key === 'Delete' && e.shiftKey && palItems[palSel]?.history) {
      e.preventDefault();
      const url = palItems[palSel].history;
      db.history = db.history.filter((x) => x.url !== url);
      saveSoon('history', 200); updatePalette();
    }
  });
  $('#palette').addEventListener('mousedown', (e) => { if (e.target.id === 'palette') closePalette(null); });
}

// ---------- find ----------
function openFind() {
  $('#find-bar').hidden = false;
  const i = $('#find-input'); i.focus(); i.select();
}
function closeFind() {
  $('#find-bar').hidden = true; $('#find-count').textContent = '';
  call((wv) => wv.stopFindInPage('clearSelection'));
}
function bindFind() {
  const i = $('#find-input');
  const go = (forward, findNext) => { if (i.value) call((wv) => wv.findInPage(i.value, { forward, findNext })); else closeFindSel(); };
  const closeFindSel = () => { $('#find-count').textContent = ''; call((wv) => wv.stopFindInPage('clearSelection')); };
  i.addEventListener('input', () => go(true, false));
  i.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') go(!e.shiftKey, true);
    if (e.key === 'Escape') closeFind();
  });
  $('#find-next').onclick = () => go(true, true);
  $('#find-prev').onclick = () => go(false, true);
  $('#find-close').onclick = closeFind;
}

// ---------- misc actions ----------
function applySiteZoom(tab) {
  const host = hostOf(tab.url);
  tab.zoom = (!tab.private && host && db.siteZoom && db.siteZoom[host]) || 0;
  try { if (tab.wv && tab.wcId) tab.wv.setZoomLevel(tab.zoom); } catch {}
}
function zoom(step) {
  call((wv, t) => {
    t.zoom = step === 0 ? 0 : Math.max(-4, Math.min(5, t.zoom + step));
    wv.setZoomLevel(t.zoom);
    const host = hostOf(t.url);
    if (host && !t.private) {
      db.siteZoom = db.siteZoom || {};
      if (t.zoom) db.siteZoom[host] = t.zoom; else delete db.siteZoom[host];
      saveSoon('siteZoom', 400);
    }
    toast(`Zoom ${Math.round(Math.pow(1.2, t.zoom) * 100)}%`);
  });
}
function toggleSidebar() {
  if (S.tabsTop) return toast('The sidebar is off while tabs are on top');
  updateSettings({ compact: !S.compact });
  document.body.classList.remove('rail-peek');
  toast(S.compact ? 'Sidebar hides by itself. Point at the edge of the window to show it.' : 'Sidebar stays open');
}
// Auto-hide: show when the pointer reaches the window edge, hide a moment after it leaves.
// It stays out while the pointer, keyboard focus or a menu is in it, so its buttons can be reached.
let railHideTimer = 0;
function wireRailPeek() {
  const b = document.body, rail = $('#rail');
  const show = () => { clearTimeout(railHideTimer); if (b.classList.contains('rail-hidden')) b.classList.add('rail-peek'); };
  const busy = () => rail.matches(':hover') || rail.contains(document.activeElement) || !!document.querySelector('.ctx-menu:not([hidden]), #tab-preview:not([hidden])');
  const hideSoon = (ms = 450) => {
    clearTimeout(railHideTimer);
    railHideTimer = setTimeout(() => { if (busy()) return hideSoon(300); b.classList.remove('rail-peek'); }, ms);
  };
  $('#edge').addEventListener('mouseenter', show);
  rail.addEventListener('mouseenter', show);
  rail.addEventListener('mouseleave', () => hideSoon());
  rail.addEventListener('focusin', show);
  rail.addEventListener('focusout', () => hideSoon());
}
function toggleFocus() {
  const on = document.body.classList.toggle('focus-mode');
  if (S.tabsTop) return toast(on ? 'Focus mode on' : 'Focus mode off');
  if (on && !S.compact) toggleSidebar();
  if (!on && S.compact) toggleSidebar();
  toast(on ? 'Focus mode on. Point at the left edge for tabs.' : 'Focus mode off');
}
function setShield(key) { updateSettings({ [key]: !S[key] }); refreshToolbar(); toast(`${{ blockAds: 'Ad and tracker blocking', blockMalware: 'Malware protection', httpsOnly: 'HTTPS-only mode' }[key]} ${S[key] ? 'on' : 'off'}`); if (sheetKind) openSheet(sheetKind, true); prefsRefresh(); }
function setTunnel(patch) {
  updateSettings({ tunnel: { ...S.tunnel, ...patch } });
  if (S.tunnel.enabled) tunnel = { status: 'connecting' };
  renderTunnel();
}
async function clearHistory() {
  db.history = [];
  await tern.clearData({ history: true });
  toast('History cleared');
  if (sheetKind === 'history') openSheet('history', true);
}

function toast(msg, action, ms) {
  const box = $('#toasts');
  const actions = !action ? [] : Array.isArray(action) ? action : [action];
  const t = h('div', { class: 'toast' }, h('span', {}, msg), ...actions.map((a) => h('button', { onclick: () => { a.run(); t.remove(); } }, a.label)));
  box.append(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => t.remove(), ms || (actions.length ? 6000 : 2600));
}

// ---------- side sheets ----------
function field(label, control, hint) {
  return h('div', { class: 'field' }, h('label', {}, label, hint ? h('small', {}, hint) : null), control);
}
function toggle(checked, onchange) {
  return h('input', { type: 'checkbox', class: 'switch', checked, onchange: (e) => onchange(e.target.checked) });
}
function seg(options, value, onpick) {
  return h('div', { class: 'seg' }, options.map(([v, label]) => h('button', { class: v === value ? 'on' : '', onclick: () => onpick(v) }, label)));
}
const fmtBytes = (n) => (n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');

const SHEETS = {
  sessions: async () => {
    const list = db.savedSessions || [];
    return ['Saved sessions', [
      h('p', { class: 'note' }, 'Save the tabs of a workspace to open them again later, all at once.'),
      h('button', { class: 'btn primary', onclick: saveSession }, 'Save this workspace’s tabs'),
      list.length ? h('div', { class: 'list', style: 'margin-top:14px' }, list.map((s) => h('div', { class: 'list-row session-row' },
        h('div', { class: 'grow' },
          h('div', {}, s.name),
          h('small', {}, `${s.tabs.length} tab${s.tabs.length > 1 ? 's' : ''}, ${new Date(s.created).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`),
          h('div', { class: 'session-favs' }, s.tabs.slice(0, 8).map((t) => h('span', { title: t.title || t.url }, (bareHost(hostOf(t.url))[0] || '•').toUpperCase())))),
        h('button', { class: 'btn', onclick: () => openSession(s.id, false), title: 'Add these tabs to the current workspace' }, 'Open'),
        h('button', { class: 'btn', onclick: () => openSession(s.id, true), title: 'Open in a new workspace' }, 'New workspace'),
        h('button', { class: 'icon-btn', title: 'Delete', onclick: () => { db.savedSessions = list.filter((x) => x.id !== s.id); saveSoon('savedSessions', 100); openSheet('sessions', true); } }, icon('close'))))) : h('p', { class: 'note', style: 'margin-top:14px' }, 'Nothing saved yet.'),
    ]];
  },

  shortcuts: async () => {
    const defaults = await tern.shortcutDefaults();
    const custom = S.shortcuts || {};
    const ids = [...new Set(defaults.map(([id]) => id))].filter((id) => SHORTCUT_NAMES[id]);
    const keysFor = (id) => (id in custom ? [custom[id]].filter(Boolean) : defaults.filter(([i]) => i === id).map(([, c]) => c));
    return ['Keyboard shortcuts', [
      h('p', { class: 'note' }, 'Click a shortcut, then press the new keys. Backspace removes it, Esc cancels.'),
      h('div', { class: 'list' }, ids.map((id) => h('div', { class: 'list-row' + (id in custom ? ' changed' : '') },
        h('div', { class: 'grow' }, SHORTCUT_NAMES[id]),
        h('button', { class: 'btn kbd-btn', onclick: (e) => recordShortcut(id, e.currentTarget, defaults) }, keysFor(id).map(prettyCombo).join(' or ') || 'None'),
        id in custom ? h('button', { class: 'icon-btn', title: 'Use the standard keys', onclick: () => { const c = { ...custom }; delete c[id]; updateSettings({ shortcuts: c }); refreshShortcuts(); } }, icon('close')) : null))),
      Object.keys(custom).length ? h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn', onclick: () => { updateSettings({ shortcuts: {} }); refreshShortcuts(); } }, 'Reset all shortcuts')) : null,
    ]];
  },

  site: async () => {
    const t = activeTab();
    if (!t) return ['Site', []];
    let origin = '';
    try { origin = new URL(t.url).origin; } catch {}
    const web = /^https?:/.test(t.url);
    const secure = t.url.startsWith('https:');
    const perms = (db.permissions[origin]) || {};
    const NAMES = { media: 'Camera and microphone', geolocation: 'Location', notifications: 'Notifications', 'clipboard-read': 'Read clipboard', 'display-capture': 'Screen sharing', midi: 'MIDI devices', midiSysex: 'MIDI control', openExternal: 'Open apps', 'idle-detection': 'Idle detection' };
    return [web ? hostOf(t.url) : 'Tern page', [
      h('p', {}, h('span', { class: 'status ' + (secure ? 'on' : web ? 'err' : '') }, h('i'), secure ? 'Connection is encrypted' : web ? 'Connection is not encrypted' : 'Built into Tern')),
      web && !secure ? h('p', { class: 'note' }, 'Don’t enter passwords or card details on this site. Others on the network could see them.') : null,
      web ? h('p', { class: 'note' }, `${t.blocked} ads and trackers blocked on this page.${t.partition && t.partition.startsWith('persist:ws-') ? ' This tab uses its workspace’s own cookies.' : ''}${t.private ? ' Private tab: nothing is saved.' : ''}`) : null,
      web ? h('h3', {}, 'Permissions') : null,
      ...(web ? (Object.keys(perms).length ? Object.entries(perms).map(([k, v]) => field(NAMES[k] || k,
        seg([['allow', 'Allow'], ['block', 'Block'], ['ask', 'Ask']], v ? 'allow' : 'block', (choice) => {
          if (choice === 'ask') delete perms[k]; else perms[k] = choice === 'allow';
          if (!Object.keys(perms).length) delete db.permissions[origin]; else db.permissions[origin] = perms;
          saveSoon('permissions', 100); openSheet('site', true);
        }))) : [h('p', { class: 'note' }, 'This site hasn’t asked for any permissions. Tern will ask you the first time it does.')]) : []),
      web ? h('h3', {}, 'Shields') : null,
      web ? field(`Block ads and trackers on ${bareHost(hostOf(t.url))}`, toggle(!shieldsOff(hostOf(t.url)), (v) => setSiteShields(hostOf(t.url), v)), 'Turn off if the site doesn’t work. Malware and HTTPS protection stay on.') : null,
      web && !t.private && db.workspaces.length > 1 ? h('h3', {}, 'Workspace') : null,
      web && !t.private && db.workspaces.length > 1 ? field(`Always open ${bareHost(hostOf(t.url))} in`,
        (() => { const sel = h('select', { class: 'select', onchange: (e) => { setWorkspaceRule(bareHost(hostOf(t.url)), e.target.value); if (e.target.value && e.target.value !== t.ws) { moveTabToWorkspace(e.target.value, t); } } },
          h('option', { value: '' }, 'Any workspace'),
          db.workspaces.map((w) => h('option', { value: w.id }, w.name)));
          sel.value = (db.siteWorkspace || {})[bareHost(hostOf(t.url))] || ''; return sel; })(),
        'New tabs for this site open there, with that workspace’s cookies') : null,
      web ? h('h3', {}, 'Look') : null,
      web ? field('Dark page', toggle((db.siteDark || []).includes(bareHost(hostOf(t.url))), () => toggleDarkPage()), 'Inverts the site’s colours, keeping photos and video as they are') : null,
      web ? h('button', { class: 'btn', onclick: () => openSheet('style') }, (db.siteCSS || {})[bareHost(hostOf(t.url))] ? 'Edit site style' : 'Add site style') : null,
      web ? h('h3', {}, 'Site data') : null,
      web ? h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
        h('button', { class: 'btn', onclick: async () => { await tern.clearSite(origin, t.partition || 'persist:tern'); toast(`Cleared cookies and data for ${hostOf(t.url)}`); t.wv?.reload(); } }, 'Clear cookies and site data'),
        h('button', { class: 'btn', onclick: () => openSheet('shields') }, 'Shields')) : null,
    ]];
  },

  style: () => {
    const t = activeTab();
    const host = t && bareHost(hostOf(t.url));
    if (!host) return ['Site style', [h('p', { class: 'note' }, 'Open a website first.')]];
    const area = h('textarea', { class: 'code', spellcheck: 'false', placeholder: '/* CSS for ' + host + ' */\nbody { font-size: 18px; }\n.annoying-banner { display: none !important; }' }, (db.siteCSS || {})[host] || '');
    let timer;
    area.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => applySiteStyle(t, area.value), 250); });
    const save = () => {
      db.siteCSS = db.siteCSS || {};
      if (area.value.trim()) db.siteCSS[host] = area.value; else delete db.siteCSS[host];
      saveSoon('siteCSS', 50);
      for (const x of tabs.values()) if (bareHost(hostOf(x.url)) === host) applySiteStyle(x);
      toast(area.value.trim() ? `Style saved for ${host}` : `Style removed for ${host}`);
    };
    return [`Style for ${host}`, [
      h('p', { class: 'note' }, 'Write CSS to change how this site looks. Changes preview as you type and apply every time you visit.'),
      area,
      h('div', { style: 'display:flex;gap:8px;margin-top:10px;flex-wrap:wrap' },
        h('button', { class: 'btn primary', onclick: save }, 'Save style'),
        h('button', { class: 'btn', onclick: () => { area.value = ''; save(); } }, 'Remove style'),
        h('button', { class: 'btn', onclick: () => { area.value = (area.value ? area.value + '\n' : '') + 'body { max-width: 760px; margin: 0 auto !important; }\n'; area.dispatchEvent(new Event('input')); } }, 'Narrow page'),
        h('button', { class: 'btn', onclick: () => { area.value = (area.value ? area.value + '\n' : '') + 'body, p, li { font-family: Charter, Georgia, serif !important; line-height: 1.6 !important; }\n'; area.dispatchEvent(new Event('input')); } }, 'Easier reading')),
      field('Dark page', toggle((db.siteDark || []).includes(host), () => toggleDarkPage())),
      Object.keys(db.siteCSS || {}).length ? h('h3', {}, 'Sites with a style') : null,
      ...Object.keys(db.siteCSS || {}).map((hst) => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 't' }, hst)),
        h('button', { class: 'icon small', title: 'Remove style', onclick: () => { delete db.siteCSS[hst]; saveSoon('siteCSS', 50); for (const x of tabs.values()) applySiteStyle(x); openSheet('style', true); } }, icon('close')))),
    ]];
  },

  extensions: async () => {
    const list = extList;
    return ['Extensions', [
      h('p', { class: 'note' }, 'Add Chrome extensions from the Chrome Web Store, or load one from a folder. They run in normal tabs and shared workspaces, never in private tabs or isolated workspaces.'),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
        h('button', { class: 'btn primary', onclick: () => { closeSheet(); createTab(WEB_STORE + 'category/extensions'); } }, 'Get extensions'),
        h('button', { class: 'btn', onclick: loadUnpackedExtension }, 'Load from folder…'),
        list.some((e) => !e.unpacked) ? h('button', { class: 'btn', onclick: async () => { toast('Checking for extension updates…'); await tern.ext.update(); toast('Extensions are up to date'); } }, 'Update now') : null),
      list.length ? h('div', { class: 'list', style: 'margin-top:14px' }, list.map((e) => h('div', { class: 'list-row ext-row' },
        h('img', { class: 'ext-icon', src: `crx://extension-icon/${e.id}/32/2?partition=persist:tern`, alt: '' }),
        h('div', { class: 'grow' },
          h('div', { class: 't' }, e.name, h('small', {}, ` ${e.version}${e.unpacked ? ', from a folder' : ''}`)),
          e.description ? h('div', { class: 'u' }, e.description.slice(0, 120)) : null),
        e.options ? h('button', { class: 'btn', onclick: () => { closeSheet(); createTab(`chrome-extension://${e.id}/${e.options.replace(/^\//, '')}`, { private: false }); } }, 'Options') : null,
        h('button', { class: 'icon small', title: 'Remove', onclick: async () => { if (await tern.ext.remove(e.id)) toast(`Removed ${e.name}`); } }, icon('close'))))) : h('p', { class: 'note', style: 'margin-top:14px' }, 'No extensions yet.'),
      h('p', { class: 'note', style: 'margin-top:14px' }, 'Most extensions work. Ad blockers that rely on Chrome’s webRequest API can’t block here, but Tern’s shields already do that.'),
    ]];
  },

  reading: () => {
    const list = db.readingList || [];
    const unread = list.filter((r) => !r.read), read = list.filter((r) => r.read);
    const row = (r) => h('div', { class: 'list-row' + (r.read ? ' read' : '') },
      h('div', { class: 'grow', style: 'cursor:pointer', onclick: () => { r.read = true; saveSoon('readingList', 100); closeSheet(); createTab(r.url); } },
        h('div', { class: 't' }, r.title), h('div', { class: 'u' }, `${bareHost(hostOf(r.url))} · ${new Date(r.added).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`)),
      h('button', { class: 'btn', onclick: () => { r.read = !r.read; saveSoon('readingList', 100); openSheet('reading', true); } }, r.read ? 'Mark unread' : 'Mark read'),
      h('button', { class: 'icon small', title: 'Remove', onclick: () => { db.readingList = list.filter((x) => x !== r); saveSoon('readingList', 100); openSheet('reading', true); } }, icon('close')));
    const t = activeTab();
    return ['Reading list', [
      h('p', { class: 'note' }, 'Save pages to read later. Ctrl+Alt+L adds the current page; Ctrl+Alt+Shift+L saves it and closes the tab.'),
      t && /^https?:/.test(t.url) && !list.some((r) => r.url === t.url) ? h('button', { class: 'btn primary', onclick: () => { addToReadingList(t); openSheet('reading', true); } }, 'Add this page') : null,
      unread.length ? h('div', { class: 'list', style: 'margin-top:12px' }, unread.map(row)) : h('p', { class: 'note', style: 'margin-top:12px' }, list.length ? 'You’ve read everything.' : 'Nothing saved yet.'),
      read.length ? h('h3', {}, 'Read') : null,
      read.length ? h('div', { class: 'list' }, read.map(row)) : null,
      read.length ? h('button', { class: 'btn', style: 'margin-top:10px', onclick: () => { db.readingList = unread; saveSoon('readingList', 100); openSheet('reading', true); } }, 'Clear read pages') : null,
    ]];
  },

  archived: () => {
    const list = db.archivedTabs || [];
    return ['Archived tabs', [
      h('p', { class: 'note' }, S.archiveAfterDays ? `Tabs you haven’t used for ${S.archiveAfterDays} day${S.archiveAfterDays == 1 ? '' : 's'} close by themselves and wait here. Pinned tabs and tabs playing sound stay open.` : 'Turn on auto-archive in Settings to close tabs you haven’t used for a while. They wait here.'),
      list.length ? h('div', { style: 'display:flex;gap:8px;margin-bottom:12px' },
        h('button', { class: 'btn', onclick: () => { for (const a of list) createTab(a.url, { title: a.title, ws: db.workspaces.some((w) => w.id === a.ws) ? a.ws : ws(), background: true, sleeping: true }); db.archivedTabs = []; saveSoon('archivedTabs', 100); openSheet('archived', true); toast('Tabs restored'); } }, 'Restore all'),
        h('button', { class: 'btn', onclick: () => { db.archivedTabs = []; saveSoon('archivedTabs', 100); openSheet('archived', true); } }, 'Clear')) : null,
      list.length ? h('div', { class: 'list' }, list.map((a) => h('div', { class: 'list-row' },
        h('div', { class: 'grow', style: 'cursor:pointer', onclick: () => { db.archivedTabs = list.filter((x) => x !== a); saveSoon('archivedTabs', 100); closeSheet(); createTab(a.url, { ws: db.workspaces.some((w) => w.id === a.ws) ? a.ws : ws() }); } },
          h('div', { class: 't' }, a.title || a.url), h('div', { class: 'u' }, `${bareHost(hostOf(a.url))} · archived ${new Date(a.archived).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`)),
        h('button', { class: 'icon small', title: 'Remove', onclick: () => { db.archivedTabs = list.filter((x) => x !== a); saveSoon('archivedTabs', 100); openSheet('archived', true); } }, icon('close'))))) : h('p', { class: 'note' }, 'No archived tabs.'),
    ]];
  },

  notes: () => {
    const t = activeTab();
    const host = t && !t.private && /^https?:/.test(t.url) ? noteKey(t.url) : '';
    const all = Object.entries(db.notes || {}).sort((a, b) => b[1].updated - a[1].updated);
    const others = all.filter(([k]) => k !== host);
    const area = host ? h('textarea', { class: 'note-area', spellcheck: 'true', placeholder: `Anything you want to remember about ${host}: a login hint, an order number, what you were reading…` }, (db.notes || {})[host]?.text || '') : null;
    const saved = h('small', { class: 'note-saved' }, '');
    if (area) {
      area.addEventListener('input', () => { setNote(host, area.value); saved.textContent = area.value.trim() ? 'Saved' : ''; });
      setTimeout(() => area.focus(), 30);
    }
    return [host ? `Notes for ${host}` : 'Notes', [
      host ? h('p', { class: 'note' }, 'Your notes stay on this computer and appear whenever you visit this site. They save as you type.') : h('p', { class: 'note' }, 'Open a website to write notes about it.'),
      area, host ? saved : null,
      others.length ? h('h3', {}, 'Other sites with notes') : null,
      others.length ? h('div', { class: 'list' }, others.map(([k, n]) => h('div', { class: 'list-row' },
        h('div', { class: 'grow', onclick: () => { closeSheet(); createTab('https://' + k); }, style: 'cursor:pointer' },
          h('div', { class: 't' }, k), h('div', { class: 'u' }, n.text.replace(/\s+/g, ' ').slice(0, 90))),
        h('button', { class: 'icon small', title: 'Delete note', onclick: () => { setNote(k, ''); openSheet('notes', true); } }, icon('close'))))) : null,
    ]];
  },

  share: async () => {
    const t = activeTab();
    if (!t || !/^https?:/.test(t.url)) return ['Share', [h('p', { class: 'note' }, 'Open a website to share it.')]];
    const src = await tern.qr(t.url);
    const img = src ? h('img', { class: 'qr', src, alt: `QR code for ${t.url}` }) : h('p', { class: 'note' }, 'This address is too long for a QR code.');
    const copyQr = async () => {
      try {
        if (!(await tern.copyImage(src))) throw new Error('not copied');
        toast('QR code copied');
      } catch { toast('Couldn’t copy the QR code'); }
    };
    return ['Share', [
      h('div', { class: 'share-card' }, img,
        h('div', { class: 'share-meta' },
          h('div', { class: 't' }, t.title || hostOf(t.url)),
          h('div', { class: 'u' }, t.url),
          h('p', { class: 'note' }, 'Point a phone’s camera at the code to open this page there.'))),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:14px' },
        h('button', { class: 'btn primary', onclick: () => copyUrl(false) }, 'Copy link'),
        h('button', { class: 'btn', onclick: () => copyUrl(true) }, 'Copy as Markdown'),
        src ? h('button', { class: 'btn', onclick: copyQr }, 'Copy QR code') : null,
        h('button', { class: 'btn', onclick: () => { closeSheet(); screenshot(false); } }, 'Screenshot')),
    ]];
  },

  passwords: async () => {
    const st = await tern.passwords.status();
    const all = await tern.passwords.all();
    const never = await tern.passwords.neverList();
    const search = h('input', { type: 'search', placeholder: 'Search sites and usernames', spellcheck: 'false' });
    const rows = h('div', {});
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const shown = all.filter((l) => !q || l.origin.toLowerCase().includes(q) || (l.username || '').toLowerCase().includes(q));
      rows.replaceChildren(...(shown.length ? shown.map((l) => h('div', { class: 'list-row' },
        h('img', { class: 'pw-fav', src: l.origin + '/favicon.ico', alt: '', onerror: (e) => { e.target.style.visibility = 'hidden'; } }),
        h('div', { class: 'grow' }, h('div', { class: 't' }, hostOf(l.origin).replace(/^www\./, '')), h('div', { class: 'u' }, l.username || '(no username)')),
        h('button', { class: 'btn small', onclick: async () => { await tern.passwords.copy(l.id, 'username'); toast('Username copied'); } }, 'Copy username'),
        h('button', { class: 'btn small', onclick: async () => { await tern.passwords.copy(l.id, 'password'); toast('Password copied. It’s cleared from the clipboard in 30 seconds.'); } }, 'Copy password'),
        h('button', { class: 'icon small', title: 'Delete', onclick: async () => {
          await tern.passwords.remove(l.id); toast(`Deleted the password for ${hostOf(l.origin)}`); openSheet('passwords', true);
        } }, icon('close')))) : [h('p', { class: 'note' }, all.length ? 'No matches.' : 'No saved passwords yet. When you sign in to a site, Tern offers to save the password.')]));
    };
    search.addEventListener('input', draw);
    draw();
    return ['Passwords', [
      st.available ? h('p', { class: 'note' }, `Passwords are encrypted with your ${{ win32: 'Windows', darwin: 'macOS Keychain', linux: 'system keyring' }[tern.platform] || 'system'} key and stay on this computer. Click the key in the address bar to fill one.`)
        : h('p', { class: 'note warn' }, 'Tern can’t save passwords on this computer because no system keyring is available. On Linux, install and unlock GNOME Keyring or KWallet.'),
      field('Offer to save passwords', toggle(S.offerPasswords !== false, (v) => updateSettings({ offerPasswords: v }))),
      all.length > 6 ? search : null,
      rows,
      never.length ? h('h3', {}, 'Never saved for') : null,
      ...never.map((o) => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 't' }, hostOf(o))),
        h('button', { class: 'icon small', title: 'Remove', onclick: async () => { await tern.passwords.removeNever(o); openSheet('passwords', true); } }, icon('close')))),
      h('p', { class: 'note' }, 'Private tabs never save passwords.'),
    ]];
  },

  keywords: () => {
    const key = h('input', { type: 'text', placeholder: 'Shortcut, e.g. so', spellcheck: 'false', style: 'width:110px' });
    const url = h('input', { type: 'text', placeholder: 'https://stackoverflow.com/search?q=%s', spellcheck: 'false' });
    return ['Search shortcuts', [
      h('p', { class: 'note' }, 'Type a shortcut, a space and your search in the address bar. For example, “w arctic tern” searches Wikipedia.'),
      ...Object.entries(db.keywords || {}).map(([k, v]) => h('div', { class: 'list-row' },
        h('kbd', { class: 'kw' }, k),
        h('div', { class: 'grow' }, h('div', { class: 't' }, v.name), h('div', { class: 'u' }, v.url)),
        h('button', { class: 'icon small', title: 'Remove shortcut', onclick: () => { delete db.keywords[k]; saveSoon('keywords', 50); openSheet('keywords', true); } }, icon('close')))),
      h('h3', {}, 'Add a shortcut'),
      h('div', { style: 'display:flex;gap:8px;align-items:center' }, key, url),
      h('button', { class: 'btn', style: 'margin-top:10px', onclick: () => {
        const k = key.value.trim().toLowerCase();
        const u = url.value.trim();
        if (!/^[a-z0-9!._-]{1,12}$/.test(k)) return toast('Use up to 12 letters or numbers for the shortcut');
        if (!/^https?:\/\/.+%s/.test(u)) return toast('The address must start with https:// and contain %s');
        db.keywords = { ...(db.keywords || {}), [k]: { name: hostOf(u).replace(/^www\./, ''), url: u } };
        saveSoon('keywords', 50); openSheet('keywords', true);
      } }, 'Add shortcut'),
    ]];
  },

  clear: () => {
    const pick = { history: true, cookies: false, cache: true };
    const box = (key, label, hint) => field(label, toggle(pick[key], (v) => { pick[key] = v; }), hint);
    return ['Clear browsing data', [
      h('p', { class: 'note' }, 'Clears data from every workspace. Private tabs keep nothing to begin with.'),
      box('history', 'Browsing history', 'Pages you visited and the address bar suggestions'),
      box('cookies', 'Cookies and site data', 'Signs you out of most sites'),
      box('cache', 'Cached images and files', 'Pages may load slower the next time'),
      h('button', { class: 'btn primary', style: 'margin-top:16px', onclick: async () => {
        if (pick.history) db.history = [];
        await tern.clearData({ history: pick.history, cookies: pick.cookies, cache: pick.cache });
        closeSheet(); toast('Browsing data cleared');
      } }, 'Clear data'),
    ]];
  },

  shields: async () => {
    const info = await tern.shieldsInfo();
    const st = (await tern.all()).stats;
    const t = activeTab();
    return ['Shields', [
      h('div', { class: 'big-number' }, (t ? t.blocked : 0).toLocaleString()),
      h('p', { class: 'stat-line' }, `ads and trackers blocked on ${t && hostOf(t.url) ? hostOf(t.url) : 'this page'}`),
      h('p', { class: 'note' }, `${(st.dayAds || 0).toLocaleString()} today · ${(st.ads || 0).toLocaleString()} in total · ${(st.malware || 0).toLocaleString()} dangerous sites stopped · ${(st.upgrades || 0).toLocaleString()} connections upgraded to HTTPS`),
      h('h3', {}, 'Protection'),
      field('Block ads and trackers', toggle(S.blockAds, () => setShield('blockAds')), info.blocker ? 'EasyList, EasyPrivacy and Ghostery tracker lists' : 'Lists are still downloading'),
      field('Block malware and phishing sites', toggle(S.blockMalware, () => setShield('blockMalware')), info.threatHosts ? `${info.threatHosts.toLocaleString()} known dangerous sites, refreshed daily` : 'Threat lists are still downloading'),
      field('Hide cookie banners and pop-ups', toggle(S.blockAnnoyances !== false, (v) => { updateSettings({ blockAnnoyances: v }); toast('Restart Tern to apply this'); }), 'Uses the EasyList Cookie and annoyance lists. Applies after a restart.'),
      field('HTTPS-only mode', toggle(S.httpsOnly, () => setShield('httpsOnly')), 'Upgrades every site to an encrypted connection'),
      field('Check risky downloads', toggle(S.downloadGuard, (v) => updateSettings({ downloadGuard: v })), 'Asks before keeping programs or files sent without encryption'),
      field('Remove tracking from links', toggle(S.stripTrackingParams, (v) => updateSettings({ stripTrackingParams: v })), 'Strips utm, fbclid, gclid and similar tags'),
      field('Tell sites not to sell my data', toggle(S.sendGPC, (v) => updateSettings({ sendGPC: v })), 'Sends the Global Privacy Control signal'),
      h('p', { class: 'note' }, 'Malware data comes from abuse.ch URLhaus and Phishing Army. Every finished download also gets a SHA-256 fingerprint you can check against the publisher’s.'),
    ]];
  },

  tunnel: () => {
    const t = S.tunnel;
    const st = t.enabled ? tunnel.status : 'off';
    const label = { on: `Connected${tunnel.exitIp ? ': sites see ' + tunnel.exitIp : ''}`, connecting: 'Connecting…', error: 'Not connected', off: 'Off' }[st];
    const urlInput = h('input', { type: 'text', value: t.url, placeholder: 'socks5://host:1080', spellcheck: 'false' });
    return ['Tunnel', [
      h('p', {}, h('span', { class: 'status ' + ({ on: 'on', error: 'err', connecting: 'connecting' }[st] || '') }, h('i'), label)),
      st === 'error' && tunnel.error ? h('p', { class: 'note' }, tunnel.error + (t.killSwitch ? ' The kill switch is blocking pages until it connects.' : '')) : null,
      field('Send browsing through the tunnel', toggle(t.enabled, (v) => { setTunnel({ enabled: v }); })),
      field('Server', seg([['custom', 'My server'], ['tor', 'Tor']], t.mode, (v) => { setTunnel({ mode: v }); openSheet('tunnel', true); })),
      t.mode === 'custom' ? h('div', { class: 'field' }, h('label', {}, 'Address', h('small', {}, 'SOCKS5, SOCKS4, HTTP or HTTPS proxy'), urlInput)) : h('p', { class: 'note' }, 'Uses Tor at 127.0.0.1:9050. Start the Tor service or Tor Browser first.'),
      field('Kill switch', toggle(t.killSwitch, (v) => setTunnel({ killSwitch: v })), 'Blocks all pages if the tunnel drops, so your real IP never leaks'),
      h('div', { style: 'display:flex;gap:8px;margin-top:12px' },
        h('button', { class: 'btn primary', onclick: () => { setTunnel({ url: urlInput.value.trim(), enabled: true }); } }, t.enabled ? 'Reconnect' : 'Connect'),
        t.enabled ? h('button', { class: 'btn', onclick: () => setTunnel({ enabled: false }) }, 'Disconnect') : null),
      h('h3', {}, 'What this protects'),
      h('p', { class: 'note' }, 'All tabs, including DNS lookups on SOCKS5, go through the server, and WebRTC is locked to the tunnel so calls and video chats can’t reveal your address.'),
      h('h3', {}, 'Where to get a server'),
      h('p', { class: 'note' }, 'Most VPN providers offer a SOCKS5 address in their account settings. You can also tunnel through your own machine with ', h('code', {}, 'ssh -D 1080 user@server'), ' and enter socks5://127.0.0.1:1080, or use Tor.'),
      h('p', { class: 'note' }, 'When you connect, Tern asks api.ipify.org for your exit address through the tunnel. No other requests go to outside services.'),
    ]];
  },

  downloads: () => ['Downloads', downloads.size ? [...downloads.values()].reverse().map((d) => h('div', { class: 'list-row' },
    h('div', { class: 'grow' },
      h('div', { class: 't' }, d.name),
      h('div', { class: 'u' }, {
        completed: `${fmtBytes(d.total || d.received)} · ${hostOf(d.url)}`, blocked: d.reason || 'Blocked', cancelled: 'Cancelled', interrupted: 'Interrupted',
        progressing: d.total ? `${fmtBytes(d.received)} of ${fmtBytes(d.total)}` : fmtBytes(d.received),
        paused: `Paused · ${fmtBytes(d.received)}${d.total ? ' of ' + fmtBytes(d.total) : ''}`,
      }[d.state] || d.state),
      d.sha256 ? h('div', { class: 'u', title: d.sha256 }, 'SHA-256 ' + d.sha256.slice(0, 24) + '…') : null,
      (d.state === 'progressing' || d.state === 'paused') && d.total ? h('div', { class: 'bar' }, h('b', { style: `width:${(d.received / d.total) * 100}%` })) : null),
    d.state === 'progressing' ? h('button', { class: 'icon small', title: 'Pause', onclick: () => tern.controlDownload(d.id, 'pause') }, icon('pause')) : null,
    d.state === 'paused' || d.state === 'interrupted' ? h('button', { class: 'icon small', title: 'Resume', onclick: () => tern.controlDownload(d.id, 'resume') }, icon('play')) : null,
    ['progressing', 'paused', 'interrupted'].includes(d.state) ? h('button', { class: 'icon small', title: 'Cancel', onclick: () => tern.controlDownload(d.id, 'cancel') }, icon('close')) : null,
    d.state === 'completed' ? h('button', { class: 'btn', onclick: () => tern.openDownload(d.path) }, 'Open') : null,
    d.state === 'completed' ? h('button', { class: 'icon', title: 'Show in folder', onclick: () => tern.showDownload(d.path) }, icon('down')) : null,
  )) : [h('p', { class: 'note' }, 'Files you download appear here. Tern saves them to your Downloads folder.')]],

  history: () => {
    const list = h('div');
    const fill = (q) => {
      const nq = norm(q);
      const rows = db.history.filter((x) => !nq || score(nq, x.title, x.url)).sort((a, b) => b.last - a.last).slice(0, 300);
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const dayLabel = (t) => {
        const d = new Date(t); d.setHours(0, 0, 0, 0);
        const diff = Math.round((today - d) / 86400000);
        return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
      };
      const out = [];
      let last = '';
      for (const x of rows) {
        const label = dayLabel(x.last);
        if (label !== last) { out.push(h('h3', { class: 'day' }, label)); last = label; }
        const fav = h('span', { class: 'fav' });
        if (x.favicon) { const img = h('img', { src: x.favicon, alt: '' }); img.onerror = () => img.remove(); fav.append(img); }
        out.push(h('div', { class: 'list-row hist' },
          h('span', { class: 'time' }, new Date(x.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
          fav,
          h('div', { class: 'grow', onclick: (e) => navigate(x.url, { newTab: e.ctrlKey || e.metaKey }), style: 'cursor:default', title: 'Ctrl+click opens in a new tab' }, h('div', { class: 't' }, x.title || x.url), h('div', { class: 'u' }, displayUrl(x.url))),
          h('button', { class: 'icon small', title: 'Remove from history', onclick: () => { db.history = db.history.filter((y) => y.url !== x.url); saveSoon('history', 200); fill(q); } }, icon('close'))));
      }
      list.replaceChildren(...(out.length ? out : [h('p', { class: 'note' }, q ? 'No pages match.' : 'Pages you visit appear here. Private tabs are never recorded.')]));
    };
    fill('');
    const forget = async (hours) => {
      const cut = Date.now() - hours * 3600000;
      db.history = db.history.filter((x) => x.last < cut);
      saveSoon('history', 50); fill('');
      toast(hours <= 1 ? 'Forgot the last hour' : 'Forgot the last day');
    };
    return ['History', [h('input', { class: 'search-in', placeholder: 'Search history', oninput: (e) => fill(e.target.value) }),
      db.history.length ? h('div', { style: 'display:flex;gap:6px;margin:6px 0 4px;flex-wrap:wrap' },
        h('button', { class: 'btn small', onclick: () => forget(1) }, 'Forget last hour'),
        h('button', { class: 'btn small', onclick: () => forget(24) }, 'Forget last day'),
        h('button', { class: 'btn small', onclick: clearHistory }, 'Clear all')) : null,
      list]];
  },

  bookmarks: () => ['Bookmarks', [
    h('div', { style: 'display:flex;gap:8px;margin-bottom:8px' },
      h('button', { class: 'btn', onclick: async () => {
        const got = await tern.importBookmarks();
        const have = new Set(db.bookmarks.map((x) => x.url));
        const fresh = got.filter((x) => !have.has(x.url));
        db.bookmarks.push(...fresh); saveSoon('bookmarks', 100);
        toast(got.length ? `Imported ${fresh.length} bookmark${fresh.length === 1 ? '' : 's'}` : 'No bookmarks found in that file');
        openSheet('bookmarks', true);
      } }, 'Import…'),
      h('button', { class: 'btn', onclick: async () => { if (await tern.exportBookmarks(db.bookmarks)) toast('Bookmarks exported'); } }, 'Export…')),
    h('p', { class: 'note' }, 'Import a bookmarks HTML file exported from Chrome, Edge, Firefox or Safari.'),
    ...(db.bookmarks.length ? db.bookmarks.map((b) => h('div', { class: 'list-row' },
      h('div', { class: 'grow', onclick: () => navigate(b.url) }, h('div', { class: 't' }, b.title || b.url), h('div', { class: 'u' }, b.url)),
      h('button', { class: 'icon small', title: 'Remove bookmark', onclick: () => { db.bookmarks = db.bookmarks.filter((x) => x.url !== b.url); saveSoon('bookmarks', 100); openSheet('bookmarks', true); refreshToolbar(); } }, icon('close')),
    )) : [h('p', { class: 'note' }, 'Press Ctrl+D on any page to bookmark it.')]),
  ]],
};

let appVersion = '';
async function openSheet(kind, refresh = false) {
  if (!refresh && sheetKind === kind) { closeSheet(); return; }
  if (refresh && sheetKind !== kind) return;
  sheetKind = kind;
  const [title, body] = await SHEETS[kind]();
  $('#sheet-title').textContent = title;
  $('#sheet-body').replaceChildren(...body.filter(Boolean));
  $('#sheet').hidden = false;
  const about = $('#about-line');
  if (about) about.textContent = `Tern ${appVersion} · ${{ win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[tern.platform] || tern.platform}`;
}
function closeSheet() { sheetKind = null; $('#sheet').hidden = true; }

// ---------- settings page (full page, categories on the left, like Zen and Firefox) ----------
const THEMES = [
  ['arctic', 'Arctic', '#FFFFFF', '#FFFFFF', '#15181D'],
  ['upwraps', 'Upwraps', '#000000', '#0A0A0A', '#FFFFFF'],
  ['fog', 'Fog', '#E8EBEF', '#FFFFFF', '#1C2128'],
  ['night', 'Night', '#1C1D21', '#27282D', '#E7E8EA'],
  ['midnight', 'Midnight', '#0B0B0D', '#151518', '#ECEDEF'],
  ['dune', 'Dune', '#ECE4D7', '#FFFDF9', '#2B241C'],
  ['auto', 'Match system', '#FFFFFF', '#1C1D21', '#777777'],
];
const PREF_CATS = [
  ['general', 'General', 'home'],
  ['look', 'Look and feel', 'brush'],
  ['tabs', 'Tabs and workspaces', 'tabs'],
  ['search', 'Search', 'search'],
  ['privacy', 'Privacy and security', 'shield'],
  ['shortcuts', 'Keyboard shortcuts', 'command'],
  ['extensions', 'Extensions and passwords', 'puzzle'],
  ['about', 'About Tern', 'tern'],
];
let prefsCat = 'general';
let prefsQuery = '';

function shieldFields(info) {
  return [
    field('Block ads and trackers', toggle(S.blockAds, () => setShield('blockAds')), info.blocker ? 'EasyList, EasyPrivacy and Ghostery tracker lists' : 'Lists are still downloading'),
    field('Block malware and phishing sites', toggle(S.blockMalware, () => setShield('blockMalware')), info.threatHosts ? `${info.threatHosts.toLocaleString()} known dangerous sites, refreshed daily` : 'Threat lists are still downloading'),
    field('Hide cookie banners and pop-ups', toggle(S.blockAnnoyances !== false, (v) => { updateSettings({ blockAnnoyances: v }); toast('Restart Tern to apply this'); }), 'Uses the EasyList Cookie and annoyance lists. Applies after a restart.'),
    field('HTTPS-only mode', toggle(S.httpsOnly, () => setShield('httpsOnly')), 'Upgrades every site to an encrypted connection'),
    field('Check risky downloads', toggle(S.downloadGuard, (v) => updateSettings({ downloadGuard: v })), 'Asks before keeping programs or files sent without encryption'),
    field('Remove tracking from links', toggle(S.stripTrackingParams, (v) => updateSettings({ stripTrackingParams: v })), 'Strips utm, fbclid, gclid and similar tags'),
    field('Tell sites not to sell my data', toggle(S.sendGPC, (v) => updateSettings({ sendGPC: v })), 'Sends the Global Privacy Control signal'),
  ];
}

const PREFS = {
  general: async () => {
    const isDefault = await tern.isDefault();
    const homeInput = h('input', { type: 'text', value: S.homepage.startsWith('tern:') ? '' : S.homepage, placeholder: 'https://example.com', spellcheck: 'false',
      onchange: (e) => { const u = toUrl(e.target.value); if (u && /^https?:/.test(u)) updateSettings({ homepage: u }); } });
    return [
      h('h3', {}, 'Startup'),
      field(isDefault ? 'Tern is your default browser' : 'Open links from other apps in Tern',
        isDefault ? h('span', { class: 'status on' }, h('i'), 'Default') : h('button', { class: 'btn', onclick: async () => { await tern.makeDefault(); setTimeout(prefsRefresh, 1500); } }, 'Make default'),
        isDefault ? null : (tern.platform === 'win32' ? 'Windows opens Default apps: choose Tern under Web browser.' : 'Your system may ask you to confirm.')),
      field('Reopen tabs on start', toggle(S.restoreSession, (v) => updateSettings({ restoreSession: v })), 'Restored tabs load only when you open them'),
      field('New tabs open', seg([['tern://newtab', 'Tern start page'], ['custom', 'A web page']], S.homepage.startsWith('tern:') ? 'tern://newtab' : 'custom', (v) => { updateSettings({ homepage: v === 'custom' ? 'https://duckduckgo.com/' : 'tern://newtab' }); prefsRefresh(); })),
      S.homepage.startsWith('tern:') ? null : h('div', { class: 'field' }, h('label', {}, 'Page address', homeInput)),
      field('Clock on the new tab page', toggle(S.ntClock !== false, (v) => updateSettings({ ntClock: v }))),
      (db.hiddenSites || []).length ? field(`${db.hiddenSites.length} site${db.hiddenSites.length === 1 ? '' : 's'} hidden from the new tab page`, h('button', { class: 'btn', onclick: () => { db.hiddenSites = []; saveSoon('hiddenSites', 50); prefsRefresh(); } }, 'Show again')) : null,

      h('h3', {}, 'Browsing'),
      field('Picture-in-picture when you switch away', toggle(S.autoPip !== false, (v) => updateSettings({ autoPip: v })), 'A playing video keeps going in a small window when you change tabs'),
      field('Block autoplay with sound', toggle(S.blockAutoplay !== false, (v) => updateSettings({ blockAutoplay: v })), 'Videos with sound wait until you click. Applies to newly opened tabs.'),
      Object.keys(db.siteZoom || {}).length ? field(`Zoom remembered for ${Object.keys(db.siteZoom).length} site${Object.keys(db.siteZoom).length === 1 ? '' : 's'}`, h('button', { class: 'btn', onclick: () => { db.siteZoom = {}; saveSoon('siteZoom', 50); for (const t of tabs.values()) applySiteZoom(t); prefsRefresh(); } }, 'Reset')) : null,

      h('h3', {}, 'Downloads'),
      field('Ask where to save each file', toggle(!!S.askDownloadPath, (v) => updateSettings({ askDownloadPath: v })), 'Otherwise files go to your Downloads folder'),

      h('h3', {}, 'Reader view'),
      field('Font', seg([['serif', 'Serif'], ['sans', 'Sans']], S.readerFont || 'serif', (v) => { updateSettings({ readerFont: v }); prefsRefresh(); })),
      field('Text size', h('div', {}, h('input', { type: 'number', min: 14, max: 30, value: S.readerSize || 20, onchange: (e) => updateSettings({ readerSize: Math.max(14, Math.min(30, Number(e.target.value) || 20)) }) }), ' px')),
    ];
  },

  look: async () => [
    h('h3', {}, 'Theme'),
    h('div', { class: 'theme-grid' }, THEMES.map(([id, name, base, card, ink]) => h('button', { class: 'theme-card' + (S.theme === id ? ' on' : ''), onclick: () => { updateSettings({ theme: id }); prefsRefresh(); } },
      h('span', { class: 'tc-art', style: `--b:${base};--c:${card};--i:${ink}` }, h('i'), h('b'), h('s')),
      h('span', { class: 'tc-name' }, name)))),
    h('p', { class: 'note' }, 'Arctic is white, like the bird Tern is named after. Upwraps is black with white type, after upwraps.pages.dev.'),
    field('Accent colour', h('div', { class: 'swatches' }, [
      h('button', { class: 'theme-swatch' + (!S.accent ? ' on' : ''), title: 'Use the theme’s own colour', onclick: () => { updateSettings({ accent: '' }); prefsRefresh(); } }),
      ...ACCENTS.map((c) => h('button', { class: c === S.accent ? 'on' : '', style: `background:${c}`, title: c, onclick: () => { updateSettings({ accent: c }); prefsRefresh(); } })),
    ]), 'The first circle follows the theme'),

    h('h3', {}, 'Sidebar'),
    field('Tabs', seg([['left', 'Left'], ['right', 'Right'], ['top', 'Top']], S.tabsTop ? 'top' : S.railRight ? 'right' : 'left', (v) => { updateSettings({ tabsTop: v === 'top', railRight: v === 'right' }); prefsRefresh(); }), 'Top puts tabs in a strip above the page, like Firefox'),
    field('Hide the sidebar until you point at it', toggle(!!S.compact, (v) => { updateSettings({ compact: v }); }), 'Point at the edge of the window to show it. The button at the top left, or Ctrl+B, keeps it open.'),
    field('Tab previews', toggle(S.tabPreviews !== false, (v) => updateSettings({ tabPreviews: v })), 'Rest the pointer on a tab to see the page'),
  ],

  tabs: async () => [
    h('h3', {}, 'Tabs'),
    field('Archive tabs not used for', h('select', { class: 'select', onchange: (e) => { updateSettings({ archiveAfterDays: Number(e.target.value) }); archiveStaleTabs(); } },
      [[0, 'Never'], [1, '1 day'], [3, '3 days'], [7, '1 week'], [14, '2 weeks'], [30, '1 month']].map(([v, l]) => h('option', { value: v, selected: Number(S.archiveAfterDays || 0) === v }, l))),
      h('span', {}, 'Closes them by themselves. Find them again in ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); openSheet('archived'); } }, 'Archived tabs'), '.')),
    field('Put tabs to sleep after', h('div', {}, h('input', { type: 'number', min: 0, max: 240, value: S.sleepAfterMinutes, onchange: (e) => updateSettings({ sleepAfterMinutes: Math.max(0, Number(e.target.value) || 0) }) }), ' min'), 'Frees memory. 0 keeps every tab awake.'),
    field('Saved sessions', h('button', { class: 'btn', onclick: () => openSheet('sessions') }, 'Open'), `${(db.savedSessions || []).length} saved`),

    h('h3', {}, 'Workspaces'),
    ...db.workspaces.map((w) => h('div', { class: 'field ws-field' },
      h('button', { class: 'ws-color', style: `background:${w.color}`, title: 'Change colour', onclick: () => { w.color = WS_COLORS[(WS_COLORS.indexOf(w.color) + 1) % WS_COLORS.length]; saveSoon('workspaces', 100); renderRail(); prefsRefresh(); } }),
      h('label', {}, w.name, h('small', {}, w.isolated ? 'Own cookies and logins' : 'Shares cookies with other workspaces')),
      h('span', { class: 'ws-iso', title: 'Keep this workspace’s cookies, logins and site data separate' }, 'Isolate', toggle(!!w.isolated, (v) => setIsolation(w.id, v))),
      h('button', { class: 'icon small', title: 'Rename', onclick: () => renameWorkspace(w.id) }, icon('edit')))),
    h('div', { class: 'pref-actions' }, h('button', { class: 'btn', onclick: () => newWorkspace() }, 'New workspace')),
    h('p', { class: 'note' }, 'An isolated workspace works like a separate browser profile: being signed in to a site in one workspace doesn’t sign you in anywhere else.'),
  ],

  search: async () => {
    const customInput = h('input', { type: 'text', value: S.customSearch || '', placeholder: 'https://example.com/search?q=%s', spellcheck: 'false',
      onchange: (e) => { updateSettings({ customSearch: e.target.value.trim() }); if (!customOk()) toast('The address must start with https:// and contain %s where the search goes'); } });
    return [
      h('h3', {}, 'Search engine'),
      field('Search with', h('select', { onchange: (e) => { updateSettings({ searchEngine: e.target.value }); prefsRefresh(); } },
        [...Object.entries(ENGINES).map(([k, v]) => h('option', { value: k, selected: k === S.searchEngine }, v.name)), h('option', { value: 'custom', selected: S.searchEngine === 'custom' }, 'Custom…')]),
        'Searches go straight to this engine. Tern sends nothing to anyone else.'),
      S.searchEngine === 'custom' ? h('div', { class: 'field' }, h('label', {}, 'Custom search address', h('small', {}, 'Use %s where your search words go'), customInput)) : null,
      field('Search shortcuts', h('button', { class: 'btn', onclick: () => openSheet('keywords') }, 'Manage'), `${Object.keys(db.keywords || {}).length} shortcuts, like “w” for Wikipedia`),
    ];
  },

  privacy: async () => {
    const info = await tern.shieldsInfo();
    const st = (await tern.all()).stats;
    const t = S.tunnel;
    const tst = t.enabled ? tunnel.status : 'off';
    return [
      h('div', { class: 'pref-stats' },
        h('div', {}, h('b', {}, (st.ads || 0).toLocaleString()), h('span', {}, 'ads and trackers blocked')),
        h('div', {}, h('b', {}, (st.malware || 0).toLocaleString()), h('span', {}, 'dangerous sites stopped')),
        h('div', {}, h('b', {}, (st.upgrades || 0).toLocaleString()), h('span', {}, 'connections moved to HTTPS'))),
      h('h3', {}, 'Shields'),
      ...shieldFields(info),
      h('h3', {}, 'Tunnel'),
      field(t.enabled ? ({ on: 'Connected', connecting: 'Connecting…', error: 'Not connected' }[tst] || 'On') : 'Send browsing through a proxy or Tor',
        h('button', { class: 'btn', onclick: () => openSheet('tunnel') }, t.enabled ? 'Change' : 'Set up'),
        t.enabled ? `${t.mode === 'tor' ? 'Tor' : t.url}${t.killSwitch ? ' · kill switch on' : ''}` : 'Hides your IP address from the sites you visit'),
      h('h3', {}, 'History and cookies'),
      field('Clear history and cookies when Tern closes', toggle(!!S.clearOnExit, (v) => updateSettings({ clearOnExit: v })), 'Signs you out of sites each time'),
      field('Clear browsing data', h('button', { class: 'btn', onclick: () => openSheet('clear') }, 'Clear…'), 'History, cookies and cached files'),
      h('p', { class: 'note' }, 'Private tabs never save history, cookies or cache. Their data disappears when Tern closes. Malware data comes from abuse.ch URLhaus and Phishing Army.'),
    ];
  },

  shortcuts: async () => (await SHEETS.shortcuts())[1],

  extensions: async () => [
    h('h3', {}, 'Extensions'),
    field(extList.length ? `${extList.length} extension${extList.length === 1 ? '' : 's'} installed` : 'Chrome extensions', h('button', { class: 'btn', onclick: () => openSheet('extensions') }, 'Manage'), 'From the Chrome Web Store or a folder'),
    h('h3', {}, 'Passwords'),
    field('Saved passwords', h('button', { class: 'btn', onclick: () => openSheet('passwords') }, 'Manage'), 'Encrypted with your system key and kept on this computer'),
  ],

  about: async () => [
    h('div', { class: 'pref-about' },
      h('span', { class: 'pref-logo' }, icon('tern')),
      h('div', {}, h('b', {}, `Tern ${appVersion}`), h('span', {}, { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[tern.platform] || tern.platform))),
    h('h3', {}, 'Updates'),
    field('Check for new versions', toggle(S.checkUpdates !== false, (v) => updateSettings({ checkUpdates: v })), 'Asks GitHub once when Tern starts. Nothing about you is sent.'),
    field('Download and install updates', toggle(S.autoInstallUpdates !== false, (v) => updateSettings({ autoInstallUpdates: v })), 'Downloads new versions in the background and installs them when you restart Tern. On a Mac, and in the portable or .deb versions, Tern shows a download link instead.'),
    h('div', { class: 'pref-actions' },
      h('button', { class: 'btn', onclick: () => checkUpdates(true) }, 'Check now'),
      h('button', { class: 'btn primary', id: 'update-restart', hidden: updateState.phase !== 'ready', onclick: installUpdate }, 'Restart to update'),
      h('span', { class: 'note', id: 'update-status' }, updateStatusText())),
    h('p', { class: 'note' }, 'Tern is open source under the MIT licence. Source code and releases: github.com/upwraps/tern-browser'),
  ],
};

// Puts each heading and the rows under it into one group box.
function groupPrefs(nodes) {
  const out = [];
  let box = null;
  for (const n of nodes.filter(Boolean)) {
    if (n.tagName === 'H3') { box = h('section', { class: 'pref-group' }, n); out.push(box); }
    else if (box) box.append(n);
    else out.push(n);
  }
  return out;
}

async function renderPrefs() {
  const pane = $('#prefs-body');
  const keepScroll = pane.scrollTop;
  const q = prefsQuery.trim().toLowerCase();
  const cats = q ? PREF_CATS : PREF_CATS.filter(([id]) => id === prefsCat);
  const parts = [];
  for (const [id, name] of cats) {
    const groups = groupPrefs(await PREFS[id]());
    if (q) {
      for (const g of groups) {
        if (!g.querySelectorAll) { g.hidden = !(g.textContent || '').toLowerCase().includes(q); continue; }
        // A matching group title shows the whole group; otherwise only the matching rows.
        if ((g.querySelector('h3')?.textContent || '').toLowerCase().includes(q)) continue;
        let any = false;
        for (const r of g.querySelectorAll('.field, .list-row')) { const hit = r.textContent.toLowerCase().includes(q); r.hidden = !hit; any = any || hit; }
        if (!any) g.hidden = true;
      }
      if (groups.every((g) => g.hidden)) continue;
    }
    parts.push(h('h2', { class: 'pref-title' }, name), ...groups);
  }
  if (q && !parts.length) parts.push(h('p', { class: 'pref-empty' }, `No settings match “${prefsQuery.trim()}”.`));
  pane.replaceChildren(...parts);
  pane.scrollTop = keepScroll;
  for (const b of $('#prefs-nav').children) b.classList.toggle('on', !q && b.dataset.cat === prefsCat);
}

function openPrefs(cat) {
  if (cat) prefsCat = cat;
  closeSheet();
  const p = $('#prefs');
  if (!p.dataset.ready) {
    p.dataset.ready = '1';
    $('#prefs-nav').replaceChildren(...PREF_CATS.map(([id, name, ic]) => h('button', { 'data-cat': id, onclick: () => { prefsCat = id; prefsQuery = ''; $('#prefs-search').value = ''; $('#prefs-body').scrollTop = 0; renderPrefs(); } }, icon(ic), h('span', {}, name))));
    $('#prefs-search').addEventListener('input', (e) => { prefsQuery = e.target.value; $('#prefs-body').scrollTop = 0; renderPrefs(); });
    $('#prefs-close').onclick = closePrefs;
  }
  p.hidden = false;
  document.body.classList.add('prefs-open');
  renderPrefs();
}
function closePrefs() { $('#prefs').hidden = true; document.body.classList.remove('prefs-open'); }
function prefsRefresh() { if (!$('#prefs').hidden) renderPrefs(); }
function refreshShortcuts() { openSheet('shortcuts', true); prefsRefresh(); }

// ---------- appearance ----------
let systemTheme = 'arctic';
const resolvedTheme = () => (S.theme === 'auto' ? systemTheme : S.theme);
function applyAppearance() {
  const b = document.body;
  b.classList.remove(...THEMES.map(([id]) => 'theme-' + id));
  b.classList.add('theme-' + resolvedTheme(), 'platform-' + tern.platform);
  b.classList.toggle('tabs-top', !!S.tabsTop);
  b.classList.toggle('rail-hidden', !!S.compact && !S.tabsTop);
  b.classList.toggle('rail-right', !!S.railRight && !S.tabsTop);
  // An empty accent lets the theme pick its own (black for Arctic, white for Upwraps).
  if (S.accent) { b.style.setProperty('--accent', S.accent); b.style.setProperty('--on-accent', '#fff'); }
  else { b.style.removeProperty('--accent'); b.style.removeProperty('--on-accent'); }
  refreshToolbar();
}

// ---------- shortcuts ----------
const SHORTCUT_ACTIONS = {
  palette: () => ($('#palette').hidden ? openPalette() : closePalette()),
  newTab: () => createTab(),
  privateTab: () => createTab(NEWTAB, { private: true }),
  closeTab: () => closeTab(activeByWs[ws()]),
  reopenTab,
  address: openAddress,
  nextTab: () => cycle(1), prevTab: () => cycle(-1),
  reload: () => call((wv) => wv.reload()),
  hardReload: () => call((wv) => wv.reloadIgnoringCache()),
  sidebar: toggleSidebar,
  find: openFind,
  back: () => call((wv) => wv.canGoBack() && wv.goBack()),
  forward: () => call((wv) => wv.canGoForward() && wv.goForward()),
  zoomIn: () => zoom(0.5), zoomOut: () => zoom(-0.5), zoomReset: () => zoom(0),
  print: () => call((wv) => wv.print()),
  split: () => toggleSplit(),
  focusMode: toggleFocus,
  bookmark: toggleBookmark,
  settings: () => openPrefs(),
  shields: () => openSheet('shields'),
  downloads: () => openSheet('downloads'),
  history: () => openSheet('history'),
  devtools: () => {},
  savePage, viewSource,
  mute: () => toggleMute(),
  bookmarks: () => openSheet('bookmarks'),
  clearData: () => openSheet('clear'),
  closePeek,
  reader: () => toggleReader(),
  nextWorkspace: () => cycleWorkspace(1),
  prevWorkspace: () => cycleWorkspace(-1),
  copyUrl: () => copyUrl(false),
  screenshot: () => screenshot(false),
  notes: openNotes,
  readLater: () => addToReadingList(),
  readLaterClose: () => addToReadingList(activeTab(), true),
  readingList: () => openSheet('reading'),
  share: () => openSheet('share'),
};
for (let i = 1; i <= 9; i++) SHORTCUT_ACTIONS['tab' + i] = () => { const l = wsTabs(); const t = i === 9 ? l[l.length - 1] : l[i - 1]; if (t) activate(t.id); };
function cycle(dir) {
  const l = wsTabs();
  if (l.length < 2) return;
  const i = l.findIndex((t) => t.id === activeByWs[ws()]);
  activate(l[(i + dir + l.length) % l.length].id);
}

// ---------- wiring ----------
function bindChrome() {
  $('#new-tab').onclick = () => createTab();
  $('#btn-back').onclick = () => SHORTCUT_ACTIONS.back();
  $('#btn-forward').onclick = () => SHORTCUT_ACTIONS.forward();
  $('#btn-reload').onclick = () => { const t = activeTab(); if (t?.loading) call((wv) => wv.stop()); else SHORTCUT_ACTIONS.reload(); };
  $('#btn-star').onclick = toggleBookmark;
  $('#btn-shields').onclick = () => openSheet('shields');
  $('#btn-tunnel').onclick = () => openSheet('tunnel');
  $('#btn-split').onclick = () => toggleSplit();
  $('#btn-reader').onclick = () => toggleReader();
  $('#btn-notes').onclick = openNotes;
  $('#btn-ext').onclick = () => openSheet('extensions');
  $('#btn-share').onclick = () => openSheet('share');
  $('#btn-key').addEventListener('click', (e) => { e.stopPropagation(); keyMenu(); });
  tern.on.pwForm(({ wcId, has, count }) => {
    const t = [...tabs.values()].find((x) => x.wcId === wcId);
    if (!t) return;
    t.pwForm = has; t.pwCount = count;
    if (t.id === activeByWs[ws()]) refreshToolbar();
  });
  tern.on.pwSave(offerSave);
  tern.on.storeChanged(applyStoreChange);
  tern.on.extensionsChanged((list) => refreshExtensions(list));
  tern.on.extOpenTab(({ url, active }) => createTab(url || NEWTAB, { background: !active, private: false }));
  tern.on.extSelectTab((wcId) => { const t = [...tabs.values()].find((x) => x.wcId === wcId); if (t) activate(t.id); });
  tern.on.extCloseTab((wcId) => { const t = [...tabs.values()].find((x) => x.wcId === wcId); if (t) closeTab(t.id); });
  refreshExtensions();
  tern.on.role((r) => { if (r === 'primary' && !PRIMARY) { PRIMARY = true; saveSoon('session'); saveSoon('activeWorkspace'); } });
  $('#btn-downloads').onclick = () => openSheet('downloads');
  $('#btn-menu').onclick = () => openPrefs();
  $('#btn-palette').onclick = () => openPalette();
  $('#btn-sidebar').onclick = toggleSidebar;
  $('#btn-rail').onclick = toggleSidebar;
  wireRailPeek();
  $('#sheet-close').onclick = closeSheet;
  $('#site-badge').addEventListener('click', (e) => { e.stopPropagation(); openSheet('site'); });
  // Drop links or text onto the sidebar to open them.
  $('#rail').addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/uri-list') || e.dataTransfer.types.includes('text/plain')) e.preventDefault(); });
  $('#rail').addEventListener('drop', (e) => {
    if (e.dataTransfer.getData('text/tern-tab')) return;
    const raw = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').split('\n').find((l) => l && !l.startsWith('#'));
    if (raw) { e.preventDefault(); const u = toUrl(raw.trim()); if (u) createTab(u); }
  });
  tern.on.peek(({ url, openerId }) => openPeek(url, [...tabs.values()].find((t) => t.wcId === openerId)));
  tern.on.auth(showAuth);
  tern.on.systemTheme((t) => { systemTheme = t; if (S.theme === 'auto') applyAppearance(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (!$('#sheet').hidden) closeSheet(); else if (!$('#prefs').hidden) closePrefs(); else if (!$('#find-bar').hidden) closeFind(); }
  });

  tern.on.shortcut((id) => SHORTCUT_ACTIONS[id]?.());
  tern.on.openTab(({ url, background, private: priv, openerId }) => {
    const opener = [...tabs.values()].find((t) => t.wcId === openerId);
    createTab(url, { background, private: priv || opener?.private, after: opener?.id || activeByWs[ws()] });
  });
  tern.on.openSplit(({ url }) => toggleSplit(url));
  tern.on.search((q) => createTab(searchUrl(q), { after: activeByWs[ws()] }));
  tern.on.fullscreen((on) => setFullscreen('window', on));
  let pending = false;
  tern.on.shieldEvent((ev) => {
    if (ev.type === 'blocked') {
      const t = [...tabs.values()].find((x) => x.wcId === ev.webContentsId);
      if (!t) return;
      t.blocked++;
      if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; refreshToolbar(); }); }
    } else if (ev.type === 'threat') {
      toast(`Blocked a ${ev.kind === 'phishing' ? 'phishing' : 'malware'} site: ${hostOf(ev.url)}`);
    } else if (ev.type === 'tunnel') {
      tunnel = ev;
      renderTunnel();
      if (ev.status === 'on') toast(`Tunnel connected${ev.exitIp ? '. Sites now see ' + ev.exitIp : ''}`);
      if (ev.status === 'error' && S.tunnel.enabled) toast('Tunnel not connected', { label: 'Open tunnel', run: () => openSheet('tunnel') });
    }
  });
  tern.on.download((d) => {
    const prev = downloads.get(d.id);
    downloads.set(d.id, { ...prev, ...d });
    if (!prev) toast(`Downloading ${d.name}`, { label: 'Show', run: () => openSheet('downloads') });
    if (d.state === 'completed' && prev?.state !== 'completed' && d.sha256) toast(`Downloaded ${d.name}`, { label: 'Open', run: () => tern.openDownload(d.path) });
    if (d.state === 'blocked') toast(`Blocked download of ${d.name}. ${d.reason}`);
    if (sheetKind === 'downloads') openSheet('downloads', true);
  });

  // Auto-archive checks every ten minutes.
  setInterval(archiveStaleTabs, 10 * 60000);
  setTimeout(archiveStaleTabs, 20000);

  // Tab sleeping keeps memory low on long sessions.
  setInterval(() => {
    const mins = S.sleepAfterMinutes;
    if (!mins) return;
    const now = Date.now();
    const vis = visibleIds();
    for (const t of tabs.values()) {
      if (!t.sleeping && !t.audible && !vis.includes(t.id) && now - t.lastActive > mins * 60000) sleepTab(t);
    }
  }, 30000);
}

async function start() {
  db = await tern.all();
  S = db.settings;
  systemTheme = await tern.systemTheme();
  if (!db.workspaces.some((w) => w.id === db.activeWorkspace)) db.activeWorkspace = db.workspaces[0].id;
  applyAppearance();
  bindChrome(); bindUrlbar(); bindPalette(); bindFind();
  tunnel = await tern.tunnelState();
  renderTunnel();

  let restored = false;
  if (!PRIMARY) {
    document.body.classList.toggle('private-window', PRIVATE_WINDOW);
    createTab(OPEN_URL || undefined, { quiet: !!OPEN_URL });
    appVersion = await tern.version();
    renderPanels();
    return;
  }
  if (S.restoreSession && db.session) {
    for (const w of db.workspaces) {
      const sess = db.session[w.id];
      if (!sess || !sess.tabs?.length) continue;
      sess.tabs.forEach((st, i) => {
        const isActive = i === sess.active;
        const t = createTab(st.url, { ws: w.id, title: st.title, pinned: st.pinned, favicon: st.favicon, folder: (db.folders || []).some((f) => f.id === st.folder) ? st.folder : null, background: true, sleeping: !(isActive && w.id === db.activeWorkspace) });
        if (st.lastActive) t.lastActive = st.lastActive;
        if (isActive) activeByWs[w.id] = t.id;
        restored = true;
      });
    }
  }
  if (!restored || !wsTabs().length) createTab(undefined, { quiet: true });
  else activate(activeByWs[ws()] || wsTabs()[0].id);
  for (const url of await tern.pendingUrls()) createTab(url, { quiet: true });
  appVersion = await tern.version();
  renderPanels();
  if (S.checkUpdates) setTimeout(() => checkUpdates(false), 8000);
}

start();
