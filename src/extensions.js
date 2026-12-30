// Chrome extensions: installs from the Chrome Web Store and from unpacked folders.
// Extensions run in the main browsing session (persist:tern). Private tabs and isolated
// workspaces use other sessions, so extensions never see them.
const path = require('node:path');
const fs = require('node:fs');
const { app, session, dialog, webContents } = require('electron');
const store = require('./store');

const PARTITION = 'persist:tern';
let ctx = null;          // { send, broadcast, currentWindow, createWindow }
let ext = null;          // ElectronChromeExtensions instance
let webStore = null;     // electron-chrome-web-store module
let ready = false;
let pendingTab = null;   // resolves the next tab the shell opens for chrome.tabs.create

const ses = () => session.fromPartition(PARTITION);
const api = () => ses().extensions || ses();
const unpackedPaths = () => store.get('unpackedExtensions') || [];

function changed() { if (ctx) ctx.broadcast('extensions-changed', list()); }

async function init(context) {
  ctx = context;
  const s = ses();
  try {
    const { ElectronChromeExtensions } = require('electron-chrome-extensions');
    ext = new ElectronChromeExtensions({
      session: s,
      createTab: (details) => openTabFor(details),
      selectTab: (wc) => ctx.send('ext-select-tab', wc.id, wc),
      removeTab: (wc) => ctx.send('ext-close-tab', wc.id, wc),
      createWindow: async (details) => {
        const url = [].concat(details.url || [])[0];
        return ctx.createWindow({ url: /^https?:/.test(url || '') ? url : undefined });
      },
      removeWindow: (w) => w.close(),
    });
    // The shell shows extension buttons; their icons come over crx://.
    ElectronChromeExtensions.handleCRXProtocol(session.defaultSession);
    session.defaultSession.registerPreloadScript({ id: 'tern-browser-action', type: 'frame', filePath: path.join(__dirname, 'vendor', 'browser-action-preload.js') });
  } catch (err) {
    console.error('Extensions unavailable:', err);
    ext = null;
  }
  try {
    webStore = require('electron-chrome-web-store');
    await webStore.installChromeWebStore({
      session: s,
      autoUpdate: true,
      beforeInstall: async (d) => {
        const perms = [...(d.manifest.permissions || []), ...(d.manifest.host_permissions || [])].filter((p) => typeof p === 'string');
        const { response } = await dialog.showMessageBox(ctx.currentWindow() || undefined, {
          type: 'question',
          buttons: ['Cancel', 'Add extension'],
          defaultId: 1, cancelId: 0,
          title: 'Add extension',
          message: `Add “${d.localizedName}” to Tern?`,
          detail: (perms.length ? `It asks to:\n• ${perms.slice(0, 12).join('\n• ')}${perms.length > 12 ? `\n• and ${perms.length - 12} more` : ''}\n\n` : '')
            + 'Extensions work in normal tabs and shared workspaces, not in private tabs or isolated workspaces.',
        });
        return { action: response === 1 ? 'allow' : 'deny' };
      },
    });
  } catch (err) {
    console.error('Chrome Web Store support unavailable:', err);
    webStore = null;
  }
  for (const dir of unpackedPaths()) {
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) continue;
    try { await api().loadExtension(dir, { allowFileAccess: false }); } catch (err) { console.error('Could not load extension', dir, err.message); }
  }
  api().on('extension-loaded', changed);
  api().on('extension-unloaded', changed);
  ready = true;
  changed();
}

// chrome.tabs.create: ask the shell for a tab and wait for its page to attach.
function openTabFor(details) {
  const w = ctx.currentWindow() || ctx.createWindow();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingTab = null; reject(new Error('Tab did not open')); }, 8000);
    pendingTab = (wc, hostWin) => { clearTimeout(timer); pendingTab = null; resolve([wc, hostWin]); };
    const url = typeof details.url === 'string' ? details.url : '';
    ctx.send('ext-open-tab', { url, active: details.active !== false }, w.webContents);
  });
}

// Called for every <webview> page a window attaches.
function attachTab(guest, hostWin) {
  if (!ext || guest.session !== ses()) return;
  try { ext.addTab(guest, hostWin); } catch {}
  if (pendingTab) pendingTab(guest, hostWin);
}

function selectTab(wcId) {
  if (!ext) return;
  const wc = webContents.fromId(Number(wcId));
  if (wc && !wc.isDestroyed() && wc.session === ses()) try { ext.selectTab(wc); } catch {}
}

function contextItems(contents, params) {
  if (!ext || contents.session !== ses()) return [];
  try { return ext.getContextMenuItems(contents, params); } catch { return []; }
}

function list() {
  if (!ready) return [];
  const unpacked = unpackedPaths().map((p) => path.resolve(p));
  return api().getAllExtensions().map((e) => {
    const m = e.manifest || {};
    return {
      id: e.id,
      name: e.name,
      version: e.version,
      description: typeof m.description === 'string' && !m.description.startsWith('__MSG_') ? m.description : '',
      unpacked: unpacked.includes(path.resolve(e.path)),
      options: (m.options_ui && m.options_ui.page) || m.options_page || '',
      mv: m.manifest_version,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

async function loadUnpacked(owner) {
  const r = await dialog.showOpenDialog(owner, { title: 'Choose an extension folder', properties: ['openDirectory'], buttonLabel: 'Load extension' });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const dir = r.filePaths[0];
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) return { ok: false, error: 'That folder has no manifest.json. Choose the folder that contains it.' };
  try {
    const e = await api().loadExtension(dir, { allowFileAccess: false });
    const paths = unpackedPaths().filter((p) => path.resolve(p) !== path.resolve(dir));
    store.set('unpackedExtensions', [...paths, dir]);
    return { ok: true, name: e.name };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function remove(id) {
  const e = api().getExtension(String(id));
  if (!e) return false;
  const isUnpacked = unpackedPaths().some((p) => path.resolve(p) === path.resolve(e.path));
  if (isUnpacked) {
    api().removeExtension(e.id);
    store.set('unpackedExtensions', unpackedPaths().filter((p) => path.resolve(p) !== path.resolve(e.path)));
  } else if (webStore) {
    await webStore.uninstallExtension(e.id, { session: ses() });
  } else {
    api().removeExtension(e.id);
  }
  changed();
  return true;
}

async function update() {
  if (!webStore || !webStore.updateExtensions) return false;
  await webStore.updateExtensions(ses());
  return true;
}

module.exports = { init, attachTab, selectTab, contextItems, list, loadUnpacked, remove, update, PARTITION, get dataDir() { return path.join(app.getPath('userData'), 'Extensions'); } };
