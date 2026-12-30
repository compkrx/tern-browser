// Copies the <browser-action-list> preload from electron-chrome-extensions (MIT) into src/vendor
// as a self-running script, so it can load as a sandboxed session preload in the shell.
// Run: node build/vendor-browser-action.js
const fs = require('node:fs');
const path = require('node:path');
const src = require.resolve('electron-chrome-extensions/browser-action');
const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(src), '..', '..', 'package.json'), 'utf8'));
const body = fs.readFileSync(src, 'utf8');
const out = `// Generated from electron-chrome-extensions ${pkg.version} (MIT, Copyright (c) 2021 Samuel Maddock).\n// Do not edit: run node build/vendor-browser-action.js\n${body}\nmodule.exports.injectBrowserAction();\n`;
fs.writeFileSync(path.join(__dirname, '..', 'src', 'vendor', 'browser-action-preload.js'), out);
console.log('wrote src/vendor/browser-action-preload.js');
