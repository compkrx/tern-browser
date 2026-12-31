# Publishing Tern to the Play Store and the App Store

Everything that can be prepared ahead of time is in this repository. The steps
below need your own developer accounts, so only you can do them.

| | Google Play | Apple App Store |
|---|---|---|
| Account | Google Play Console, $25 once | Apple Developer Program, $99 a year |
| What you upload | `Tern-<version>-android.aab` from a release | An archive built and signed in Xcode |
| Needs a Mac | No | Yes, or a CI runner with your signing certificate |
| Privacy policy URL | https://upwrapss.github.io/tern-browser/privacy.html | same |

---

## Android

### 1. Make an upload key (once)

Run this on any computer with Java installed. Keep the `.jks` file and both
passwords somewhere safe: you need the same key for every update.

```sh
keytool -genkeypair -v -keystore tern-upload.jks -alias tern -keyalg RSA -keysize 4096 -validity 10000
```

### 2. Give the key to GitHub Actions

In the repository on GitHub, open **Settings › Secrets and variables › Actions**
and add four secrets:

| Secret | Value |
|---|---|
| `TERN_KEYSTORE_B64` | The key file as base64: `base64 -w0 tern-upload.jks` (macOS: `base64 -i tern-upload.jks`) |
| `TERN_KEYSTORE_PASSWORD` | The keystore password |
| `TERN_KEY_ALIAS` | `tern` |
| `TERN_KEY_PASSWORD` | The key password |

From then on, every release has a signed `Tern-<version>-android.apk` and a
`Tern-<version>-android.aab`. Without these secrets the APK is signed with a
throwaway debug key: it installs fine, but each release has a different key, so
phones must uninstall the old version before installing a new one.

### 3. Create the app in Play Console

1. Create the app: name **Tern**, type **App**, **Free**.
2. **App content**:
   - Privacy policy: the URL above.
   - Ads: **No, my app doesn't contain ads.**
   - Data safety: **No data collected, no data shared.** Tern has no servers.
     Data is stored only on the device, and users can delete it.
   - Content rating questionnaire: category **Utility, Productivity, Communication or Other**.
     A browser can show any web content, so answer the "unrestricted internet access"
     question with **Yes**.
   - Target audience: 13 and over.
3. **Store listing**: use the text below and the screenshots from the
   `android-screenshots` artifact of the Mobile workflow (or take your own).
   The icon is `build/icon.png` scaled to 512×512.
4. Upload the `.aab` to **Testing › Internal testing** first, install it from the
   test link, then promote it to **Production**.

New personal developer accounts must run a closed test with at least 12 testers
for 14 days before they can publish to production. This is a Google rule.

### 4. Updates

Push a new `v*` tag as usual. The release gets a new signed `.aab`. The version
code comes from `package.json` (0.13.0 becomes 1300), so it always goes up.

---

## iPhone and iPad

### 1. Join the Apple Developer Program

Sign up at developer.apple.com/programs. Then, in **Certificates, Identifiers & Profiles**,
register the bundle ID `io.github.compkrx.tern`.

### 2. Build and upload from a Mac

```sh
brew install xcodegen
cd mobile/ios
xcodegen generate
open Tern.xcodeproj
```

In Xcode: select the **Tern** target › **Signing & Capabilities**, choose your
team, then **Product › Archive** and **Distribute App › App Store Connect**.

### 3. App Store Connect

1. Create a new app with the same bundle ID. Name **Tern**, primary category **Utilities**.
2. **App Privacy**: **Data Not Collected**.
3. Privacy policy URL: the URL above.
4. Age rating: answer **Unrestricted Web Access: Yes**. This sets the rating to 17+,
   which every browser on the App Store has.
5. Screenshots: 6.9-inch and 13-inch iPad sizes are required. Run the app in the
   Simulator and use **File › Save Screen**.
6. Submit for review.

### 4. Default browser (optional)

To let people choose Tern as their default browser, request the
`com.apple.developer.web-browser` entitlement from Apple (search "default browser
entitlement" on developer.apple.com). Apple checks that the app meets its
browser requirements, such as using WebKit, which Tern does. After approval, add
the entitlement in Xcode under **Signing & Capabilities**.

---

## Store listing text

**Name:** Tern

**Short description (Play, 80 characters):**
A fast, private browser that blocks ads, trackers, malware and phishing.

**Subtitle (App Store, 30 characters):**
Private browsing, built in

**Description:**

Tern is a fast, private browser with protection built in. It blocks ads,
trackers, malware and phishing sites by itself, with no extensions to install
and no account to make.

Protection
• Blocks ads and trackers on every site, using open block lists that update daily
• Stops known malware and phishing sites before they load
• HTTPS-only mode upgrades every site to an encrypted connection
• Removes tracking tags such as utm and fbclid from links
• Turn shields off for a single site if it doesn't work

Private by design
• Private tabs keep no history, cookies or site data, and forget everything when you close them
• No accounts, no analytics, no telemetry. Your history and bookmarks never leave your device
• The tunnel sends all browsing through your own proxy or through Tor (with Orbot). If the
  proxy stops, pages don't load, so your real address never leaks

Everything you expect
• Tabs with a visual tab switcher, bookmarks, history and downloads
• Find in page, reader view, desktop site and sharing
• Choose DuckDuckGo, Brave Search, Startpage, Google, Bing or Ecosia
• On Android: dark pages in dark mode, and sites on your home screen

Tern is open source under the MIT license: github.com/upwrapss/tern-browser

**Keywords (App Store, 100 characters):**
browser,private,adblock,ad blocker,privacy,tor,proxy,tracker,secure,https,fast,web

**What's new (first release):**
The first version of Tern for phones and tablets.
