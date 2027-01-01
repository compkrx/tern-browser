// Shields: ad/tracker blocking, malware & phishing blocking, HTTPS-only,
// tracking-parameter stripping, Global Privacy Control, and the tunnel (proxy/VPN).
const fs = require('node:fs');
const path = require('node:path');
const { app, webContents } = require('electron');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');
const PRELOAD_PATH = path.resolve(require.resolve('@ghostery/adblocker-electron-preload'));
const store = require('./store');

const THREAT_FEEDS = [
  { id: 'malware', url: 'https://urlhaus.abuse.ch/downloads/hostfile/' },
  { id: 'phishing', url: 'https://phishing.army/download/phishing_army_blocklist.txt' },
];
const FEED_MAX_AGE = 24 * 60 * 60 * 1000;
const TRACKING_PARAMS = /^(utm_[a-z_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|mc_eid|mc_cid|igshid|yclid|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|twclid|ttclid|li_fat_id)$/i;

let blocker = null;
let blockerReady = false;
const threats = new Map();          // host -> 'malware' | 'phishing'
const allowedThreatHosts = new Set(); // user chose "continue anyway" this run
const upgradedHosts = new Set();
let onEvent = () => {};             // (type, payload) -> sent to the shell
let ipcRegistered = false;

const settings = () => store.get('settings');

function bumpStat(key, n = 1) {
  const s = store.get('stats');
  const today = new Date().toISOString().slice(0, 10);
  if (s.day !== today) { s.day = today; s.dayAds = 0; }
  s[key] = (s[key] || 0) + n;
  if (key === 'ads') s.dayAds += n;
  store.save();
}

// ---------- ad & tracker blocking ----------
// The lists change daily (sites like YouTube change and the lists follow), so the saved
// copy is only reused while it is under a day old. Offline, an older copy beats none.
const LIST_MAX_AGE = 24 * 60 * 60 * 1000;
const LIST_CHECK_EVERY = 6 * 60 * 60 * 1000;
const ageOf = (file) => { try { return Date.now() - fs.statSync(file).mtimeMs; } catch { return Infinity; } };
async function downloadBlockLists(full, cache) {
  const engine = await ElectronBlocker[full ? 'fromPrebuiltFull' : 'fromPrebuiltAdsAndTracking'](fetch);
  const tmp = `${cache}.tmp`;
  await fs.promises.writeFile(tmp, engine.serialize());
  await fs.promises.rename(tmp, cache);
  return engine;
}
async function loadBlockLists(full, cache) {
  const age = ageOf(cache);
  if (age < LIST_MAX_AGE) {
    try { return ElectronBlocker.deserialize(await fs.promises.readFile(cache)); } catch { /* damaged: download again */ }
  }
  try {
    return await downloadBlockLists(full, cache);
  } catch (err) {
    if (age === Infinity) throw err;
    console.warn('[tern] block lists could not be updated, using the saved copy:', err.message);
    return ElectronBlocker.deserialize(await fs.promises.readFile(cache));
  }
}
async function refreshBlockLists(full, cache) {
  if (ageOf(cache) >= LIST_MAX_AGE) await downloadBlockLists(full, cache);
}

async function initBlocker() {
  // The full engine adds the annoyance lists (cookie banners, newsletter pop-ups).
  const full = settings().blockAnnoyances !== false;
  const cache = path.join(app.getPath('userData'), full ? 'adblock-full.bin' : 'adblock-engine.bin');
  try {
    blocker = await loadBlockLists(full, cache);
    // Keep the saved lists fresh while Tern stays open; the next start uses them.
    setInterval(() => { refreshBlockLists(full, cache).catch(() => {}); }, LIST_CHECK_EVERY).unref?.();
    blocker.on('request-blocked', (req) => {
      bumpStat('ads');
      onEvent('blocked', { webContentsId: req.tabId, url: req.url });
    });
    blockerReady = true;
    syncSiteExceptions([], store.get('shieldsOff') || []);
    for (const ses of protectedSessions) enableCosmetics(ses);
  } catch (err) {
    console.error('[tern] ad blocker failed to load:', err.message);
  }
}

// ---------- malware & phishing ----------
function parseFeed(text) {
  const hosts = [];
  for (let line of text.split('\n')) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const host = (parts.length > 1 ? parts[1] : parts[0]).toLowerCase();
    if (host && host !== 'localhost' && host.includes('.')) hosts.push(host);
  }
  return hosts;
}

