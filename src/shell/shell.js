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
const ACCENTS = ['#D9482B', '#2F6FDF', '#2E9D6A', '#8A5CD6', '#C9861A', '#D14A86', '#3D4F5C'];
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
function saveSoon(key, delay = 600) {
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
      tabs: list.map((t) => ({ url: t.url, title: t.title, pinned: t.pinned, favicon: t.favicon })),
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
  if (/^(https?|tern|about):/i.test(q)) return q;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i.test(q)) return 'http://' + q;
  if (!/\s/.test(q) && /^[^\s/]+\.[a-z][a-z0-9-]{1,62}\.?(:\d+)?([/?#].*)?$/i.test(q)) return 'https://' + q;
  return searchUrl(q);
}
const searchUrl = (q) => (ENGINES[S.searchEngine] || ENGINES.duckduckgo).url.replace('%s', encodeURIComponent(q));
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
function displayUrl(u) {
  if (!u || u.startsWith(NEWTAB) || u === 'tern://newtab') return '';
  return u;
}
const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// ---------- tabs ----------
function createTab(url = S.homepage || NEWTAB, opts = {}) {
  const tab = {
    id: ++seq, ws: opts.ws || ws(), url, title: opts.title || 'New tab', favicon: opts.favicon || null,
    pinned: !!opts.pinned, private: !!opts.private, loading: false, sleeping: !!opts.sleeping,
    lastActive: Date.now(), blocked: 0, wcId: null, wv: null, error: null, audible: false, zoom: 0,
  };
  tab.view = h('div', { class: 'view', 'data-id': tab.id });
  $('#views').append(tab.view);
  tabs.set(tab.id, tab);
  const anchor = opts.after ? order.indexOf(opts.after) : -1;
  if (anchor >= 0) order.splice(anchor + 1, 0, tab.id); else order.push(tab.id);
  if (!tab.sleeping) mount(tab);
  if (!opts.background) {
    activate(tab.id);
    if (url.startsWith('tern://newtab') && !opts.quiet) setTimeout(() => openPalette(''), 0);
  } else renderRail();
  saveSoon('session');
  return tab;
}

function mount(tab) {
  const wv = document.createElement('webview');
  wv.setAttribute('partition', tab.private ? 'tern-private' : 'persist:tern');
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('src', tab.url);
  tab.wv = wv;
  tab.sleeping = false;
  tab.wcId = null;

  const touch = () => { if (tab.id === activeByWs[tab.ws] || visibleIds().includes(tab.id)) refreshToolbar(); renderTabRow(tab); };
  wv.addEventListener('dom-ready', () => {
    tab.wcId = wv.getWebContentsId();
    if (tab.zoom) wv.setZoomLevel(tab.zoom);
    touch();
  });
  wv.addEventListener('did-start-loading', () => { tab.loading = true; tab.error = null; renderError(tab); touch(); progress(tab); });
  wv.addEventListener('did-stop-loading', () => { tab.loading = false; touch(); progress(tab); });
  wv.addEventListener('page-title-updated', (e) => { tab.title = e.title; touch(); addHistory(tab, true); saveSoon('session'); });
  wv.addEventListener('page-favicon-updated', (e) => { tab.favicon = e.favicons[0] || null; renderTabRow(tab); saveSoon('session'); });
  wv.addEventListener('did-navigate', (e) => { tab.url = e.url; tab.blocked = 0; tab.favicon = null; addHistory(tab); touch(); saveSoon('session'); });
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
  wv.addEventListener('media-started-playing', () => { tab.audible = true; renderTabRow(tab); });
  wv.addEventListener('media-paused', () => { tab.audible = false; renderTabRow(tab); });
  wv.addEventListener('enter-html-full-screen', () => document.body.classList.add('fullscreen'));
  wv.addEventListener('leave-html-full-screen', () => document.body.classList.remove('fullscreen'));
  wv.addEventListener('focus', () => {
    if (split() && activeByWs[tab.ws] !== tab.id) { activeByWs[tab.ws] = tab.id; renderViews(); refreshToolbar(); renderRail(); }
  });
  tab.view.prepend(wv);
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
  if (tab.ws !== ws()) { db.activeWorkspace = tab.ws; saveSoon('activeWorkspace'); }
  const sp = split();
  if (sp && sp.left !== id && sp.right !== id) delete splitByWs[ws()];
  activeByWs[tab.ws] = id;
  tab.lastActive = Date.now();
  if (tab.sleeping) mount(tab);
  renderViews();
  renderRail();
  refreshToolbar();
  if (!tab.url.startsWith('tern://newtab')) tab.wv?.focus();
  saveSoon('session');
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
    role: 'listitem', draggable: 'true', 'data-id': tab.id, title: tab.title + (tab.sleeping ? ' (sleeping)' : ''),
    onclick: () => activate(tab.id),
    onauxclick: (e) => { if (e.button === 1) closeTab(tab.id); },
    ondragstart: (e) => e.dataTransfer.setData('text/tern-tab', String(tab.id)),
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
  tab.audible ? h('span', { class: 'audio', title: 'Playing audio' }, '♪') : null,
  h('button', { class: 'close', title: 'Close tab (Ctrl+W)', onclick: (e) => { e.stopPropagation(); closeTab(tab.id); } }, icon('close')));
  return el;
}
function renderTabRow(tab) {
  const old = document.querySelector(`.tab[data-id="${tab.id}"]`);
  if (old && tab.ws === ws()) old.replaceWith(tabRow(tab));
}

function renderRail() {
  const pinned = $('#pinned'); const list = $('#tabs');
  pinned.replaceChildren(); list.replaceChildren();
  for (const t of wsTabs()) (t.pinned ? pinned : list).append(tabRow(t));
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
  const cert = code <= -200 && code > -300;
  const [title, body] = ERRORS[String(code)] || (cert
    ? ['This site’s security certificate isn’t valid', (h2) => `Tern stopped the connection to ${h2} because its identity couldn’t be confirmed. Someone could be intercepting it.`]
    : ['This page didn’t load', (h2) => `Something went wrong reaching ${h2}.`]);
  const actions = [h('button', { class: 'btn primary', onclick: () => { tab.error = null; renderError(tab); tab.wv?.reload(); } }, 'Try again')];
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
function moveTabToWorkspace(targetId) {
  const t = activeTab();
  if (!t || targetId === t.ws) return;
  const from = t.ws;
  const rest = wsTabs(from).filter((x) => x !== t);
  t.ws = targetId;
  delete splitByWs[from];
  activeByWs[from] = rest[0]?.id || null;
  if (!rest.length) { db.activeWorkspace = from; createTab(undefined, { background: true, ws: from }); activeByWs[from] = wsTabs(from)[0].id; }
  activate(t.id);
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
  ['Duplicate tab', '', () => { const t = activeTab(); if (t) createTab(t.url, { after: t.id, private: t.private }); }],
  [activeTab()?.pinned ? 'Unpin tab' : 'Pin tab', '', () => { const t = activeTab(); if (t) { t.pinned = !t.pinned; renderRail(); saveSoon('session'); } }],
  ['Close other tabs', '', () => { const a = activeByWs[ws()]; for (const t of wsTabs()) if (t.id !== a && !t.pinned) closeTab(t.id); }],
  ['Toggle split view', 'Ctrl+\\', () => toggleSplit()],
  ['Swap split panes', '', swapSplit],
  ['Toggle focus mode', 'Ctrl+Shift+F', toggleFocus],
  ['Toggle sidebar', 'Ctrl+B', toggleSidebar],
  ['Sleep inactive tabs now', '', () => { for (const t of tabs.values()) sleepTab(t); toast('Inactive tabs are asleep'); }],
  ['Bookmark this page', 'Ctrl+D', toggleBookmark],
  ['Copy page address', '', () => { const t = activeTab(); if (t) navigator.clipboard.writeText(t.url).then(() => toast('Address copied')); }],
  ['Find in page', 'Ctrl+F', openFind],
  ['Print', 'Ctrl+P', () => call((wv) => wv.print())],
  ['Zoom in', 'Ctrl+=', () => zoom(0.5)], ['Zoom out', 'Ctrl+-', () => zoom(-0.5)], ['Reset zoom', 'Ctrl+0', () => zoom(0)],
  ['Reload', 'Ctrl+R', () => call((wv) => wv.reload())],
  ['Reload without cache', 'Ctrl+Shift+R', () => call((wv) => wv.reloadIgnoringCache())],
  ['Developer tools', 'F12', () => call((wv) => (wv.isDevToolsOpened() ? wv.closeDevTools() : wv.openDevTools()))],
  ['Open settings', 'Ctrl+,', () => openSheet('settings')],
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
    const go = url === searchUrl(q) ? { title: `Search for “${q}”`, sub: ENGINES[S.searchEngine].name } : { title: `Open ${q}`, sub: url };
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
function zoom(step) {
  call((wv, t) => {
    t.zoom = step === 0 ? 0 : Math.max(-4, Math.min(5, t.zoom + step));
    wv.setZoomLevel(t.zoom);
    toast(`Zoom ${Math.round(Math.pow(1.2, t.zoom) * 100)}%`);
  });
}
function toggleSidebar() { updateSettings({ compact: !S.compact }); document.body.classList.remove('rail-peek'); }
function toggleFocus() {
  const on = document.body.classList.toggle('focus-mode');
  if (on && !S.compact) toggleSidebar();
  if (!on && S.compact) toggleSidebar();
  toast(on ? 'Focus mode on. Point at the left edge for tabs.' : 'Focus mode off');
}
function setShield(key) { updateSettings({ [key]: !S[key] }); refreshToolbar(); toast(`${{ blockAds: 'Ad and tracker blocking', blockMalware: 'Malware protection', httpsOnly: 'HTTPS-only mode' }[key]} ${S[key] ? 'on' : 'off'}`); if (sheetKind) openSheet(sheetKind, true); }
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

let toastTimer;
function toast(msg, action) {
  const box = $('#toasts');
  const t = h('div', { class: 'toast' }, h('span', {}, msg), action ? h('button', { onclick: () => { action.run(); t.remove(); } }, action.label) : null);
  box.append(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => t.remove(), action ? 6000 : 2600);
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
  settings: () => ['Settings', [
    h('h3', {}, 'Appearance'),
    field('Theme', seg([['fog', 'Fog'], ['night', 'Night'], ['dune', 'Dune']], S.theme, (v) => { updateSettings({ theme: v }); openSheet('settings', true); })),
    field('Accent', h('div', { class: 'swatches' }, ACCENTS.map((c) => h('button', { class: c === S.accent ? 'on' : '', style: `background:${c}`, title: c, onclick: () => { updateSettings({ accent: c }); openSheet('settings', true); } })))),
    field('Auto-hide sidebar', toggle(S.compact, (v) => updateSettings({ compact: v })), 'Point at the left edge to show it. Ctrl+B switches.'),
    h('h3', {}, 'Search'),
    field('Search engine', h('select', { onchange: (e) => updateSettings({ searchEngine: e.target.value }) },
      Object.entries(ENGINES).map(([k, v]) => h('option', { value: k, selected: k === S.searchEngine }, v.name)))),
    h('h3', {}, 'Tabs and startup'),
    field('Reopen tabs on start', toggle(S.restoreSession, (v) => updateSettings({ restoreSession: v })), 'Restored tabs load only when you open them'),
    field('Put tabs to sleep after', h('div', {}, h('input', { type: 'number', min: 0, max: 240, value: S.sleepAfterMinutes, onchange: (e) => updateSettings({ sleepAfterMinutes: Math.max(0, Number(e.target.value) || 0) }) }), ' min'), 'Frees memory. 0 keeps every tab awake.'),
    h('h3', {}, 'Protection'),
    h('p', { class: 'note' }, 'Shields, malware protection and the tunnel have their own panels.'),
    h('div', { class: 'row', style: 'display:flex;gap:8px' },
      h('button', { class: 'btn', onclick: () => openSheet('shields') }, 'Open shields'),
      h('button', { class: 'btn', onclick: () => openSheet('tunnel') }, 'Open tunnel')),
    h('h3', {}, 'Browsing data'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
      h('button', { class: 'btn', onclick: clearHistory }, 'Clear history'),
      h('button', { class: 'btn', onclick: async () => { await tern.clearData({ cache: true }); toast('Cache cleared'); } }, 'Clear cache'),
      h('button', { class: 'btn', onclick: async () => { await tern.clearData({ cookies: true, cache: true }); toast('Cookies and site data cleared'); } }, 'Clear cookies and site data')),
    h('p', { class: 'note' }, 'Private tabs never save history, cookies or cache. Their data disappears when Tern closes.'),
    h('h3', {}, 'Keyboard shortcuts'),
    h('div', { class: 'kbd-grid' }, [
      ['Command palette', 'Ctrl+K'], ['Address bar', 'Ctrl+L'], ['New tab', 'Ctrl+T'], ['Private tab', 'Ctrl+Shift+N'],
      ['Close tab', 'Ctrl+W'], ['Reopen closed tab', 'Ctrl+Shift+T'], ['Next / previous tab', 'Ctrl+Tab'], ['Go to tab 1–9', 'Ctrl+1…9'],
      ['Split view', 'Ctrl+\\'], ['Focus mode', 'Ctrl+Shift+F'], ['Sidebar', 'Ctrl+B'], ['Find in page', 'Ctrl+F'],
      ['Bookmark', 'Ctrl+D'], ['Shields', 'Ctrl+Shift+S'], ['Downloads', 'Ctrl+J'], ['History', 'Ctrl+H'], ['Full screen', 'F11'],
    ].flatMap(([a, k]) => [h('span', {}, a), h('kbd', {}, k)])),
  ]],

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
      }[d.state] || d.state),
      d.sha256 ? h('div', { class: 'u', title: d.sha256 }, 'SHA-256 ' + d.sha256.slice(0, 24) + '…') : null,
      d.state === 'progressing' && d.total ? h('div', { class: 'bar' }, h('b', { style: `width:${(d.received / d.total) * 100}%` })) : null),
    d.state === 'completed' ? h('button', { class: 'btn', onclick: () => tern.openDownload(d.path) }, 'Open') : null,
    d.state === 'completed' ? h('button', { class: 'icon', title: 'Show in folder', onclick: () => tern.showDownload(d.path) }, icon('down')) : null,
  )) : [h('p', { class: 'note' }, 'Files you download appear here. Tern saves them to your Downloads folder.')]],

  history: () => {
    const list = h('div');
    const fill = (q) => {
      const nq = norm(q);
      const rows = db.history.filter((x) => !nq || score(nq, x.title, x.url)).slice(0, 200);
      list.replaceChildren(...(rows.length ? rows.map((x) => h('div', { class: 'list-row' },
        h('div', { class: 'grow', onclick: () => navigate(x.url), style: 'cursor:default' }, h('div', { class: 't' }, x.title || x.url), h('div', { class: 'u' }, `${new Date(x.last).toLocaleString()} · ${x.url}`)),
        h('button', { class: 'icon small', title: 'Remove from history', onclick: () => { db.history = db.history.filter((y) => y.url !== x.url); saveSoon('history', 200); fill(q); } }, icon('close')))) : [h('p', { class: 'note' }, q ? 'No pages match.' : 'Pages you visit appear here. Private tabs are never recorded.')]));
    };
    fill('');
    return ['History', [h('input', { class: 'search-in', placeholder: 'Search history', oninput: (e) => fill(e.target.value) }), list,
      db.history.length ? h('button', { class: 'btn', style: 'margin-top:12px', onclick: clearHistory }, 'Clear all history') : null]];
  },

  bookmarks: () => ['Bookmarks', db.bookmarks.length ? db.bookmarks.map((b) => h('div', { class: 'list-row' },
    h('div', { class: 'grow', onclick: () => navigate(b.url) }, h('div', { class: 't' }, b.title || b.url), h('div', { class: 'u' }, b.url)),
    h('button', { class: 'icon small', title: 'Remove bookmark', onclick: () => { db.bookmarks = db.bookmarks.filter((x) => x.url !== b.url); saveSoon('bookmarks', 100); openSheet('bookmarks', true); refreshToolbar(); } }, icon('close')),
  )) : [h('p', { class: 'note' }, 'Press Ctrl+D on any page to bookmark it.')]],
};

