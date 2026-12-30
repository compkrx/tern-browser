import SwiftUI
import UIKit
import WebKit

/// A saved page: a bookmark, a history visit or a download.
struct Entry: Codable, Identifiable, Hashable {
    var id: String { url + "\(time)" }
    let url: String
    var title: String
    var time: Date
}

/// Bookmarks, history and downloads, saved as JSON in Application Support.
final class Library: ObservableObject {
    @Published var bookmarks: [Entry] = []
    @Published var history: [Entry] = []
    @Published var downloads: [Entry] = []
    @Published var reading: [Entry] = []

    private let dir: URL = {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    init() {
        bookmarks = load("bookmarks")
        history = load("history")
        downloads = load("downloads")
        reading = load("reading")
    }

    private func load(_ name: String) -> [Entry] {
        guard let data = try? Data(contentsOf: dir.appendingPathComponent("\(name).json")) else { return [] }
        return (try? JSONDecoder().decode([Entry].self, from: data)) ?? []
    }
    private func save(_ name: String, _ list: [Entry]) {
        let url = dir.appendingPathComponent("\(name).json")
        DispatchQueue.global(qos: .utility).async { if let d = try? JSONEncoder().encode(list) { try? d.write(to: url, options: .atomic) } }
    }

    /// Bookmarks first, then history, matching the typed text. Runs on the device only.
    struct Suggestion: Identifiable { let entry: Entry; let bookmarked: Bool; var id: String { entry.url } }

    func suggestions(for query: String, limit: Int = 6) -> [Suggestion] {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return [] }
        var seen = Set<String>()
        var out: [Suggestion] = []
        for (list, marked) in [(bookmarks, true), (history, false)] {
            for e in list where out.count < limit && (e.url.localizedCaseInsensitiveContains(q) || e.title.localizedCaseInsensitiveContains(q)) && seen.insert(e.url).inserted {
                out.append(Suggestion(entry: e, bookmarked: marked))
            }
        }
        return out
    }

    func isBookmarked(_ url: URL?) -> Bool { guard let s = url?.absoluteString else { return false }; return bookmarks.contains { $0.url == s } }
    @discardableResult func toggleBookmark(_ url: URL, title: String) -> Bool {
        let s = url.absoluteString
        if let i = bookmarks.firstIndex(where: { $0.url == s }) { bookmarks.remove(at: i); save("bookmarks", bookmarks); return false }
        bookmarks.insert(Entry(url: s, title: title.isEmpty ? s : title, time: Date()), at: 0)
        save("bookmarks", bookmarks)
        return true
    }
    func removeBookmarks(_ e: [Entry]) { bookmarks.removeAll { e.contains($0) }; save("bookmarks", bookmarks) }

    func addHistory(_ url: URL, title: String) {
        guard url.scheme == "http" || url.scheme == "https" else { return }
        let s = url.absoluteString
        if let top = history.first, top.url == s {
            history[0].title = title.isEmpty ? top.title : title
            history[0].time = Date()
        } else {
            history.insert(Entry(url: s, title: title.isEmpty ? s : title, time: Date()), at: 0)
            if history.count > 5000 { history.removeLast(history.count - 5000) }
        }
        save("history", history)
    }
    func removeHistory(_ e: [Entry]) { history.removeAll { e.contains($0) }; save("history", history) }
    func clearHistory() { history = []; save("history", history) }

    func addDownload(_ url: URL, name: String) {
        downloads.insert(Entry(url: url.absoluteString, title: name, time: Date()), at: 0)
        save("downloads", downloads)
    }
    @discardableResult func addReading(_ url: URL, title: String) -> Bool {
        guard url.scheme == "http" || url.scheme == "https" else { return false }
        let s = url.absoluteString
        if reading.contains(where: { $0.url == s }) { return false }
        reading.insert(Entry(url: s, title: title.isEmpty ? s : title, time: Date()), at: 0)
        save("reading", reading)
        return true
    }
    func removeReading(_ e: [Entry]) { reading.removeAll { e.contains($0) }; save("reading", reading) }

    func removeDownloads(_ e: [Entry]) { downloads.removeAll { e.contains($0) }; save("downloads", downloads) }

    /// New tab tiles: bookmarks first, then the most visited sites.
    func topSites(_ n: Int) -> [Entry] {
        var out: [Entry] = []
        var seen = Set<String>()
        for b in bookmarks where out.count < n {
            let h = Address.host(URL(string: b.url))
            if seen.insert(h).inserted { out.append(b) }
        }
        let counts = Dictionary(grouping: history, by: { Address.host(URL(string: $0.url)) }).sorted { $0.value.count > $1.value.count }
        for (h, v) in counts where out.count < n && !h.isEmpty {
            if seen.insert(h).inserted { out.append(Entry(url: "https://\(h)/", title: v.first?.title ?? h, time: .distantPast)) }
        }
        return out
    }
}

