import SwiftUI
import WebKit

// MARK: tab switcher

struct TabsView: View {
    @EnvironmentObject var browser: Browser
    @Environment(\.dismiss) private var dismiss
    @State private var showPrivate = false
    @State private var confirmClose = false

    var body: some View {
        NavigationStack {
            let list = browser.tabs.filter { $0.isPrivate == showPrivate }
            ScrollView {
                if list.isEmpty {
                    Text(showPrivate ? "Private tabs keep no history or cookies. They disappear when you close them." : "No open tabs.")
                        .foregroundStyle(.secondary).multilineTextAlignment(.center).padding(40)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
                    ForEach(list) { t in TabCard(tab: t, active: t === browser.current) { browser.select(t); dismiss() } close: { browser.close(t) } }
                }
                .padding(12)
            }
            .background(Color(.systemGroupedBackground))
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Picker("Tabs", selection: $showPrivate) {
                        Text("Tabs").tag(false)
                        Text("Private").tag(true)
                    }.pickerStyle(.segmented).frame(width: 200)
                }
                ToolbarItem(placement: .topBarLeading) {
                    Button(role: .destructive) { confirmClose = true } label: { Image(systemName: "trash") }.disabled(list.isEmpty)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { browser.openTab(nil, isPrivate: showPrivate); dismiss() } label: { Image(systemName: "plus") }
                }
                ToolbarItem(placement: .bottomBar) { Button("Done") { dismiss() } }
            }
            .confirmationDialog(showPrivate ? "Close all private tabs?" : "Close all tabs?", isPresented: $confirmClose, titleVisibility: .visible) {
                Button("Close all", role: .destructive) { browser.closeAll(isPrivate: showPrivate); if !showPrivate { dismiss() } }
            }
        }
        .onAppear { showPrivate = browser.current?.isPrivate ?? false }
    }
}

struct TabCard: View {
    @ObservedObject var tab: BrowserTab
    let active: Bool
    let open: () -> Void
    let close: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(tab.title.isEmpty ? (tab.url == nil ? "New tab" : Address.pretty(tab.url)) : tab.title)
                    .font(.caption.bold()).lineLimit(1)
                Spacer()
                Button(action: close) { Image(systemName: "xmark").font(.caption) }.buttonStyle(.plain).accessibilityLabel("Close tab")
            }
            .padding(.horizontal, 10).frame(height: 34)
            ZStack {
                Color(.secondarySystemFill)
                if let img = tab.thumb { Image(uiImage: img).resizable().scaledToFill() } else { Image(systemName: "bird").font(.title).foregroundStyle(.secondary) }
            }
            .frame(height: 160).clipped()
        }
        .background(Color(.secondarySystemGroupedBackground))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(active ? Color.accentColor : Color(.separator), lineWidth: active ? 2 : 0.5))
        .onTapGesture(perform: open)
    }
}

// MARK: menu

struct MenuView: View {
    @EnvironmentObject var browser: Browser
    @EnvironmentObject var library: Library
    @Binding var sheet: Sheet?
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let tab = browser.current
        let web = tab?.url?.scheme?.hasPrefix("http") == true
        NavigationStack {
            List {
                Section {
                    row("plus", "New tab") { browser.openTab(nil, isPrivate: false) }
                    row("eyeglasses", "New private tab") { browser.openTab(nil, isPrivate: true) }
                }
                Section {
                    if let tab, let u = tab.url, web {
                        row(library.isBookmarked(u) ? "star.fill" : "star", library.isBookmarked(u) ? "Remove bookmark" : "Bookmark this page") {
                            browser.toast(library.toggleBookmark(u, title: tab.title) ? "Bookmarked" : "Bookmark removed")
                        }
                        row("magnifyingglass", "Find in page") { DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { tab.webView.findInteraction?.presentFindNavigator(showingReplace: false) } }
                        row("doc.plaintext", "Reader view") { browser.toggleReader(dark: scheme == .dark) }
                        if !tab.isPrivate {
                            row("eyeglasses", "Save to reading list") { browser.toast(library.addReading(u, title: tab.title) ? "Saved to your reading list" : "Already in your reading list") }
                        }
                        row(tab.desktop ? "iphone" : "desktopcomputer", tab.desktop ? "Mobile site" : "Desktop site") { tab.setDesktop(!tab.desktop) }
                    }
                    row("star.square.on.square", "Bookmarks") { open(.bookmarks) }
                    row("clock", "History") { open(.history) }
                    row("arrow.down.circle", "Downloads") { open(.downloads) }
                    row("eyeglasses", "Reading list") { open(.reading) }
                }
                Section {
                    row("shield.lefthalf.filled", "Shields") { open(.shields) }
                    row("network.badge.shield.half.filled", Tunnel.enabled ? "Turn tunnel off" : "Turn tunnel on") {
                        UserDefaults.standard.set(!Tunnel.enabled, forKey: Pref.tunnel)
                        browser.settingsChanged()
                        browser.tabs.forEach { if $0.url != nil { $0.webView.reload() } }
                        browser.toast(Tunnel.label)
                    }
                    row("gearshape", "Settings") { open(.settings) }
                }
            }
            .navigationTitle("Tern").navigationBarTitleDisplayMode(.inline)
        }
    }

    private func open(_ s: Sheet) {
        sheet = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { sheet = s }
    }

    private func row(_ icon: String, _ title: String, action: @escaping () -> Void) -> some View {
        Button { sheet = nil; action() } label: { Label(title, systemImage: icon) }.foregroundStyle(.primary)
    }
}

