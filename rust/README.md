# Tern in Rust (prototype)

A test of what Tern looks like rebuilt in Rust on [Tauri 2](https://tauri.app). It's a prototype for comparing with the Electron version, not a replacement.

It has vertical tabs, an address bar that also searches, back, forward and reload, and the Arctic and Upwraps themes. Ad and tracker blocking uses Brave's [adblock-rust](https://github.com/brave/adblock-rust) with EasyList and EasyPrivacy. HTTPS-only mode sends http:// pages to https://, except for this computer and the local network.

## How it works

- The sidebar (`ui/`) is a small local page in its own web view. Each tab is a separate child web view to its right.
- Web pages in tabs get no access to Tern's commands. Only the sidebar does (`capabilities/shell.json`).
- On Windows, every request a tab makes (scripts, images, frames, XHR) goes through WebView2's request filter and the blocker. On macOS and Linux, only top-level page loads are checked so far.

## Build

```
cargo build --release
```

On Windows, if the folder path is very long, set `CARGO_TARGET_DIR` to a short folder first, or the linker hits the 260-character path limit.

## Compared with Electron Tern (Windows, measured December 31, 2026)

| | Electron Tern 0.15 | Rust prototype |
|---|---|---|
| App size | about 110 MB installed | 6.6 MB, one .exe |
| Memory with example.com open | 314 MB | 249 MB |
| Requests blocked on cnn.com | — | 84 |
| Engine | Chromium, bundled | WebView2 (Chromium) on Windows, WebKit on macOS and Linux |

## Not in the prototype

Chrome extensions, hiding empty ad boxes, malware lists, the tunnel and kill switch, workspaces, split view, private tabs, downloads, passwords, settings, updates, and request blocking on macOS and Linux.