/// One tab: a WKWebView and what the toolbar shows about it.
final class BrowserTab: NSObject, ObservableObject, Identifiable, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let id = UUID()
    let isPrivate: Bool
    let webView: WKWebView
    @Published var url: URL?
    @Published var title = ""
    @Published var progress = 0.0
    @Published var isLoading = false
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var desktop = false
    var thumb: UIImage?
    weak var browser: Browser?
    private var observers: [NSKeyValueObservation] = []
    private var upgraded = Set<String>()
    private var allowHttp = Set<String>()
    private var downloadNames: [ObjectIdentifier: (URL, String)] = [:]

    init(isPrivate: Bool, browser: Browser, configuration: WKWebViewConfiguration? = nil) {
        self.isPrivate = isPrivate
        self.browser = browser
        let config = configuration ?? BrowserTab.configuration(isPrivate: isPrivate, browser: browser)
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.isFindInteractionEnabled = true
        webView.isInspectable = false
        let refresh = UIRefreshControl()
        refresh.addTarget(self, action: #selector(pullToRefresh), for: .valueChanged)
        webView.scrollView.refreshControl = refresh
        if let rules = Shields.shared.ruleList, Pref.bool(Pref.blockAds) { config.userContentController.add(rules) }
        observers = [
            webView.observe(\.estimatedProgress) { [weak self] w, _ in DispatchQueue.main.async { self?.progress = w.estimatedProgress } },
            webView.observe(\.title) { [weak self] w, _ in DispatchQueue.main.async { self?.title = w.title ?? "" } },
            webView.observe(\.url) { [weak self] w, _ in DispatchQueue.main.async { self?.url = w.url } },
            webView.observe(\.isLoading) { [weak self] w, _ in DispatchQueue.main.async {
                self?.isLoading = w.isLoading
                if !w.isLoading { w.scrollView.refreshControl?.endRefreshing() }
            } },
            webView.observe(\.canGoBack) { [weak self] w, _ in DispatchQueue.main.async { self?.canGoBack = w.canGoBack } },
            webView.observe(\.canGoForward) { [weak self] w, _ in DispatchQueue.main.async { self?.canGoForward = w.canGoForward } },
        ]
    }

    @objc private func pullToRefresh() {
        if url == nil { webView.scrollView.refreshControl?.endRefreshing() } else { webView.reload() }
    }

    static func configuration(isPrivate: Bool, browser: Browser) -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = isPrivate ? browser.privateStore : .default()
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = .audio
        c.defaultWebpagePreferences.allowsContentJavaScript = Pref.bool(Pref.javascript)
        c.defaultWebpagePreferences.preferredContentMode = .mobile
        c.preferences.isFraudulentWebsiteWarningEnabled = true
        c.upgradeKnownHostsToHTTPS = Pref.bool(Pref.httpsOnly)
        Tunnel.apply(to: c.websiteDataStore)
        return c
    }

    func load(_ target: URL) {
        url = target
        webView.load(URLRequest(url: route(target) ?? target))
    }

    func setDesktop(_ on: Bool) {
        desktop = on
        webView.configuration.defaultWebpagePreferences.preferredContentMode = on ? .desktop : .mobile
        webView.customUserAgent = on ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15" : nil
        webView.reload()
    }

    func applyRules(_ list: WKContentRuleList) {
        let ucc = webView.configuration.userContentController
        ucc.removeAllContentRuleLists()
        if Pref.bool(Pref.blockAds) && !Shields.shieldsOff(Address.host(webView.url)) { ucc.add(list) }
    }

    func capture() {
        guard webView.bounds.width > 0, url != nil else { return }
        let cfg = WKSnapshotConfiguration()
        cfg.snapshotWidth = 360
        webView.takeSnapshot(with: cfg) { [weak self] img, _ in self?.thumb = img }
    }

    /// Returns a different address to load instead, or nil to load this one.
    private func route(_ target: URL) -> URL? {
        var out: URL?
        if Pref.bool(Pref.stripTracking), let c = Shields.clean(target) { out = c }
        if target.scheme == "http", Pref.bool(Pref.httpsOnly) {
            let h = Address.host(target)
            if !h.isEmpty, !allowHttp.contains(h), !h.hasSuffix(".onion"), h != "localhost",
               var c = URLComponents(url: out ?? target, resolvingAgainstBaseURL: false) {
                c.scheme = "https"
                upgraded.insert(h)
                out = c.url
            }
        }
        return out
    }

    // MARK: navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let target = action.request.url else { return decisionHandler(.allow) }
        let scheme = target.scheme?.lowercased() ?? ""
        if !["http", "https", "about", "data", "blob", "file"].contains(scheme) {
            UIApplication.shared.open(target)
            return decisionHandler(.cancel)
        }
        guard action.targetFrame?.isMainFrame ?? true else { return decisionHandler(.allow) }
        let host = Address.host(target)
        if Pref.bool(Pref.blockMalware) && Shields.shared.isThreat(host) {
            decisionHandler(.cancel)
            webView.loadHTMLString(Shields.blockPage(host), baseURL: nil)
            return
        }
        if action.shouldPerformDownload { return decisionHandler(.download) }
        if let other = route(target) {
            decisionHandler(.cancel)
            webView.load(URLRequest(url: other))
            return
        }
        // Per-site shields: drop the ad rules on sites the user turned them off for.
        if let rules = Shields.shared.ruleList { applyRules(rules) }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if !response.canShowMIMEType || (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") == true {
            return decisionHandler(.download)
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if !isPrivate, let u = webView.url { browser?.library.addHistory(u, title: webView.title ?? "") }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        guard let failing = ns.userInfo[NSURLErrorFailingURLErrorKey] as? URL, failing.scheme == "https" else { return }
        let h = Address.host(failing)
        if upgraded.contains(h), var c = URLComponents(url: failing, resolvingAgainstBaseURL: false) {
            c.scheme = "http"
            if let http = c.url { browser?.offerInsecure(self, host: h, url: http) }
        }
    }

    func allowInsecure(_ host: String, _ target: URL) {
        allowHttp.insert(host)
        upgraded.remove(host)
        webView.load(URLRequest(url: target))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    // MARK: windows

    /// Long-press on a link: open it in a new or private tab, copy or share it.
    func webView(_ webView: WKWebView, contextMenuConfigurationFor elementInfo: WKContextMenuElementInfo, completionHandler: @escaping (UIContextMenuConfiguration?) -> Void) {
        guard let link = elementInfo.linkURL, let browser else { completionHandler(nil); return }
        let isPrivate = self.isPrivate
        completionHandler(UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in
            var actions: [UIMenuElement] = [
                UIAction(title: "Open in New Tab", image: UIImage(systemName: "plus.square.on.square")) { _ in
                    browser.openTab(link, isPrivate: isPrivate, parent: self, select: false)
                    browser.toast("Opened in a new tab")
                },
            ]
            if !isPrivate {
                actions.append(UIAction(title: "Open in Private Tab", image: UIImage(systemName: "eyeglasses")) { _ in
                    browser.openTab(link, isPrivate: true)
                })
            }
            if !isPrivate {
                actions.append(UIAction(title: "Add to Reading List", image: UIImage(systemName: "eyeglasses")) { _ in
                    browser.toast(browser.library.addReading(link, title: "") ? "Saved to your reading list" : "Already in your reading list")
                })
            }
            actions.append(UIAction(title: "Copy Link", image: UIImage(systemName: "doc.on.doc")) { _ in UIPasteboard.general.url = link })
            actions.append(UIAction(title: "Share…", image: UIImage(systemName: "square.and.arrow.up")) { _ in
                let vc = UIActivityViewController(activityItems: [link], applicationActivities: nil)
                let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene
                guard let root = scene?.keyWindow?.rootViewController else { return }
                vc.popoverPresentationController?.sourceView = webView
                (root.presentedViewController ?? root).present(vc, animated: true)
            })
            return UIMenu(title: link.absoluteString, children: actions)
        })
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let browser else { return nil }
        let tab = browser.openTab(nil, isPrivate: isPrivate, configuration: configuration, parent: self)
        return tab.webView
    }

    func webViewDidClose(_ webView: WKWebView) { browser?.close(self) }

    // MARK: downloads

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let source = response.url ?? download.originalRequest?.url
        if let source, Pref.bool(Pref.blockMalware), Shields.shared.isThreat(Address.host(source)) {
            browser?.toast("Blocked a download from \(Address.host(source)). It's on the malware list.")
            return completionHandler(nil)
        }
        let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("Downloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var dest = folder.appendingPathComponent(suggestedFilename)
        var n = 1
        let base = (suggestedFilename as NSString).deletingPathExtension, ext = (suggestedFilename as NSString).pathExtension
        while FileManager.default.fileExists(atPath: dest.path) {
            dest = folder.appendingPathComponent(ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)")
            n += 1
        }
        downloadNames[ObjectIdentifier(download)] = (source ?? dest, dest.lastPathComponent)
        browser?.toast("Downloading \(dest.lastPathComponent)")
        completionHandler(dest)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let entry = downloadNames.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let (src, name) = entry
        if !isPrivate { browser?.library.addDownload(src, name: name) }
        browser?.toast("Downloaded \(name). Find it in the Files app under Tern.")
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadNames.removeValue(forKey: ObjectIdentifier(download))
        browser?.toast("The download didn't finish")
    }
}

