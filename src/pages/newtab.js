const ENGINES = {
  duckduckgo: ['DuckDuckGo', 'https://duckduckgo.com/?q=%s'],
  brave: ['Brave Search', 'https://search.brave.com/search?q=%s'],
  startpage: ['Startpage', 'https://www.startpage.com/do/search?q=%s'],
  google: ['Google', 'https://www.google.com/search?q=%s'],
  bing: ['Bing', 'https://www.bing.com/search?q=%s'],
  ecosia: ['Ecosia', 'https://www.ecosia.org/search?q=%s'],
};
const COLORS = ['#3D6B8C', '#2E9D6A', '#8A5CD6', '#C9861A', '#D14A86', '#2F6FDF', '#5F7382', '#B5543A'];
const q = document.getElementById('q');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

fetch('/api/state').then((r) => r.json()).then((s) => {
  document.body.className = 'theme-' + s.theme;
  document.documentElement.style.setProperty('--accent', s.accent);
  const [name, url] = ENGINES[s.searchEngine] || ENGINES.duckduckgo;
  q.placeholder = `Search with ${name}`;
  document.getElementById('f').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = q.value.trim();
    if (v) location.href = url.replace('%s', encodeURIComponent(v));
  });

  const ledger = document.getElementById('ledger');
  const n = (x) => (x || 0).toLocaleString();
  const parts = [];
  if (s.shields.ads) parts.push(['Shields stopped ', n(s.stats.dayAds), ` ad${s.stats.dayAds === 1 ? '' : 's'} and trackers today`]);
  if (s.shields.malware && s.stats.malware) parts.push([', and ', n(s.stats.malware), ` dangerous site${s.stats.malware === 1 ? '' : 's'} so far`]);
  if (!parts.length) parts.push(['Shields are off. Turn them on from the shield button in the toolbar', '', '']);
  for (const [a, b, c] of parts) { ledger.append(a); if (b) ledger.append(el('b', null, b)); ledger.append(c); }
  ledger.append('. ');
  if (s.tunnel.status === 'on') ledger.append(el('span', 'tunnel', `You’re browsing through the tunnel${s.tunnel.exitIp ? ' as ' + s.tunnel.exitIp : ''}.`));

  const sites = document.getElementById('sites');
  if (!s.topSites.length) {
    sites.replaceWith(el('p', 'empty-sites', 'Sites you visit often will appear here.'));
    return;
  }
  s.topSites.forEach((site, i) => {
    let host = site.url;
    try { host = new URL(site.url).hostname.replace(/^www\./, ''); } catch {}
    const a = el('a', 'site');
    a.href = site.url;
    a.title = site.title || host;
    const dot = el('i', null, host[0].toUpperCase());
    dot.style.background = COLORS[[...host].reduce((h, c) => h + c.charCodeAt(0), 0) % COLORS.length];
    a.append(dot, el('span', null, (site.title || host).slice(0, 60)));
    sites.append(a);
  });
});
