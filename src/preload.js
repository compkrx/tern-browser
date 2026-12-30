// Bridge for the browser shell only (web pages never get this preload).
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (fn) => {
  const h = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('tern', {
  all: () => ipcRenderer.invoke('store:all'),
  set: (key, value) => ipcRenderer.invoke('store:set', key, value),
  applyTunnel: () => ipcRenderer.invoke('tunnel:apply'),
  tunnelState: () => ipcRenderer.invoke('tunnel:state'),
  allowHttp: (host) => ipcRenderer.invoke('https:allow', host),
  wasUpgraded: (host) => ipcRenderer.invoke('https:wasUpgraded', host),
  clearData: (what) => ipcRenderer.invoke('data:clear', what),
  shieldsInfo: () => ipcRenderer.invoke('shields:info'),
  openDownload: (p) => ipcRenderer.invoke('download:open', p),
  showDownload: (p) => ipcRenderer.invoke('download:show', p),
  devtools: (id) => ipcRenderer.invoke('guest:devtools', id),
  print: (id) => ipcRenderer.invoke('guest:print', id),
  version: () => ipcRenderer.invoke('app:version'),
  systemTheme: () => ipcRenderer.invoke('theme:system'),
  ensureSession: (partition) => ipcRenderer.invoke('session:ensure', partition),
  setPeek: (open) => ipcRenderer.invoke('peek:state', open),
  popupMenu: (items) => ipcRenderer.invoke('menu:popup', items),
  pendingUrls: () => ipcRenderer.invoke('app:pendingUrls'),
  isDefault: () => ipcRenderer.invoke('default:get'),
  makeDefault: () => ipcRenderer.invoke('default:set'),
  answerAuth: (id, user, pass) => ipcRenderer.invoke('auth:respond', id, user, pass),
  savePage: (id) => ipcRenderer.invoke('page:save', id),
  toggleReader: (id, opts) => ipcRenderer.invoke('reader:toggle', id, opts),
  screenshot: (id, full) => ipcRenderer.invoke('screenshot:take', id, full),
  checkUpdates: () => ipcRenderer.invoke('updates:check'),
  setSiteShields: (host, on) => ipcRenderer.invoke('shields:site', host, on),
  passwords: {
    status: () => ipcRenderer.invoke('pw:status'),
    list: (origin) => ipcRenderer.invoke('pw:list', origin),
    all: () => ipcRenderer.invoke('pw:all'),
    save: (id) => ipcRenderer.invoke('pw:save', id),
    never: (id) => ipcRenderer.invoke('pw:never', id),
    fill: (wcId, id) => ipcRenderer.invoke('pw:fill', wcId, id),
    copy: (id, what) => ipcRenderer.invoke('pw:copy', id, what),
    remove: (id) => ipcRenderer.invoke('pw:remove', id),
    neverList: () => ipcRenderer.invoke('pw:neverList'),
    removeNever: (origin) => ipcRenderer.invoke('pw:removeNever', origin),
  },
  exportBookmarks: (list) => ipcRenderer.invoke('bookmarks:export', list),
  importBookmarks: () => ipcRenderer.invoke('bookmarks:import'),
  controlDownload: (id, action) => ipcRenderer.invoke('download:control', id, action),
  clearSite: (origin, partition) => ipcRenderer.invoke('site:clear', origin, partition),
  platform: process.platform,
  on: {
    shortcut: listen('shortcut'),
    openTab: listen('open-tab'),
    openSplit: listen('open-split'),
    search: listen('search'),
    download: listen('download'),
    shieldEvent: listen('shield-event'),
    fullscreen: listen('fullscreen'),
    peek: listen('peek'),
    systemTheme: listen('system-theme'),
    auth: listen('auth-request'),
    pwForm: listen('pw-form'),
    pwSave: listen('pw-save'),
  },
});
