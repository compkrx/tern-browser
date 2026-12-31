// Tiny JSON store kept in the user-data folder. Writes are debounced and atomic.
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const DEFAULTS = {
  settings: {
    theme: 'arctic',         // arctic | upwraps | fog | night | midnight | dune | auto
    accent: '',              // '' follows the theme
    design: 1,               // look-and-feel version, for one-time migrations
    tabLayout: 'vertical',   // vertical | horizontal
    compact: false,
    searchEngine: 'duckduckgo',
    homepage: 'tern://newtab',
    restoreSession: true,
    sleepAfterMinutes: 20,   // 0 = never
    blockAds: true,
    blockMalware: true,
    httpsOnly: true,
    sendGPC: true,
    askDownloadPath: false,
    clearOnExit: false,
    customSearch: '',
    stripTrackingParams: true,
    downloadGuard: true,
    blockAnnoyances: true,  // cookie banners, newsletter pop-ups
    blockAutoplay: true,
    checkUpdates: true,
    offerPasswords: true,
    railRight: false,
    autoPip: true,
    shortcuts: {},          // command id -> key combo, replacing the default keys
    tabPreviews: true,
    tabsTop: false,        // tabs in a strip above the page instead of the sidebar
    ntClock: true,
    readerFont: 'serif',
    readerSize: 20,
    tunnel: { enabled: false, mode: 'custom', url: '', killSwitch: true },
  },
  workspaces: [{ id: 'w1', name: 'Personal', color: '#D9482B', isolated: false }],
  activeWorkspace: 'w1',
  session: {},            // workspaceId -> [{url,title,pinned}]
  bookmarks: [],          // {url,title,added}
  history: [],            // {url,title,visits,last}
  permissions: {},        // origin -> {permission: true|false}
  httpsExceptions: [],
  siteZoom: {},           // host -> zoom level
  shieldsOff: [],         // hosts with ad and tracker blocking turned off
  siteCSS: {},            // host -> custom CSS
  siteDark: [],           // hosts shown with the dark filter
  panels: [],             // web panels: {id, url, title}
  folders: [],            // tab folders: {id, ws, name, open}
  unpackedExtensions: [], // folders of extensions loaded unpacked (main process only)
  logins: [],             // saved passwords, encrypted with safeStorage (never sent to the shell)
  hiddenSites: [],        // URLs removed from the new tab page
  siteWorkspace: {},      // site -> workspace id it always opens in
  savedSessions: [],
  notes: {},
  readingList: [],        // pages saved to read later: { url, title, added, read }
  archivedTabs: [],       // tabs closed by auto-archive: { url, title, ws, archived }              // site -> { text, updated }: the user's own notes about a site      // named sets of tabs: { id, name, created, tabs: [{ url, title, pinned }] }
  neverSave: [],         // origins the user said never to save passwords for
  keywords: {
    w: { name: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Special:Search?search=%s' },
    yt: { name: 'YouTube', url: 'https://www.youtube.com/results?search_query=%s' },
    gh: { name: 'GitHub', url: 'https://github.com/search?q=%s' },
    mdn: { name: 'MDN', url: 'https://developer.mozilla.org/en-US/search?q=%s' },
    r: { name: 'Reddit', url: 'https://www.reddit.com/search/?q=%s' },
    maps: { name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/search?query=%s' },
    g: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
    ddg: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  },
  stats: { ads: 0, malware: 0, upgrades: 0, day: '', dayAds: 0 },
};

let file;
let data;
let timer;

function load() {
  file = path.join(app.getPath('userData'), 'tern-data.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    data = { ...structuredClone(DEFAULTS), ...raw };
    data.settings = { ...DEFAULTS.settings, ...raw.settings, tunnel: { ...DEFAULTS.settings.tunnel, ...(raw.settings || {}).tunnel } };
    // 0.15 moved the defaults to the white Arctic theme. Swap only the old default values, never a choice someone made.
    if (!data.settings.design) {
      if (data.settings.theme === 'fog') data.settings.theme = 'arctic';
      if (data.settings.accent === '#D9482B') data.settings.accent = '';
      data.settings.design = 1;
    }
  } catch {
    data = structuredClone(DEFAULTS);
  }
  return data;
}

function flush() {
  clearTimeout(timer);
  timer = null;
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function save() {
  if (!timer) timer = setTimeout(flush, 400);
}

function get(key) { return key ? data[key] : data; }
function set(key, value) { data[key] = value; save(); }

module.exports = { load, get, set, save, flush, DEFAULTS };