async function loadThreatFeeds() {
  const dir = path.join(app.getPath('userData'), 'threat-feeds');
  fs.mkdirSync(dir, { recursive: true });
  for (const feed of THREAT_FEEDS) {
    const file = path.join(dir, feed.id + '.txt');
    let text = null;
    let fresh = false;
    try {
      fresh = Date.now() - fs.statSync(file).mtimeMs < FEED_MAX_AGE;
      text = fs.readFileSync(file, 'utf8');
    } catch {}
    if (!fresh) {
      try {
        const res = await fetch(feed.url, { signal: AbortSignal.timeout(20000) });
        if (res.ok) {
          text = await res.text();
          fs.writeFileSync(file, text);
        }
      } catch (err) {
        console.warn(`[tern] could not refresh ${feed.id} feed:`, err.message);
      }
    }
    if (text) for (const h of parseFeed(text)) threats.set(h, feed.id);
  }
  console.log(`[tern] threat protection loaded ${threats.size} hosts`);
}

function threatFor(host) {
  host = host.toLowerCase();
  if (allowedThreatHosts.has(host)) return null;
  let h = host;
  while (h.includes('.')) {
    const hit = threats.get(h);
    if (hit) return hit;
    h = h.slice(h.indexOf('.') + 1);
  }
  return null;
}

function isLocalHost(host) {
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host === '[::1]';
}

function stripParams(u) {
  let changed = false;
  for (const key of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(key)) { u.searchParams.delete(key); changed = true; }
  }
  return changed;
}

// ---------- per-site shields ----------
// Sites the user turned shields off for. Malware and HTTPS protection still apply;
// only ad, tracker and cosmetic blocking stop.
function topHostFor(details, u) {
  if (details.resourceType === 'mainFrame') return u.hostname;
  try {
    const wc = webContents.fromId(details.webContentsId);
    return wc ? new URL(wc.getURL()).hostname : '';
  } catch { return ''; }
}
function shieldsOffFor(host) {
  const off = store.get('shieldsOff') || [];
  if (!host || !off.length) return false;
  let h = host.toLowerCase();
  while (h) {
    if (off.includes(h)) return true;
    const i = h.indexOf('.');
    if (i < 0) break;
    h = h.slice(i + 1);
  }
  return false;
}
function syncSiteExceptions(removed, added) {
  // Document-level exceptions also stop cosmetic filtering on those sites.
  if (!blockerReady) return;
  try {
    blocker.updateFromDiff({ added: added.map((h) => `@@||${h}^$document`), removed: removed.map((h) => `@@||${h}^$document`) });
  } catch (err) { console.error('[tern] site exception update failed:', err.message); }
}
function setSiteShields(host, on) {
  host = String(host || '').toLowerCase().replace(/^www\./, '');
  if (!/^[a-z0-9.-]+$/.test(host)) return false;
  const off = new Set(store.get('shieldsOff') || []);
  if (on) { off.delete(host); syncSiteExceptions([host], []); }
  else { off.add(host); syncSiteExceptions([], [host]); }
  store.set('shieldsOff', [...off]);
  return true;
}

// ---------- the request pipeline ----------
function onBeforeRequest(details, callback) {
  const s = settings();
  let u;
  try { u = new URL(details.url); } catch { return callback({}); }
  if (!/^(https?|wss?):$/.test(u.protocol)) return callback({});
  const isMain = details.resourceType === 'mainFrame';
  const isFrame = isMain || details.resourceType === 'subFrame';

  if (s.blockMalware && isFrame) {
    const kind = threatFor(u.hostname);
    if (kind) {
      bumpStat('malware');
      onEvent('threat', { webContentsId: details.webContentsId, url: details.url, kind });
      if (isMain) {
        return callback({ redirectURL: `tern://blocked/?kind=${kind}&url=${encodeURIComponent(details.url)}` });
      }
      return callback({ cancel: true });
    }
  }

  if (isMain) {
    if (s.httpsOnly && u.protocol === 'http:' && !isLocalHost(u.hostname) &&
        !store.get('httpsExceptions').includes(u.hostname)) {
      u.protocol = 'https:';
      upgradedHosts.add(u.hostname);
      bumpStat('upgrades');
      return callback({ redirectURL: u.toString() });
    }
    if (s.stripTrackingParams && stripParams(u)) {
      return callback({ redirectURL: u.toString() });
    }
  }

  if (s.blockAds && blockerReady && !shieldsOffFor(topHostFor(details, u))) return blocker.onBeforeRequest(details, callback);
  callback({});
}

