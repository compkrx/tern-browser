const params = new URLSearchParams(location.search);
const target = params.get('url') || '';
const kind = params.get('kind') === 'phishing' ? 'phishing' : 'malware';
let host = target;
try { host = new URL(target).hostname; } catch {}

document.getElementById('host').textContent = host;
document.getElementById('why').textContent = kind === 'phishing'
  ? 'is a known phishing site. It imitates real services to steal passwords, card numbers and other personal details.'
  : 'is known to spread malware. Programs from it can damage your computer or steal your data.';
document.getElementById('title').textContent = kind === 'phishing' ? 'This site tries to steal your information' : 'This site spreads malware';
document.getElementById('source').textContent = kind === 'phishing'
  ? 'Flagged by the Phishing Army blocklist.' : 'Flagged by abuse.ch URLhaus.';

document.getElementById('back').onclick = () => {
  if (history.length > 1) history.back(); else location.href = 'tern://newtab/';
};
document.getElementById('proceed').onclick = async () => {
  const token = document.querySelector('meta[name="tern-token"]').content;
  await fetch(`/api/allow-threat?host=${encodeURIComponent(host)}&token=${token}`);
  if (/^https?:/.test(target)) location.href = target;
};

fetch('/api/state').then((r) => r.json()).then((s) => {
  document.body.className = 'theme-' + s.theme;
  document.documentElement.style.setProperty('--accent', s.accent);
});