/// All tabs and app-wide state.
final class Browser: ObservableObject {
    @Published var tabs: [BrowserTab] = []
    @Published var current: BrowserTab?
    @Published var message: String?
    @Published var insecureOffer: (tab: BrowserTab, host: String, url: URL)?
    let library = Library()
    private var privateStoreValue: WKWebsiteDataStore?

    var privateStore: WKWebsiteDataStore {
        if let s = privateStoreValue { return s }
        let s = WKWebsiteDataStore.nonPersistent()
        privateStoreValue = s
        return s
    }

    init() {
        Pref.register()
        Shields.shared.start { [weak self] list in self?.tabs.forEach { $0.applyRules(list) } }
        if Pref.bool(Pref.restoreTabs), let saved = UserDefaults.standard.stringArray(forKey: "openTabs") {
            for s in saved { if let u = URL(string: s) { openTab(u, isPrivate: false, select: false) } }
            let i = UserDefaults.standard.integer(forKey: "activeTab")
            if !tabs.isEmpty { select(tabs[min(max(i, 0), tabs.count - 1)]) }
        }
        if tabs.isEmpty { openTab(nil, isPrivate: false) }
    }

    @discardableResult
    func openTab(_ url: URL?, isPrivate: Bool, configuration: WKWebViewConfiguration? = nil, parent: BrowserTab? = nil, select doSelect: Bool = true) -> BrowserTab {
        let tab = BrowserTab(isPrivate: isPrivate, browser: self, configuration: configuration)
        if let parent, let i = tabs.firstIndex(where: { $0 === parent }) { tabs.insert(tab, at: i + 1) } else { tabs.append(tab) }
        if let url { tab.load(url) }
        if doSelect || current == nil { select(tab) }
        return tab
    }