function onHeadersReceived(details, callback) {
  if (settings().blockAds && blockerReady) {
    let u; try { u = new URL(details.url); } catch { return callback({}); }
    if (!shieldsOffFor(topHostFor(details, u))) return blocker.onHeadersReceived(details, callback);
  }
  callback({});
}

function onBeforeSendHeaders(details, callback) {
  const headers = details.requestHeaders;
  if (settings().sendGPC) headers['Sec-GPC'] = '1';
  callback({ requestHeaders: headers });
}

const protectedSessions = [];

function installPipeline(ses) {
  // Our pipeline replaces the blocker's listeners (Electron allows one per event).
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, onBeforeRequest);
  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, onHeadersReceived);
  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, onBeforeSendHeaders);
}

function enableCosmetics(ses) {
  // Cosmetic filtering hides empty ad slots. The blocker's IPC handlers are global,
  // so let it register them once, then only add its preload to further sessions.
  if (!ipcRegistered) {
    blocker.enableBlockingInSession(ses);
    ipcRegistered = true;
  } else {
    ses.registerPreloadScript({ type: 'frame', filePath: PRELOAD_PATH });
  }
  installPipeline(ses);
}

function protectSession(ses) {
  protectedSessions.push(ses);
  if (blockerReady) enableCosmetics(ses);
  else installPipeline(ses);
}

// ---------- tunnel (proxy / VPN endpoint) ----------
const PROXY_RE = /^(socks5|socks4|http|https):\/\/[^\s/:]+(:\d{1,5})$/i;
const TUNNEL_PRESETS = { tor: 'socks5://127.0.0.1:9050' };
let tunnelState = { status: 'off', exitIp: null, error: null };
let currentProxy = { mode: 'direct' };
async function setProxyAll(sessions, cfg) {
  currentProxy = cfg;
  for (const ses of sessions) await ses.setProxy(cfg);
}

function tunnelUrl(t) {
  if (t.mode === 'tor') return TUNNEL_PRESETS.tor;
  return (t.url || '').trim();
}

async function applyTunnel(sessions) {
  const t = settings().tunnel;
  if (!t.enabled) {
    await setProxyAll(sessions, { mode: 'direct' });
    tunnelState = { status: 'off', exitIp: null, error: null };
    onEvent('tunnel', tunnelState);
    return tunnelState;
  }
  const url = tunnelUrl(t);
  if (!PROXY_RE.test(url)) {
    tunnelState = { status: 'error', exitIp: null, error: 'Enter an address like socks5://host:1080' };
    if (t.killSwitch) await setProxyAll(sessions, { proxyRules: 'socks5://127.0.0.1:9' });
    onEvent('tunnel', tunnelState);
    return tunnelState;
  }
  tunnelState = { status: 'connecting', exitIp: null, error: null };
  onEvent('tunnel', tunnelState);
  await setProxyAll(sessions, { proxyRules: url, proxyBypassRules: '<local>' });
  for (const ses of sessions) await ses.closeAllConnections();
  try {
    const res = await sessions[0].fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(12000) });
    const { ip } = await res.json();
    tunnelState = { status: 'on', exitIp: ip, error: null };
  } catch (err) {
    tunnelState = { status: 'error', exitIp: null, error: 'The tunnel server did not answer. Check the address and that it is running.' };
    if (t.killSwitch) {
      // Kill switch: route everything to a dead port so nothing leaks outside the tunnel.
      await setProxyAll(sessions, { proxyRules: 'socks5://127.0.0.1:9' });
    }
  }
  onEvent('tunnel', tunnelState);
  return tunnelState;
}

module.exports = {
  initBlocker,
  loadThreatFeeds,
  protectSession,
  applyTunnel,
  applyCurrentProxy: (ses) => ses.setProxy(currentProxy),
  getTunnelState: () => tunnelState,
  threatFor: (host) => (settings().blockMalware ? threatFor(host) : null),
  allowThreatHost: (host) => allowedThreatHosts.add(host.toLowerCase()),
  wasUpgraded: (host) => upgradedHosts.has(host),
  threatCount: () => threats.size,
  blockerReady: () => blockerReady,
  setEventSink: (fn) => { onEvent = fn; },
  setSiteShields,
};