async function openSheet(kind, refresh = false) {
  if (!refresh && sheetKind === kind) { closeSheet(); return; }
  if (refresh && sheetKind !== kind) return;
  sheetKind = kind;
  const [title, body] = await SHEETS[kind]();
  $('#sheet-title').textContent = title;
  $('#sheet-body').replaceChildren(...body.filter(Boolean));
  $('#sheet').hidden = false;
}
function closeSheet() { sheetKind = null; $('#sheet').hidden = true; }

// ---------- appearance ----------
function applyAppearance() {
  const b = document.body;
  b.classList.remove('theme-fog', 'theme-night', 'theme-dune');
  b.classList.add('theme-' + S.theme);
  b.classList.toggle('rail-hidden', !!S.compact);
  document.documentElement.style.setProperty('--accent', S.accent);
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
  settings: () => openSheet('settings'),
  shields: () => openSheet('shields'),
  downloads: () => openSheet('downloads'),
  history: () => openSheet('history'),
  devtools: () => {},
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
  $('#btn-downloads').onclick = () => openSheet('downloads');
  $('#btn-menu').onclick = () => openSheet('settings');
  $('#btn-palette').onclick = () => openPalette();
  $('#btn-sidebar').onclick = toggleSidebar;
  $('#edge').addEventListener('mouseenter', () => document.body.classList.add('rail-peek'));
  $('#rail').addEventListener('mouseleave', () => document.body.classList.remove('rail-peek'));
  $('#sheet-close').onclick = closeSheet;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (!$('#sheet').hidden) closeSheet(); else if (!$('#find-bar').hidden) closeFind(); }
  });

  tern.on.shortcut((id) => SHORTCUT_ACTIONS[id]?.());
  tern.on.openTab(({ url, background, private: priv, openerId }) => {
    const opener = [...tabs.values()].find((t) => t.wcId === openerId);
    createTab(url, { background, private: priv || opener?.private, after: opener?.id || activeByWs[ws()] });
  });
  tern.on.openSplit(({ url }) => toggleSplit(url));
  tern.on.search((q) => createTab(searchUrl(q), { after: activeByWs[ws()] }));
  tern.on.fullscreen((on) => document.body.classList.toggle('fullscreen', on));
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
  if (!db.workspaces.some((w) => w.id === db.activeWorkspace)) db.activeWorkspace = db.workspaces[0].id;
  applyAppearance();
  bindChrome(); bindUrlbar(); bindPalette(); bindFind();
  tunnel = await tern.tunnelState();
  renderTunnel();

  let restored = false;
  if (S.restoreSession && db.session) {
    for (const w of db.workspaces) {
      const sess = db.session[w.id];
      if (!sess || !sess.tabs?.length) continue;
      sess.tabs.forEach((st, i) => {
        const isActive = i === sess.active;
        const t = createTab(st.url, { ws: w.id, title: st.title, pinned: st.pinned, favicon: st.favicon, background: true, sleeping: !(isActive && w.id === db.activeWorkspace) });
        if (isActive) activeByWs[w.id] = t.id;
        restored = true;
      });
    }
  }
  if (!restored || !wsTabs().length) createTab(undefined, { quiet: true });
  else activate(activeByWs[ws()] || wsTabs()[0].id);
}

start();
