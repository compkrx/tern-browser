// Reader view. Runs inside the page (main world) via executeJavaScript.
// Expects window.__ternReaderOpts = { theme, font, size } to be set first.
// Toggles a full-page overlay in a closed shadow root, built from a cleaned copy
// of the page's main article. Returns 'on', 'off' or 'none'.
(() => {
  const KEY = '__ternReader';
  if (window[KEY]) { window[KEY].remove(); window[KEY] = null; document.documentElement.style.overflow = ''; return 'off'; }

  const opts = window.__ternReaderOpts || {};
  const textLen = (el) => (el.innerText || '').replace(/\s+/g, ' ').trim().length;

  // Pick the content root: a lone <article>, else the block with the most paragraph text.
  let root = null;
  const articles = [...document.querySelectorAll('article')].filter((a) => textLen(a) > 600);
  if (articles.length === 1) root = articles[0];
  if (!root) {
    const scores = new Map();
    for (const p of document.querySelectorAll('p')) {
      const len = textLen(p);
      if (len < 60) continue;
      let el = p.parentElement, depth = 0;
      while (el && el !== document.body && depth < 3) {
        scores.set(el, (scores.get(el) || 0) + len / (depth + 1));
        el = el.parentElement; depth++;
      }
    }
    let best = 0;
    for (const [el, sc] of scores) if (sc > best) { best = sc; root = el; }
  }
  if (!root || textLen(root) < 400) return 'none';

  const KEEP = new Set(['P','H1','H2','H3','H4','H5','H6','IMG','FIGURE','FIGCAPTION','BLOCKQUOTE','UL','OL','LI','PRE','CODE','A','EM','I','STRONG','B','BR','HR','TABLE','THEAD','TBODY','TR','TD','TH','SUP','SUB','PICTURE','SOURCE','SPAN','DIV','SECTION','DL','DT','DD','MARK','SMALL','TIME','ABBR','KBD','S','U']);
  const DROP = /(^|[\s_-])(share|social|related|comment|promo|advert|ad-|ads|newsletter|subscribe|sidebar|footer|nav|menu|breadcrumb|cookie|popup|modal|banner|sponsor)([\s_-]|$)/i;

  function clean(node) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent);
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const tag = node.tagName;
    if (!KEEP.has(tag)) return null;
    const cls = (node.className && typeof node.className === 'string' ? node.className : '') + ' ' + (node.id || '');
    if ((tag === 'DIV' || tag === 'SECTION' || tag === 'UL' || tag === 'SPAN') && DROP.test(cls)) return null;
    if (node.getAttribute('aria-hidden') === 'true' || node.hidden) return null;
    const out = document.createElement(tag === 'SECTION' ? 'div' : tag.toLowerCase());
    if (tag === 'A' && node.href && /^https?:/.test(node.href)) out.setAttribute('href', node.href);
    if (tag === 'IMG') {
      const src = node.currentSrc || node.src || node.getAttribute('data-src');
      if (!src || !/^https?:/.test(src) || (node.naturalWidth && node.naturalWidth < 80)) return null;
      out.setAttribute('src', src);
      if (node.alt) out.setAttribute('alt', node.alt);
      return out;
    }
    if (tag === 'SOURCE') return null;
    for (const c of node.childNodes) { const k = clean(c); if (k) out.append(k); }
    if (!out.childNodes.length && !['BR','HR'].includes(tag)) return null;
    return out;
  }

  const body = clean(root) || document.createElement('div');
  const title = (document.querySelector('meta[property="og:title"]')?.content || document.querySelector('h1')?.innerText || document.title || '').trim();
  const firstH1 = body.querySelector('h1');
  if (firstH1 && firstH1.textContent.trim() === title) firstH1.remove();
  const site = (document.querySelector('meta[property="og:site_name"]')?.content || location.hostname.replace(/^www\./, '')).trim();
  const words = (body.textContent.match(/\S+/g) || []).length;

  const dark = opts.theme === 'night' || opts.theme === 'midnight' || opts.theme === 'upwraps';
  const pal = { arctic: ['#FFFFFF', '#15181D', '#666D76'], upwraps: ['#000000', '#F2F2F2', '#9A9A9A'], fog: ['#FBFBFA', '#1D2126', '#68707A'], dune: ['#F6F0E4', '#2B241C', '#7A6B58'], night: ['#202125', '#E4E5E7', '#9A9DA3'], midnight: ['#0E0E10', '#E8E9EB', '#8E9198'] }[opts.theme] || ['#FBFBFA', '#1D2126', '#68707A'];

  const host = document.createElement('tern-reader');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;display:block;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    :host { color-scheme: ${dark ? 'dark' : 'light'}; }
    .wrap { position: absolute; inset: 0; overflow-y: auto; background: ${pal[0]}; color: ${pal[1]}; }
    article { max-width: 680px; margin: 0 auto; padding: 72px 28px 120px; font: ${opts.size || 20}px/1.65 ${opts.font === 'sans' ? '"Segoe UI Variable Text","Segoe UI",-apple-system,system-ui,sans-serif' : 'Charter,"Iowan Old Style","Sitka Text",Cambria,Georgia,serif'}; }
    .site { font: 600 13px/1.4 "Segoe UI",-apple-system,system-ui,sans-serif; color: ${pal[2]}; margin-bottom: 10px; }
    h1.title { font-size: 1.85em; line-height: 1.18; margin: 0 0 12px; letter-spacing: -.01em; }
    .meta { font: 13px/1.4 "Segoe UI",-apple-system,system-ui,sans-serif; color: ${pal[2]}; margin-bottom: 40px; }
    h2, h3, h4 { line-height: 1.25; margin: 1.6em 0 .5em; }
    p, ul, ol, blockquote, pre, figure, table { margin: 0 0 1.1em; }
    a { color: inherit; text-decoration-color: ${pal[2]}; text-underline-offset: 2px; }
    img { max-width: 100%; height: auto; border-radius: 6px; display: block; margin: 1.4em auto; }
    figcaption { font-size: .78em; color: ${pal[2]}; text-align: center; }
    blockquote { border-left: 3px solid ${pal[2]}; padding-left: 18px; margin-left: 0; font-style: italic; }
    pre { background: ${dark ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.05)'}; padding: 14px 16px; border-radius: 8px; overflow-x: auto; font-size: .78em; line-height: 1.5; }
    code { font-family: "Cascadia Code", Consolas, Menlo, monospace; font-size: .88em; }
    table { border-collapse: collapse; font-size: .85em; display: block; overflow-x: auto; }
    td, th { border: 1px solid ${dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.12)'}; padding: 6px 10px; }
    .close { position: fixed; top: 16px; right: 22px; font: 600 13px "Segoe UI",-apple-system,system-ui,sans-serif; background: ${dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)'}; color: inherit; border: 0; border-radius: 8px; padding: 8px 12px; cursor: pointer; }
    .close:hover { background: ${dark ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.1)'}; }
  `;
  const wrap = document.createElement('div');
  wrap.className = 'wrap';
  const art = document.createElement('article');
  const s = document.createElement('div'); s.className = 'site'; s.textContent = site;
  const h = document.createElement('h1'); h.className = 'title'; h.textContent = title;
  const m = document.createElement('div'); m.className = 'meta'; m.textContent = `${Math.max(1, Math.round(words / 230))} min read`;
  const close = document.createElement('button'); close.className = 'close'; close.textContent = 'Close reader view';
  close.onclick = () => { host.remove(); window[KEY] = null; document.documentElement.style.overflow = ''; };
  art.append(s, h, m, body);
  wrap.append(art);
  shadow.append(style, wrap, close);
  document.documentElement.append(host);
  document.documentElement.style.overflow = 'hidden';
  window[KEY] = host;
  wrap.tabIndex = -1; wrap.focus();
  return 'on';
})();
