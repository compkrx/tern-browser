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
  platform: process.platform,
  on: {
    shortcut: listen('shortcut'),
    openTab: listen('open-tab'),
    openSplit: listen('open-split'),
    search: listen('search'),
    download: listen('download'),
    shieldEvent: listen('shield-event'),
    fullscreen: listen('fullscreen'),
  },
});