// MARK: shields

struct ShieldsView: View {
    @EnvironmentObject var browser: Browser
    @EnvironmentObject var shields: Shields
    @Binding var sheet: Sheet?

    var body: some View {
        let host = Address.host(browser.current?.url)
        NavigationStack {
            List {
                if !host.isEmpty {
                    Section {
                        Toggle("Block ads and trackers on \(Address.bare(host))", isOn: Binding(
                            get: { !Shields.shieldsOff(host) },
                            set: { on in
                                Shields.setShieldsOff(host, !on)
                                if let l = shields.ruleList { browser.current?.applyRules(l) }
                                browser.current?.webView.reload()
                            }))
                    } footer: { Text("Turn off if the site doesn't work. Malware protection and HTTPS-only stay on.") }
                }
                Section {
                    LabeledContent("Ad and tracker hosts", value: shields.adCount.formatted())
                    LabeledContent("Malware and phishing hosts", value: shields.threatCount.formatted())
                    Text(Tunnel.label).foregroundStyle(.secondary)
                } footer: { Text(shields.ready ? "Lists update once a day." : "Block lists are downloading and compiling. This takes a minute the first time.") }
            }
            .navigationTitle("Shields").navigationBarTitleDisplayMode(.inline)
        }
    }
}

// MARK: settings

struct SettingsView: View {
    @EnvironmentObject var browser: Browser
    @EnvironmentObject var shields: Shields
    @Environment(\.dismiss) private var dismiss
    @AppStorage(Pref.engine) private var engine = "duckduckgo"
    @AppStorage(Pref.restoreTabs) private var restoreTabs = true
    @AppStorage(Pref.blockAds) private var blockAds = true
    @AppStorage(Pref.blockMalware) private var blockMalware = true
    @AppStorage(Pref.httpsOnly) private var httpsOnly = true
    @AppStorage(Pref.stripTracking) private var stripTracking = true
    @AppStorage(Pref.javascript) private var javascript = true
    @AppStorage(Pref.tunnel) private var tunnel = false
    @AppStorage(Pref.tunnelType) private var tunnelType = "socks5"
    @AppStorage(Pref.tunnelHost) private var tunnelHost = "127.0.0.1"
    @AppStorage(Pref.tunnelPort) private var tunnelPort = "9050"
    @State private var confirmClear = false
    @State private var updating = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Search") {
                    Picker("Search engine", selection: $engine) {
                        ForEach([("duckduckgo", "DuckDuckGo"), ("brave", "Brave Search"), ("startpage", "Startpage"), ("google", "Google"), ("bing", "Bing"), ("ecosia", "Ecosia")], id: \.0) { item in
                            Text(item.1).tag(item.0)
                        }
                    }
                    Toggle("Reopen tabs on start", isOn: $restoreTabs)
                }
                Section {
                    Toggle("Block ads and trackers", isOn: $blockAds)
                    Toggle("Block malware and phishing sites", isOn: $blockMalware)
                    Toggle("HTTPS-only mode", isOn: $httpsOnly)
                    Toggle("Remove tracking tags from links", isOn: $stripTracking)
                    Button(updating ? "Updating…" : "Update block lists now") {
                        updating = true
                        shields.refresh(onRules: { l in browser.tabs.forEach { $0.applyRules(l) } }) { ok in
                            updating = false
                            browser.toast(ok ? "Block lists updated" : "Some lists couldn't be downloaded")
                        }
                    }.disabled(updating)
                } header: { Text("Shields") }
                Section {
                    Toggle("Send all browsing through a proxy", isOn: $tunnel)
                    Picker("Proxy type", selection: $tunnelType) {
                        Text("SOCKS5").tag("socks5")
                        Text("HTTP").tag("http")
                    }
                    TextField("Proxy address", text: $tunnelHost).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    TextField("Port", text: $tunnelPort).keyboardType(.numberPad)
                } header: { Text("Tunnel") } footer: {
                    Text("For Tor, install Orbot, start it, then use SOCKS5 at 127.0.0.1 port 9050. If the proxy stops, pages don't load, so your real address never leaks.")
                }
                Section("Pages") {
                    Toggle("JavaScript", isOn: $javascript)
                }
                Section("Privacy") {
                    Button("Clear browsing data", role: .destructive) { confirmClear = true }
                }
                Section("About") {
                    LabeledContent("Version", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
                    Button("Source code") { if let u = URL(string: "https://github.com/upwrapss/tern-browser") { browser.openTab(u, isPrivate: false); dismiss() } }
                }
            }
            .navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { browser.settingsChanged(); dismiss() } } }
            .confirmationDialog("Clear browsing data?", isPresented: $confirmClear, titleVisibility: .visible) {
                Button("Clear history, cookies and site data", role: .destructive) { browser.clearData() }
            } message: { Text("You'll be signed out of sites. Bookmarks stay.") }
        }
        .onDisappear { browser.settingsChanged() }
    }
}

