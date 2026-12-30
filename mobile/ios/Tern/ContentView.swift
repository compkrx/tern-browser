import SwiftUI
import WebKit

enum Sheet: String, Identifiable {
    case tabs, menu, settings, bookmarks, history, downloads, reading, shields
    var id: String { rawValue }
}

struct ContentView: View {
    @EnvironmentObject var browser: Browser
    @EnvironmentObject var library: Library
    @State private var sheet: Sheet?
    @State private var showToast = false

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                WebViewHost(tab: browser.current)
                    .ignoresSafeArea(.container, edges: .top)
                if let t = browser.current { NewTabOverlay(tab: t) }
            }
            if let t = browser.current { BottomBar(tab: t, sheet: $sheet) }
        }
        .background(Color(.systemGroupedBackground))
        .sheet(item: $sheet) { s in
            switch s {
            case .tabs: TabsView().environmentObject(browser)
            case .menu: MenuView(sheet: $sheet).environmentObject(browser).environmentObject(library).presentationDetents([.medium, .large])
            case .settings: SettingsView().environmentObject(browser).environmentObject(Shields.shared)
            case .bookmarks: EntryList(kind: .bookmarks).environmentObject(browser).environmentObject(library)
            case .history: EntryList(kind: .history).environmentObject(browser).environmentObject(library)
            case .downloads: EntryList(kind: .downloads).environmentObject(browser).environmentObject(library)
            case .reading: EntryList(kind: .reading).environmentObject(browser).environmentObject(library)
            case .shields: ShieldsView(sheet: $sheet).environmentObject(browser).environmentObject(Shields.shared).presentationDetents([.medium])
            }
        }
        .overlay(alignment: .bottom) {
            if let m = browser.message, showToast {
                Text(m)
                    .font(.footnote)
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .background(.ultraThickMaterial, in: Capsule())
                    .padding(.bottom, 120)
                    .transition(.opacity)
            }
        }
        .onChange(of: browser.message) { _, m in
            guard m != nil else { return }
            withAnimation { showToast = true }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.6) { withAnimation { showToast = false }; browser.message = nil }
        }
        .alert(item: Binding(get: { browser.insecureOffer.map { InsecureOffer(tab: $0.tab, host: $0.host, url: $0.url) } }, set: { if $0 == nil { browser.insecureOffer = nil } })) { o in
            Alert(title: Text("\(o.host) doesn't support HTTPS"),
                  message: Text("HTTPS-only mode tried an encrypted connection and it failed. Others on your network could see or change what you send."),
                  primaryButton: .default(Text("Continue to site")) { o.tab.allowInsecure(o.host, o.url) },
                  secondaryButton: .cancel(Text("Go back")))
        }
    }
}

struct InsecureOffer: Identifiable {
    var id: String { host }
    let tab: BrowserTab
    let host: String
    let url: URL
}

/// Address pill on top, buttons underneath, like Safari's compact layout.
struct BottomBar: View {
    @ObservedObject var tab: BrowserTab
    @EnvironmentObject var browser: Browser
    @EnvironmentObject var library: Library
    @Binding var sheet: Sheet?
    @State private var text = ""
    @FocusState private var editing: Bool

