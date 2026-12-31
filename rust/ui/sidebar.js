// The sidebar: draws the tab list from what the Rust side sends, and sends clicks back.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (s) => document.querySelector(s);
const addr = $('#addr');
let snap = { tabs: [], active: null, rules: false };

const theme = localStorage.getItem('theme') || 'arctic';
document.body.className = 'theme-' + theme;
$('#theme').onclick = () => {
  const next = document.body.classList.contains('theme-arctic') ? 'upwraps' : 'arctic';
  document.body.className = 'theme-' + next;
  localStorage.setItem('theme', next);
};

function pretty(url) {
  try { const u = new URL(url); return u.hostname.replace(/^www\./, '') + (u.pathname.length > 1 ? u.pathname : ''); } catch { return url; }
}

function render() {
  const list = $('#tabs');
  list.replaceChildren(...snap.tabs.map((t) => {
    const row = document.createElement('div');
    row.className = 'tab' + (t.id === snap.active ? ' on' : '') + (t.loading ? ' loading' : '');
    row.setAttribute('role', 'listitem');
    row.title = t.url;
    const dot = document.createElement('i');
    const name = document.createElement('span');
    name.textContent = t.title || pretty(t.url);
    const close = document.createElement('button');
    close.title = 'Close tab';
    close.innerHTML = '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
    close.onclick = (e) => { e.stopPropagation(); invoke('close_tab', { id: t.id }); };
    row.onclick = () => invoke('select_tab', { id: t.id });
    row.append(dot, name, close);
    return row;
  }));
  const a = snap.tabs.find((t) => t.id === snap.active);
  if (document.activeElement !== addr) addr.value = a ? pretty(a.url) : '';
  $('#shield').textContent = a ? a.blocked : 0;
  $('#status').textContent = snap.rules ? 'Block lists loaded' : 'Loading block lists…';
}

listen('tabs', (e) => { snap = e.payload; render(); });
invoke('state').then((s) => { snap = s; render(); });

$('#bar').onsubmit = (e) => { e.preventDefault(); if (addr.value.trim()) invoke('go', { input: addr.value }); addr.blur(); };
addr.onfocus = () => { const a = snap.tabs.find((t) => t.id === snap.active); if (a) addr.value = a.url; addr.select(); };
addr.onblur = () => render();
$('#new').onclick = () => invoke('new_tab', {});
$('#back').onclick = () => invoke('nav', { action: 'back' });
$('#forward').onclick = () => invoke('nav', { action: 'forward' });
$('#reload').onclick = () => invoke('nav', { action: 'reload' });
addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === 't') { e.preventDefault(); invoke('new_tab', {}); }
  if (e.ctrlKey && e.key === 'l') { e.preventDefault(); addr.focus(); }
  if (e.ctrlKey && e.key === 'w' && snap.active) { e.preventDefault(); invoke('close_tab', { id: snap.active }); }
});