// MARK: bookmarks, history, downloads

struct EntryList: View {
    enum Kind { case bookmarks, history, downloads, reading }
    let kind: Kind
    @EnvironmentObject var browser: Browser
    @EnvironmentObject var library: Library
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var items: [Entry] {
        let all: [Entry]
        switch kind {
        case .bookmarks: all = library.bookmarks
        case .history: all = library.history
        case .downloads: all = library.downloads
        case .reading: all = library.reading
        }
        guard !query.isEmpty else { return all }
        return all.filter { $0.title.localizedCaseInsensitiveContains(query) || $0.url.localizedCaseInsensitiveContains(query) }
    }

    var body: some View {
        NavigationStack {
            List {
                if items.isEmpty {
                    Text(emptyText).foregroundStyle(.secondary)
                }
                ForEach(items) { e in
                    Button {
                        if kind == .downloads { openFiles() } else if let u = URL(string: e.url) { browser.current?.load(u); dismiss() }
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(e.title).lineLimit(1).foregroundStyle(.primary)
                            Text(kind == .bookmarks || kind == .reading ? Address.pretty(URL(string: e.url)) : "\(Address.bare(Address.host(URL(string: e.url)))) · \(e.time.formatted(.relative(presentation: .named)))")
                                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                    .contextMenu {
                        if kind != .downloads { Button("Open in new tab") { if let u = URL(string: e.url) { browser.openTab(u, isPrivate: false); dismiss() } } }
                        Button("Copy link") { UIPasteboard.general.string = e.url }
                    }
                }
                .onDelete { idx in
                    let e = idx.map { items[$0] }
                    switch kind {
                    case .bookmarks: library.removeBookmarks(e)
                    case .history: library.removeHistory(e)
                    case .downloads: library.removeDownloads(e)
                    case .reading: library.removeReading(e)
                    }
                }
            }
            .searchable(text: $query)
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                if kind == .history { ToolbarItem(placement: .destructiveAction) { Button("Clear") { library.clearHistory() } } }
            }
        }
    }

    private var title: String {
        switch kind {
        case .bookmarks: return "Bookmarks"
        case .history: return "History"
        case .downloads: return "Downloads"
        case .reading: return "Reading List"
        }
    }
    private var emptyText: String {
        switch kind {
        case .bookmarks: return "Use the menu to bookmark a page."
        case .history: return "Pages you visit appear here. Private tabs are never saved."
        case .downloads: return "Files you download are saved in the Files app, in On My iPhone › Tern › Downloads."
        case .reading: return "Save pages to read later from the menu, or long-press a link."
        }
    }
    private func openFiles() {
        let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("Downloads")
        if let u = URL(string: "shareddocuments://" + folder.path) { UIApplication.shared.open(u) }
    }
}