    var body: some View {
        VStack(spacing: 6) {
            if editing && !text.isEmpty && text != tab.url?.absoluteString {
                VStack(spacing: 0) {
                    ForEach(library.suggestions(for: text)) { s in
                        suggestionRow(s.bookmarked ? "star" : "clock", s.entry.title, Address.pretty(URL(string: s.entry.url))) { browser.go(s.entry.url); editing = false }
                    }
                    suggestionRow("magnifyingglass", "Search for “\(text)”", nil) { browser.go(text); editing = false }
                }
                .padding(.vertical, 4)
                .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .padding(.horizontal, 12)
            }
            if tab.isLoading && tab.progress < 1 {
                ProgressView(value: tab.progress).progressViewStyle(.linear).tint(.accentColor).frame(height: 2)
            } else { Color.clear.frame(height: 2) }
            HStack(spacing: 8) {
                Button { sheet = .shields } label: {
                    Image(systemName: shieldsOn ? "shield.lefthalf.filled" : "shield.slash")
                        .foregroundStyle(shieldsOn ? Color.accentColor : .secondary)
                }
                .accessibilityLabel("Shields")
                TextField(tab.isPrivate ? "Search privately" : "Search or enter address", text: $text)
                    .focused($editing)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.webSearch)
                    .submitLabel(.go)
                    .onSubmit { browser.go(text); editing = false }
                    .multilineTextAlignment(editing ? .leading : .center)
                if editing && !text.isEmpty {
                    Button { text = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                } else if tab.url != nil {
                    Button { if tab.isLoading { tab.webView.stopLoading() } else { tab.webView.reload() } } label: {
                        Image(systemName: tab.isLoading ? "xmark" : "arrow.clockwise").foregroundStyle(.primary)
                    }.accessibilityLabel(tab.isLoading ? "Stop" : "Reload")
                }
            }
            .padding(.horizontal, 14)
            .frame(height: 44)
            .background(tab.isPrivate ? Color.purple.opacity(0.28) : Color(.secondarySystemFill), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(.horizontal, 12)

            HStack {
                barButton("chevron.backward", "Back", enabled: tab.canGoBack) { tab.webView.goBack() }
                barButton("chevron.forward", "Forward", enabled: tab.canGoForward) { tab.webView.goForward() }
                if let u = tab.url {
                    ShareLink(item: u) { Image(systemName: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 40) }
                } else {
                    barButton("square.and.arrow.up", "Share", enabled: false) {}
                }
                barButton("ellipsis.circle", "Menu") { sheet = .menu }
                Button { tab.capture(); sheet = .tabs } label: {
                    ZStack {
                        RoundedRectangle(cornerRadius: 5).stroke(lineWidth: 1.6).frame(width: 22, height: 22)
                        Text("\(browser.tabs.filter { $0.isPrivate == tab.isPrivate }.count)").font(.system(size: 11, weight: .bold))
                    }.frame(maxWidth: .infinity, minHeight: 40)
                }.accessibilityLabel("Tabs")
            }
            .padding(.horizontal, 8)
            .foregroundStyle(.primary)
        }
        .padding(.bottom, 4)
        .background(tab.isPrivate ? Color(red: 0.16, green: 0.13, blue: 0.25) : Color(.systemGroupedBackground))
        .environment(\.colorScheme, tab.isPrivate ? .dark : colorScheme)
        .onAppear { text = Address.pretty(tab.url) }
        .onChange(of: tab.url) { _, u in if !editing { text = Address.pretty(u) } }
        .onChange(of: editing) { _, e in text = e ? (tab.url?.absoluteString ?? "") : Address.pretty(tab.url) }
    }

    @Environment(\.colorScheme) private var colorScheme
    private var shieldsOn: Bool { Pref.bool(Pref.blockAds) && !Shields.shieldsOff(Address.host(tab.url)) }

    private func suggestionRow(_ icon: String, _ title: String, _ sub: String?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon).foregroundStyle(.secondary).frame(width: 20)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).lineLimit(1).foregroundStyle(.primary)
                    if let sub { Text(sub).font(.caption).lineLimit(1).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14).padding(.vertical, 9)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func barButton(_ icon: String, _ label: String, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: icon).frame(maxWidth: .infinity, minHeight: 40) }
            .disabled(!enabled)
            .accessibilityLabel(label)
    }
}

/// Shown when a tab has no page yet.
struct NewTabOverlay: View {
    @ObservedObject var tab: BrowserTab
    @EnvironmentObject var library: Library
    @EnvironmentObject var browser: Browser
    @EnvironmentObject var shields: Shields

    var body: some View {
        if tab.url == nil {
            ScrollView {
                VStack(spacing: 10) {
                    Image(systemName: tab.isPrivate ? "eyeglasses" : "bird.fill")
                        .font(.system(size: 44))
                        .foregroundStyle(Color.accentColor)
                        .padding(.top, 80)
                    Text("Tern").font(.largeTitle.bold())
                    Text(tab.isPrivate ? "Private tab. Nothing you do here is saved." : "Ads, trackers and dangerous sites are blocked")
                        .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: 4), spacing: 18) {
                        ForEach(library.topSites(8)) { s in
                            Button { if let u = URL(string: s.url) { tab.load(u) } } label: {
                                VStack(spacing: 6) {
                                    Text(String(Address.bare(Address.host(URL(string: s.url))).prefix(1)).uppercased())
                                        .font(.title2.bold())
                                        .frame(width: 56, height: 56)
                                        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                                    Text(Address.bare(Address.host(URL(string: s.url))).components(separatedBy: ".").first?.capitalized ?? "")
                                        .font(.caption).lineLimit(1)
                                }
                            }.buttonStyle(.plain)
                        }
                    }
                    .padding(.top, 28)
                }
                .padding(.horizontal, 20)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(.systemGroupedBackground))
        }
    }
}
