# Tern: how it was built

This covers everything done on Tern so far: what was built and in what order, how the code fits together, the bugs found and how each was fixed, and the parts that were hard. The [README](README.md) covers using Tern. This file covers making it.

Tern was built between December 30 and December 31, 2026, by Claude (Anthropic's AI) working for upwraps, in one long conversation.

## Contents

1. [What Tern is](#what-tern-is)
2. [Timeline](#timeline)
3. [How the code fits together](#how-the-code-fits-together)
4. [Bugs found and fixed](#bugs-found-and-fixed)
5. [The hard parts](#the-hard-parts)
6. [Known limits](#known-limits)
7. [Rules followed while building](#rules-followed-while-building)

## What Tern is

A private browser for Windows, macOS and Linux, with apps for Android and iPhone. It blocks ads, trackers and malware, keeps sites on HTTPS, and can send everything through a proxy or Tor with a kill switch. Tabs sit in a sidebar, as in Zen and Arc.

It started from [Vast](https://github.com/vstxx/vast-public). Vast's code is GPL-licensed, so none of it was copied. Tern was written from scratch under the MIT licence, taking only ideas from Vast, Zen and Firefox.

| Part | Built with | Where |
|---|---|---|
| Desktop browser | Electron 45 (Chromium), plain JavaScript, no framework | `src/` |
| Android app | Kotlin, the system WebView, Material 3 | `mobile/android/` |
| iPhone and iPad app | Swift, SwiftUI, WKWebView | `mobile/ios/` |
| Rust prototype | Rust, Tauri 2, Brave's adblock-rust | `rust/` |
| Website | Plain HTML and CSS on GitHub Pages | `docs/` |
| Download page on upwraps.pages.dev | Plain HTML, part of the upwraps site | `upwraps.pages.dev/tern/` |
| Builds and releases | GitHub Actions | `.github/workflows/` |

## Timeline

Each version was released on GitHub with builds for every platform.

| Version | What it added |
|---|---|
| 0.1 | The first browser: sidebar tabs, workspaces, split view, ad and tracker blocking, malware blocking, HTTPS-only, the proxy tunnel with a kill switch. The website and a Windows installer. |
| 0.2 | macOS and Linux builds, Peek (preview a link without opening a tab), isolated workspaces (separate cookies, like profiles), history, bookmarks, downloads, find in page, zoom. |
| 0.3 | Reader view, screenshots, hiding cookie banners, blocking autoplay with sound. |
| 0.4 | Tab folders, web panels, shields per site, search shortcuts, custom site styles. |
| 0.5 | Password manager (encrypted with the system key), media controls in the sidebar, sidebar on the right. |
| 0.6 | Automatic picture-in-picture when you switch tabs, drag a tab to split, better history and new tab page. |
| 0.7 | Several windows and private windows. |
| 0.8 | Custom keyboard shortcuts and tab previews on hover. |
| 0.9 | Saved sessions, and rules that open sites in a set workspace. |
| 0.10 | Tabs on top, Firefox style, as an option. |
| 0.11 | Notes for each site, and a share sheet with a QR code. |
| 0.12 | Chrome extensions from the Chrome Web Store or a folder. |
| 0.13 | Reading list, tabs that archive themselves, the Android and iPhone apps, a privacy policy, a guide to publishing in the app stores. |
| 0.14 | Updates from inside Tern: downloads in the background, installs on restart. A daily GitHub Action that moves Tern to each Electron security update and releases it. |
| 0.15 | The white Arctic theme as the default, the Upwraps theme based on upwraps.pages.dev, flat chrome instead of a floating card, a full settings page like Zen's, and the sidebar auto-hide fix. |
| After 0.15 | Moved to the upwraps GitHub account, the download page on upwraps.pages.dev/tern, and the Rust prototype. |
| 0.15.1 | Bug fixes from a full check of the code: block lists that never updated, full screen in split view, copying, screenshots to the clipboard. |

## How the code fits together

### Desktop (`src/`)

Electron runs two kinds of process: the main process (Node.js, full access to the computer) and renderers (web pages, no direct access). Tern keeps the main process small and puts the interface in one renderer.

| File | Lines | What it does |
|---|---|---|
| `main.js` | 800 | Starts the app, creates windows, the `tern://` internal pages, downloads, updates, keyboard shortcuts, and every request the interface can make (the IPC handlers). |
| `protection.js` | 305 | The shields: the ad and tracker blocker (Ghostery's engine with EasyList and EasyPrivacy), malware and phishing lists (URLhaus, Phishing Army), HTTPS-only, stripping tracking tags from links, Global Privacy Control, the tunnel and kill switch. |
| `store.js` | 112 | Settings, bookmarks, history and the rest, saved as one JSON file. Writes go to a temp file first and are renamed over the old one, so a crash can't leave half a file. |
| `passwords.js` | 102 | Saved passwords, encrypted with the system keychain through Electron's safeStorage. |
| `extensions.js` | 161 | Chrome extensions, using electron-chrome-extensions and electron-chrome-web-store. |
| `preload.js` | 91 | The bridge between the interface and the main process. It exposes a fixed list of functions as `window.tern` and nothing else. |
| `shell/shell.js` | 2,450 | The whole interface: tabs, the sidebar, the address bar and command palette, split view, Peek, the side sheets, the settings page, themes. |
| `shell/shell.css` | 620 | Its styles, and the six themes. |
| `pages/` | 200 | The new tab page and the blocked-site warning page. |
| `inject/` | 170 | Scripts put into web pages: reader view, and filling in saved passwords. |

Web pages run in `<webview>` tags inside the interface. Each tab is one webview. Pages are sandboxed, have no Node.js, and live in a session (`persist:tern`, one per isolated workspace, or `tern-private` for private tabs).

### Phones (`mobile/`)

The apps are native rather than Electron, since Electron doesn't run on phones. Both use the system web view and carry over the same ideas: tabs, private tabs, shields, the tunnel, bookmarks, history and the reading list. The version number comes from the desktop `package.json`, so everything releases together.

### Builds (`.github/workflows/`)

- `build.yml` runs on a version tag. It builds Windows, macOS and Linux at the same time, builds and tests the Android app, and publishes a GitHub release with every file and a `SHA256SUMS.txt`.
- `mobile.yml` builds the Android app, starts it in an emulator, takes screenshots, and fails if Tern crashes. It also builds the iPhone app for the simulator and checks that it launches and loads a page.
- `electron-update.yml` runs every day. If a newer Electron of the same major version is out, it installs it, checks that Tern starts, and releases a new Tern. A new major version opens an issue instead, because those can break things.

### Rust prototype (`rust/`)

A test of Tern rebuilt in Rust. The sidebar is a small local page, and every tab is its own child web view beside it. The Rust side keeps the list of tabs, and on Windows it checks every request a page makes against Brave's blocker, through WebView2's request filter. See [rust/README.md](rust/README.md) for how it compares.

## Bugs found and fixed

These are the bugs found while building, roughly in order, with the cause and the fix.

### Desktop

| Bug | Cause | Fix |
|---|---|---|
| The page disappeared when the sidebar was set to hide itself, and in full screen | The hidden sidebar is taken out of the page layout, so the page moved into the sidebar's column, which is zero pixels wide. | The page now spans the whole layout whenever the sidebar is hidden or the window is in full screen (0.15). |
| The hidden sidebar vanished before you could click anything in it | It hid the moment the pointer left it, with no delay, and there was no way to keep it open. | It now waits a moment before it hides, stays while you're using it, has a wider edge to point at, and a button in the toolbar keeps it open (0.15). |
| Search in the settings page found a section but showed it empty | A section whose title matched still hid every row that didn't contain the word. | A matching section now shows all of its rows. |
| Updating kept the old look for existing users | The old default theme and accent had been saved as if they were choices. | A one-time migration swaps only the old default values for the new ones, never a real choice. |
| "isPrivate tabs" appeared in messages | A rename inside the code leaked into text people see. | Fixed in every message. |
| The update status could throw an error | The code checked a variable that didn't exist. | Replaced with a check that works whether or not the settings page is open. |
| The ad and tracker lists never updated | The blocker library saves its lists to a file and, once that file exists, reads it forever. Sites like YouTube change often, so frozen lists slowly break them and let new ads through. | The saved lists are used only while under a day old, and are refreshed every day while Tern is open. Offline, the old copy is still used rather than none (0.15.1). |
| A video in split view went full screen in only half the screen | Electron sizes a page by its outer element, which stayed the size of its half of the window. | The pane now grows to the whole screen while its page is in full screen, and the other pane is hidden (0.15.1). |
| Leaving a video's full screen could bring the sidebar back while the window was still full screen (F11) | One switch tracked two separate kinds of full screen. | Each is tracked on its own, and the chrome stays hidden while either is on (0.15.1). |
| In full screen the page sat 1 pixel from the edge | The hairline border around the page stayed on. | Removed in full screen (0.15.1). |
| Copy link, Copy page address and Copy QR code sometimes did nothing | The page clipboard refuses to write unless Tern's own interface has focus, and after you click into a web page it doesn't. | Copying goes through the main process, which always can (0.15.1). |
| Screenshots were never copied to the clipboard, only saved | The code used a browser-only clipboard type that doesn't exist in Electron's main process, and the error was swallowed. | Uses Electron's own image clipboard (0.15.1). |

### Phones

| Bug | Cause | Fix |
|---|---|---|
| The iPhone app crashed the moment it opened | Setting the tunnel proxy used Apple's Swift WebKit overlay, which needs a library missing from the iOS 18.5 simulator. | The proxy is set through WebKit's Objective-C method instead, which every iOS version has. |
| The iPhone build failed to compile | A few Swift mistakes: a tuple in a `guard let`, labels joined by semicolons, a `ForEach` over tuples, and a ternary mixing two types. | Each rewritten in the form Swift accepts. |
| The Android build failed | Two functions named `copy` with the same signature. | Removed the old one. |
| The Android crash test failed when Tern hadn't crashed | A Google Play Services process died on the emulator, and the test counted any crash. | The test now only counts crashes in Tern itself, and waits for the emulator to settle first. |

### Builds

| Bug | Cause | Fix |
|---|---|---|
| The iPhone test never ran on normal pushes | The workflow compared a missing input with `false`, and in GitHub's expressions a missing value equals `false`. | The input is now text ('yes' or 'no'), which can't be confused. |
| Mac builds sat waiting for hours | GitHub's Apple-silicon runners often weren't available. | The iPhone test moved to the Intel macOS runners. |
| The iPhone test page opened in Safari instead of Tern | The test used the simulator's "open URL" command, which goes to the default browser. | Tern takes a `-open` address when launched, and the test uses that. |

### Rust prototype

| Bug | Cause | Fix |
|---|---|---|
| Linking failed with "cannot open file" | Windows' 260-character limit on paths. The project folder's path is long, and the build folders inside it went over the limit. | Build into a short folder with `CARGO_TARGET_DIR`. |
| Four compile errors in the first build | adblock-rust 0.14 names things differently from older versions. | Switched to `should_block()`, `new_with_filter_set` and passing the list by value. |

### YouTube: "Sign in to confirm you're not a bot"

Not a Tern bug. On upwraps' internet connection, YouTube shows this wall instead of the video to every signed-out browser tested: Tern, the Rust prototype (which uses Microsoft Edge's engine) and a separate Chromium browser. It also appears with Tern's shields turned off. YouTube decides this from the connection, so signing in to YouTube is the fix. Without a playable video there's no full-screen button, which is likely why full screen seemed broken.

## The hard parts

**Making the tunnel leak-proof.** A proxy only helps if nothing slips past it. Tern sends DNS lookups through SOCKS5 as well, locks WebRTC to the proxy so video calls can't reveal your address, and has a kill switch that blocks every page when the proxy drops, rather than quietly falling back to a direct connection.

**Extensions in Electron.** Electron doesn't support Chrome extensions fully out of the box. Tern uses two libraries for them, and each isolated workspace needs extensions loaded into its own session, or they silently don't run there.

**Updates that install themselves.** This only works for the Windows installer and the Linux AppImage. macOS refuses to install updates to apps that aren't signed, and the portable and .deb versions can't replace themselves. Tern works out which kind it is and shows a download link when it can't update itself. The real download-and-install path has still never been run end to end. A test of it was stopped partway, so 0.15.0 is the first real update.

**The iPhone crash.** The app crashed before showing anything. The crash log named a missing library, and the only use of that library was a single line setting the proxy. Apple documents the Swift way to do it, but it isn't safe on every iOS version yet. Calling WebKit's older Objective-C method avoids the library entirely.

**Sharing one website between many sessions.** Several Claude sessions were adding projects to upwraps.pages.dev at the same time, and a deploy replaces the whole site. The session that owns the site set rules: each project in its own folder, and deploys only through a script that waits in line and refuses to publish an incomplete site.

**Rust and network blocking.** The system web views that Tauri uses don't offer one way to see every request on all platforms. On Windows, Tern reaches into WebView2 directly to filter each request. On macOS and Linux, only whole page loads can be blocked so far.

## Known limits

- The builds aren't code-signed, so Windows SmartScreen and macOS Gatekeeper warn the first time. Signing needs paid certificates.
- The Android and iPhone apps are built and tested, but not yet in the Play Store or App Store. Publishing needs developer accounts ($25 once for Google, $99 a year for Apple).
- Updates from inside Tern can't install themselves on macOS, or in the portable and .deb versions.
- The Rust prototype has only a small part of Tern's features. Its README lists what's missing.

## Rules followed while building

- No GPL code copied, so Tern can stay MIT.
- Nothing installed or changed on upwraps' computer without asking: no Java, Android SDK or Blood. Mobile builds run on GitHub's machines.
- Testing used a separate test copy of Tern with its own profile, never the copy upwraps uses.
- Nothing personal in the code or commits. Commits use GitHub's private noreply address.
- Store accounts, payments, signing keys and repository settings are left to upwraps.
