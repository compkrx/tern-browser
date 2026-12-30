// Runs in an isolated world inside web pages: the page's own scripts can't see
// these variables or the per-launch nonce, so they can't fake messages to Tern.
// It reports whether the page has a password field and offers to save logins
// when a form with a password is submitted.
(() => {
  if (window.__ternPw) return;
  window.__ternPw = true;
  const N = '__NONCE__';
  let lastHas = null;
  const report = () => {
    const has = !!document.querySelector('input[type="password"]');
    if (has !== lastHas) { lastHas = has; console.debug(N + 'F' + (has ? '1' : '0')); }
  };
  report();
  let t;
  new MutationObserver(() => { clearTimeout(t); t = setTimeout(report, 400); })
    .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['type'] });

  const USERISH = new Set(['text', 'email', 'tel', '']);
  let lastSent = '';
  function grab(scope) {
    const root = scope && scope.querySelectorAll ? scope : document;
    const pw = [...root.querySelectorAll('input[type="password"]')].find((i) => i.value);
    if (!pw) return;
    const inputs = [...root.querySelectorAll('input')];
    let user = '';
    const named = root.querySelector('input[autocomplete="username"], input[autocomplete="email"]');
    if (named && named.value) user = named.value;
    for (let i = inputs.indexOf(pw) - 1; !user && i >= 0; i--) {
      if (USERISH.has(inputs[i].type) && inputs[i].value) user = inputs[i].value;
    }
    const msg = JSON.stringify({ u: user.slice(0, 200), p: pw.value.slice(0, 500) });
    if (msg === lastSent) return;
    lastSent = msg;
    console.debug(N + 'S' + msg);
  }
  document.addEventListener('submit', (e) => grab(e.target), true);
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button, input[type="submit"], [role="button"]');
    if (b) { const f = b.form || b.closest('form'); setTimeout(() => grab(f), 0); }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.type === 'password') grab(e.target.form);
  }, true);

  // Called by Tern to fill a saved login.
  window.__ternFill = (user, pass) => {
    const pw = document.querySelector('input[type="password"]');
    if (!pw) return false;
    const set = (el, v) => {
      const proto = Object.getPrototypeOf(el);
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, v); else el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const scope = pw.form || document;
    const inputs = [...scope.querySelectorAll('input')];
    let u = scope.querySelector('input[autocomplete="username"], input[autocomplete="email"]');
    for (let i = inputs.indexOf(pw) - 1; !u && i >= 0; i--) if (USERISH.has(inputs[i].type)) u = inputs[i];
    if (u && user) set(u, user);
    set(pw, pass);
    pw.focus();
    return true;
  };
})();
