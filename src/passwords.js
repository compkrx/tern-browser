// Saved logins, encrypted with the operating system's key store (safeStorage).
// Passwords never go to the shell: it only sees sites and usernames.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { safeStorage, webContents, clipboard } = require('electron');
const store = require('./store');

const WORLD = 1077;
const NONCE = '\u2063tern' + crypto.randomBytes(12).toString('hex') + ':';
const SCRIPT = fs.readFileSync(path.join(__dirname, 'inject', 'passwords.js'), 'utf8').replace('__NONCE__', NONCE);
const pending = new Map(); // id -> {origin, username, password, at}
let send = () => {};

function available() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  // On Linux without a keyring, Chromium falls back to a hard-coded key: don't store passwords then.
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return false;
  return true;
}
const logins = () => store.get('logins') || [];
const enc = (s) => safeStorage.encryptString(s).toString('base64');
const dec = (s) => safeStorage.decryptString(Buffer.from(s, 'base64'));
const originOf = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch { return ''; } };

function wire(contents, isPrivate) {
  const inject = () => {
    if (!originOf(contents.getURL())) return;
    contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: SCRIPT }]).catch(() => {});
  };
  contents.on('dom-ready', inject);
  contents.on('console-message', (e, ...legacy) => {
    const message = (e && typeof e.message === 'string') ? e.message : legacy[1];
    if (typeof message !== 'string' || !message.startsWith(NONCE)) return;
    const kind = message[NONCE.length];
    const body = message.slice(NONCE.length + 1);
    const origin = originOf(contents.getURL());
    if (!origin) return;
    if (kind === 'F') send('pw-form', { wcId: contents.id, has: body === '1', count: listFor(origin).length }, contents);
    if (kind === 'S' && !isPrivate() && store.get('settings').offerPasswords !== false && available()) {
      let d; try { d = JSON.parse(body); } catch { return; }
      if (!d.p) return;
      const existing = logins().find((l) => l.origin === origin && l.username === d.u);
      if (existing && dec(existing.password) === d.p) return; // already saved
      if ((store.get('neverSave') || []).includes(origin)) return;
      const id = crypto.randomBytes(8).toString('hex');
      pending.set(id, { origin, username: d.u, password: d.p, at: Date.now() });
      setTimeout(() => pending.delete(id), 120000);
      send('pw-save', { id, origin, username: d.u, update: !!existing }, contents);
    }
  });
}

function listFor(origin) {
  return logins().filter((l) => l.origin === origin).map((l) => ({ id: l.id, username: l.username }));
}

const api = {
  available,
  status: () => ({ available: available(), count: logins().length }),
  list: (origin) => listFor(origin),
  all: () => logins().map((l) => ({ id: l.id, origin: l.origin, username: l.username, updated: l.updated })),
  save(id) {
    const p = pending.get(id);
    if (!p || !available()) return false;
    pending.delete(id);
    const list = logins().filter((l) => !(l.origin === p.origin && l.username === p.username));
    list.unshift({ id: crypto.randomBytes(8).toString('hex'), origin: p.origin, username: p.username, password: enc(p.password), updated: Date.now() });
    store.set('logins', list);
    return true;
  },
  never(id) {
    const p = pending.get(id);
    if (!p) return false;
    pending.delete(id);
    store.set('neverSave', [...new Set([...(store.get('neverSave') || []), p.origin])]);
    return true;
  },
  async fill(wcId, loginId) {
    const wc = webContents.fromId(wcId);
    const l = logins().find((x) => x.id === loginId);
    if (!wc || !l || originOf(wc.getURL()) !== l.origin) return false; // only on the site it was saved for
    const code = `window.__ternFill && window.__ternFill(${JSON.stringify(l.username)}, ${JSON.stringify(dec(l.password))})`;
    return wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }], true).catch(() => false);
  },
  async copy(loginId, what) {
    const l = logins().find((x) => x.id === loginId);
    if (!l) return false;
    await clipboard.writeText(what === 'password' ? dec(l.password) : l.username);
    if (what === 'password') {
      // Clear the password from the clipboard after 30 seconds if it's still there.
      const pw = dec(l.password);
      setTimeout(async () => { try { if ((await clipboard.readText()) === pw) await clipboard.writeText(''); } catch {} }, 30000);
    }
    return true;
  },
  remove(loginId) { store.set('logins', logins().filter((l) => l.id !== loginId)); return true; },
  removeNever(origin) { store.set('neverSave', (store.get('neverSave') || []).filter((o) => o !== origin)); return true; },
  setSink(fn) { send = fn; },
  wire,
};
module.exports = api;
