// Renders the Tern mark to build/icon.png (512x512) using Electron itself.
// Run with: npx electron build/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const SIZE = 512;
const html = `<!DOCTYPE html><html style="background:transparent;overflow:hidden"><body style="margin:0;background:transparent;overflow:hidden">
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 512 512">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#F3E1DB"/><stop offset="1" stop-color="#E5E9EE"/></linearGradient></defs>
  <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#g)"/>
  <g transform="translate(64 70) scale(16)">
    <path fill="#D9482B" d="M1.5 13.5c4.2-.4 7.4-1.8 9.6-4.6L14 3.2l.6 5.9 7.9-1.6-6.8 4.6c-1.9 1.3-3.4 3.3-4.4 6.4l-1.3-3.9c-2.4.3-5.3.1-8.5-1.1Z"/>
  </g>
</svg></body></html>`;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: SIZE, height: SIZE, show: false, transparent: true, frame: false, useContentSize: true, backgroundColor: "#00000000", webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 400));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE });
  const out = path.join(__dirname, 'icon.png');
  fs.writeFileSync(out, img.resize({ width: SIZE, height: SIZE }).toPNG());
  console.log('wrote', out, img.getSize());
  app.quit();
});
