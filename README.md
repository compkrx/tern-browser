# Tern

A lean, private browser for Windows, macOS, Linux, Android and iPhone. The desktop app is built on Electron. Its layout is inspired by Zen, Firefox and Vast: vertical tabs, workspaces and a floating page card. Protection is built in: ad and tracker blocking, malware and phishing blocking, HTTPS-only mode and a tunnel switch for proxies or VPN endpoints.

Website: https://upwraps.github.io/tern-browser/

## Download

Get a build from the [latest release](https://github.com/upwraps/tern-browser/releases/latest):

- **Windows:** `Tern-Setup-<version>.exe` (installer) or `Tern-<version>-Portable.exe`. SmartScreen may warn you because the builds aren't signed: choose **More info → Run anyway**.
- **macOS:** `Tern-<version>-mac-arm64.dmg` (Apple silicon) or `-mac-x64.dmg` (Intel). The app isn't notarized, so after copying it to Applications run `xattr -cr /Applications/Tern.app` once.
- **Linux:** `Tern-<version>-linux-x86_64.AppImage` (any distribution, `chmod +x` it first) or `Tern-<version>-linux-amd64.deb`.
- **Android 8 or newer:** `Tern-<version>-android.apk`. Open it on your phone and allow installing from your browser or file manager when asked.
- **iPhone and iPad:** not in the App Store yet. Build it with Xcode from [`mobile/ios`](mobile/ios) (see [mobile/PUBLISHING.md](mobile/PUBLISHING.md)).

Every release includes `SHA256SUMS.txt` for checking downloads.

Security fixes ship on their own: a daily GitHub Actions job (`.github/workflows/electron-update.yml`) looks for a newer Electron in the same major version, checks and launches Tern with it, and publishes a patch release. A new major Electron version opens an issue instead, because it needs testing first. On phones, the web engine is the system's (Android System WebView, iOS WebKit), so it updates with the phone.

Tern updates itself from 0.14.0 on. The Windows installer and the Linux AppImage download new versions in the background and install them when you restart (Settings › Updates). On a Mac, and in the portable and .deb versions, Tern tells you about a new version and links straight to the right file. macOS only installs updates for signed apps.

## Run from source

Requires Node.js 20 or newer.

```bash
npm install
npm start
```

To build packages into `dist/` (each runs on its own platform):

```bash
npm run dist         # Windows installer and portable exe
npm run dist:mac     # macOS dmg and zip, Apple silicon and Intel
npm run dist:linux   # Linux AppImage and deb
```

Pushing a `v*` tag runs `.github/workflows/build.yml`, which builds all three on GitHub Actions and publishes a release.

## Features

**Browsing**
- Vertical tabs with essentials (pinned tiles), drag to reorder, middle-click to close
- Workspaces, each with its own colour that tints the window. A workspace can keep its own cookies and logins, like a separate profile
- Peek: Shift-click a link (or right-click → Peek link) to preview it in a floating card, then keep it as a tab or a split
- Tab folders you can collapse; links opened from a folder tab stay in the folder
- Web panels: sites like chat or music in a floating panel, using their mobile layout
- Tab menu with duplicate, pin, mute, move to workspace, close others and close below
- Split view (`Ctrl+\`), focus mode (`Ctrl+Shift+F`) and an auto-hiding sidebar (`Ctrl+B`)
- Floating address bar and command palette (`Ctrl+L`, `Ctrl+K`) that search tabs, history, bookmarks and commands. Narrow a search with `@tabs`, `@history`, `@bookmarks`, `@workspaces` or `>`
- Private tabs (`Ctrl+Shift+N`) in an in-memory session that saves nothing
- Session restore that loads tabs only when you open them, plus tab sleeping to save memory
- Reading list (`Ctrl+Alt+L`, or `Ctrl+Alt+Shift+L` to save and close the tab)
- Auto-archive: tabs you haven't used for a day, a week or a month close by themselves and wait in Archived tabs
- Starts in Arctic, an all-white theme named after the bird. Also Upwraps (black with white type, after upwraps.pages.dev), Fog, Night, Midnight, Dune, or match the system, each with its own accent or one you pick
- Flat chrome: the page sits flush against the sidebar, with a hairline at the edge and no glow
- A full settings page with categories (General, Look and feel, Tabs and workspaces, Search, Privacy and security, Keyboard shortcuts, Extensions and passwords, About) and a search box that finds any setting
- Hide the sidebar until you point at the window edge; it waits a moment before it hides, and the button at the top left keeps it open

**Everyday browsing**
- Tab layout: vertical tabs on the left or right, or a Firefox-style strip across the top
- Saved sessions: keep a workspace’s tabs and reopen them later, in place or as a new workspace
- Site notes: jot something down about a site and see it every time you return (Ctrl+Alt+N)
- Share sheet with a QR code, so you can open the page on your phone (Ctrl+Alt+S)
- Chrome extensions: install from the Chrome Web Store or load an unpacked folder. Extension buttons and popups sit in the toolbar.
- Site rules: always open a site in a chosen workspace (with that workspace’s own cookies if isolated)
- Tab previews: rest the pointer on a tab to see the page
- Change any keyboard shortcut in Settings → Keyboard shortcuts
- Several windows at once, private windows, and “Move tab to new window”; settings and bookmarks stay in sync between them
- Automatic picture-in-picture when you leave a tab with a playing video, and drag a tab onto the page to split
- History grouped by day with “forget last hour/day”; new tab page with a clock and removable sites
- Translate a page through Google Translate (only when you ask)
- Password manager: offers to save logins, fills them from the key in the address bar, and encrypts them with the system key store (DPAPI, Keychain, or libsecret/KWallet). Passwords never reach the browser UI process, and the page script runs in an isolated world
- Media player in the sidebar for audio or video playing in another tab
- Sidebar on the left or right; switch workspaces with `Ctrl+Alt+←/→`; a list of recently closed tabs
- Search shortcuts such as `w`, `yt`, `gh`, `mdn` and your own (type `w arctic tern`)
- Site styles: your own CSS per site, plus a dark-page filter
- Reader view (`Ctrl+Alt+R` or `F9`) with serif or sans text and adjustable size
- Screenshots of the visible area (`Ctrl+Shift+E`) or the whole page, copied and saved to Pictures
- Zoom remembered per site, autoplay with sound blocked until you click
- Copy link (`Ctrl+Shift+C`), copy as Markdown, close duplicate tabs
- Checks GitHub once at startup and tells you when a new version is out (can be turned off)
- Bookmarks with import and export (HTML files from Chrome, Edge, Firefox and Safari)
- Searchable history with favicons, and a new tab page of your most visited sites
- Downloads you can pause, resume and cancel, with an option to choose where each file goes
- Find in page, zoom, print, save page as, view source and developer tools
- Picture-in-picture for video, and per-tab mute
- Spell check with suggestions
- Site panel: connection status, blocked count, per-site permissions and clearing a site's cookies
- Clear browsing data (`Ctrl+Shift+Delete`), or clear history and cookies every time Tern closes
- Sign-in dialog for sites and proxies that use HTTP authentication
- Custom search engines and home page
- Set as default browser; opens links from other apps
- Recovers crashed tabs

**Protection**
- Ad, tracker and cosmetic blocking (Ghostery engine with EasyList, EasyPrivacy and Ghostery lists)
- Malware and phishing blocking from abuse.ch URLhaus and Phishing Army, refreshed daily, with a full-page warning
- Shields can be turned off per site; malware and HTTPS protection stay on
- Hides cookie banners and newsletter pop-ups (EasyList Cookie and annoyance lists)
- HTTPS-only mode that falls back to HTTP only if you allow it
- Removes tracking parameters from links (utm, fbclid, gclid and others)
- Sends the Global Privacy Control signal
- Download guard: warns before keeping programs or files sent without encryption, blocks downloads from known malware hosts and shows a SHA-256 fingerprint for every finished file
- Permission prompts for camera, microphone, location and notifications, remembered per site
- No telemetry

**Tunnel (proxy and VPN)**
- Sends all tabs through a SOCKS5, SOCKS4, HTTP or HTTPS proxy, or through Tor at `127.0.0.1:9050`
- Kill switch: blocks every page if the tunnel drops
- WebRTC is locked to the tunnel so your real IP can't leak
- Shows your exit IP (checked once with api.ipify.org when you connect)

Tern does not run VPN servers. Use your VPN provider's SOCKS5 address, an SSH tunnel (`ssh -D 1080 user@server`, then `socks5://127.0.0.1:1080`), or Tor.

## Keyboard shortcuts

| Action | Keys |
| --- | --- |
| Command palette | `Ctrl+K` |
| Address bar | `Ctrl+L` |
| New tab / private tab | `Ctrl+T` / `Ctrl+Shift+N` |
| Close / reopen tab | `Ctrl+W` / `Ctrl+Shift+T` |
| Next / previous tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Go to tab 1–9 | `Ctrl+1…9` |
| Split view | `Ctrl+\` |
| Focus mode | `Ctrl+Shift+F` |
| Sidebar | `Ctrl+B` |
| Find in page | `Ctrl+F` |
| Bookmark | `Ctrl+D` |
| Shields / downloads / history | `Ctrl+Shift+S` / `Ctrl+J` / `Ctrl+H` |
| Bookmarks / mute tab | `Ctrl+Shift+B` / `Ctrl+M` |
| Save page / view source | `Ctrl+S` / `Ctrl+U` |
| Reader view / screenshot / copy link | `Ctrl+Alt+R` / `Ctrl+Shift+E` / `Ctrl+Shift+C` |
| Clear browsing data | `Ctrl+Shift+Delete` |
| Settings | `Ctrl+,` |

On macOS, use `⌘` in place of `Ctrl`.

## Known limits

- Extensions run in normal tabs and shared workspaces only. Ad blockers that depend on Chrome’s webRequest API can’t block in Tern, because Tern’s own shields use it. The Chrome Web Store still shows a “Switch to Chrome” banner, but its Add button works.
- Builds aren't code-signed or notarized, so on a Mac updates are a download link, not an automatic install.

## Phones

Tern for Android (Kotlin, system WebView) and iOS (SwiftUI, WKWebView) live in [`mobile/`](mobile). Both have the same shields as desktop: ad and tracker blocking from open host lists, malware and phishing blocking, HTTPS-only mode and tracking-tag removal. They also have private tabs, the proxy tunnel with a kill switch, a tab switcher, bookmarks, history, downloads, find in page and reader view. Android can also be your default browser.

GitHub Actions builds both on every change and runs them in an emulator and the iOS Simulator. Release builds include the Android APK. [mobile/PUBLISHING.md](mobile/PUBLISHING.md) has the steps and listing text for the Play Store and the App Store.

## Project layout

```
src/main.js        window, sessions, tern:// pages, shortcuts, downloads, permissions
src/protection.js  request pipeline: ad blocking, threat lists, HTTPS-only, GPC, tunnel
src/store.js       JSON storage in the user-data folder
src/preload.js     the bridge between the shell and the main process
src/shell/         browser UI (tabs, sidebar, palette, panels)
src/pages/         internal pages (new tab, dangerous-site warning)
mobile/            Android and iPhone apps
rust/              Rust prototype (Tauri)
```

[NOTES.md](NOTES.md) covers how Tern was built: the timeline, how the code fits together, every bug found and how it was fixed, and the hard parts.

## Security model

Web pages run in sandboxed, context-isolated `<webview>` guests with no preload and no Node access. Only the shell gets the IPC bridge, and every IPC handler checks that the call came from the shell. Web pages can't navigate to `tern://` pages, and actions on internal pages need a token generated at each launch.
