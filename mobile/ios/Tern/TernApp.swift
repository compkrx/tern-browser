import SwiftUI
import WebKit

@main
struct TernApp: App {
    @StateObject private var browser = Browser()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(browser)
                .environmentObject(browser.library)
                .environmentObject(Shields.shared)
                .onOpenURL { url in
                    // Links handed to Tern from other apps.
                    if url.scheme == "http" || url.scheme == "https" { browser.openTab(url, isPrivate: false) }
                }
        }
        .onChange(of: phase) { _, p in if p != .active { browser.save() } }
    }
}

/// Hosts the current tab's WKWebView.
struct WebViewHost: UIViewRepresentable {
    let tab: BrowserTab?

    func makeUIView(context: Context) -> UIView {
        let v = UIView()
        v.backgroundColor = .systemBackground
        return v
    }

    func updateUIView(_ view: UIView, context: Context) {
        guard let web = tab?.webView else { view.subviews.forEach { $0.removeFromSuperview() }; return }
        if web.superview === view { return }
        view.subviews.forEach { $0.removeFromSuperview() }
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.topAnchor.constraint(equalTo: view.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }
}