    func select(_ tab: BrowserTab) {
        current?.capture()
        current = tab
    }

    func close(_ tab: BrowserTab) {
        guard let i = tabs.firstIndex(where: { $0 === tab }) else { return }
        tab.webView.stopLoading()
        tabs.remove(at: i)
        if tab.isPrivate && !tabs.contains(where: { $0.isPrivate }) { privateStoreValue = nil } // forget private data
        if current === tab {
            current = nil
            let same = tabs.filter { $0.isPrivate == tab.isPrivate }
            if let next = same.last ?? tabs.last { select(next) } else { openTab(nil, isPrivate: false) }
        }
        save()
    }

    func closeAll(isPrivate: Bool) {
        for t in tabs where t.isPrivate == isPrivate { close(t) }
    }

    func save() {
        let normal = tabs.filter { !$0.isPrivate && $0.url != nil }
        UserDefaults.standard.set(normal.compactMap { $0.url?.absoluteString }, forKey: "openTabs")
        UserDefaults.standard.set(normal.firstIndex { $0 === current } ?? 0, forKey: "activeTab")
    }

    func go(_ input: String) {
        guard let u = Address.fromInput(input) else { return }
        (current ?? openTab(nil, isPrivate: false)).load(u)
    }

    func toast(_ s: String) { DispatchQueue.main.async { self.message = s } }

    func offerInsecure(_ tab: BrowserTab, host: String, url: URL) {
        DispatchQueue.main.async { self.insecureOffer = (tab, host, url) }
    }

    /// Re-applies settings to every tab after Settings change.
    func settingsChanged() {
        Tunnel.apply(to: .default())
        if let s = privateStoreValue { Tunnel.apply(to: s) }
        for t in tabs {
            t.webView.configuration.defaultWebpagePreferences.allowsContentJavaScript = Pref.bool(Pref.javascript)
            if let list = Shields.shared.ruleList { t.applyRules(list) }
        }
    }

    func clearData() {
        library.clearHistory()
        WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
        toast("Browsing data cleared")
    }

    lazy var readerJS: String = {
        guard let url = Bundle.main.url(forResource: "reader", withExtension: "js"), let s = try? String(contentsOf: url, encoding: .utf8) else { return "'none'" }
        return s
    }()

    func toggleReader(dark: Bool) {
        guard let t = current else { return }
        let js = "window.__ternReaderOpts={theme:'\(dark ? "night" : "fog")',font:'serif',size:19};" + readerJS
        t.webView.evaluateJavaScript(js) { [weak self] r, _ in
            if let s = r as? String, s == "none" { self?.toast("Reader view didn't find an article on this page") }
        }
    }
}
