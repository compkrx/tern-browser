import Foundation
import Network
import WebKit

/// Settings keys shared by the app. Values live in UserDefaults through @AppStorage.
enum Pref {
    static let engine = "engine", blockAds = "blockAds", blockMalware = "blockMalware", httpsOnly = "httpsOnly"
    static let stripTracking = "stripTracking", javascript = "javascript", restoreTabs = "restoreTabs"
    static let tunnel = "tunnel", tunnelType = "tunnelType", tunnelHost = "tunnelHost", tunnelPort = "tunnelPort"
    static let shieldsOff = "shieldsOff"

    static func register() {
        UserDefaults.standard.register(defaults: [
            engine: "duckduckgo", blockAds: true, blockMalware: true, httpsOnly: true, stripTracking: true,
            javascript: true, restoreTabs: true, tunnel: false, tunnelType: "socks5", tunnelHost: "127.0.0.1", tunnelPort: "9050",
        ])
    }
    static func bool(_ k: String) -> Bool { UserDefaults.standard.bool(forKey: k) }
    static func string(_ k: String) -> String { UserDefaults.standard.string(forKey: k) ?? "" }
}

/// Address helpers.
enum Address {
    static func host(_ url: URL?) -> String { (url?.host ?? "").lowercased() }
    static func bare(_ host: String) -> String { host.hasPrefix("www.") ? String(host.dropFirst(4)) : host }

    static func fromInput(_ input: String) -> URL? {
        let t = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return nil }
        if t.hasPrefix("http://") || t.hasPrefix("https://") { return URL(string: t) }
        let hostLike = t.range(of: #"^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(/.*)?$"#, options: .regularExpression) != nil
        if !t.contains(" ") && hostLike, let u = URL(string: "https://" + t) { return u }
        return search(t)
    }

    static func search(_ q: String) -> URL? {
        let e = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?"))) ?? q
        let base: String
        switch Pref.string(Pref.engine) {
        case "brave": base = "https://search.brave.com/search?q="
        case "startpage": base = "https://www.startpage.com/do/search?q="
        case "google": base = "https://www.google.com/search?q="
        case "bing": base = "https://www.bing.com/search?q="
        case "ecosia": base = "https://www.ecosia.org/search?q="
        default: base = "https://duckduckgo.com/?q="
        }
        return URL(string: base + e)
    }

    static func pretty(_ url: URL?) -> String {
        guard let url else { return "" }
        guard url.scheme == "http" || url.scheme == "https" else { return url.absoluteString }
        let path = url.path
        return bare(host(url)) + (path.count > 1 ? path : "")
    }
}

/// Ad, tracker, malware and phishing blocking, using the same lists as desktop Tern.
/// Ads are blocked by a compiled WebKit content rule list; dangerous sites are stopped before they load.
final class Shields: ObservableObject {
    static let shared = Shields()

    @Published private(set) var adCount = 0
    @Published private(set) var threatCount = 0
    @Published private(set) var ready = false
    private(set) var ruleList: WKContentRuleList?
    private var threats = Set<String>()
    private let queue = DispatchQueue(label: "tern.shields", qos: .utility)

    private let sources: [(String, String)] = [
        ("ads", "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts"),
        ("malware", "https://urlhaus.abuse.ch/downloads/hostfile/"),
        ("phishing", "https://phishing.army/download/phishing_army_blocklist.txt"),
    ]
    private static let tracking = try! NSRegularExpression(
        pattern: "^(utm_[a-z_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|mc_eid|mc_cid|igshid|yclid|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|twclid|ttclid|li_fat_id)$",
        options: [.caseInsensitive])
    private static let skip: Set<String> = ["localhost", "localhost.localdomain", "local", "broadcasthost", "0.0.0.0", "ip6-localhost", "ip6-loopback"]

    private var dir: URL {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("lists", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }
    private func file(_ id: String) -> URL { dir.appendingPathComponent("\(id).txt") }

    /// Called once at launch: loads cached lists, compiles rules, then refreshes stale lists.
    func start(onRules: @escaping (WKContentRuleList) -> Void) {
        queue.async {
            self.loadCached(onRules: onRules)
            let stale = self.sources.contains { id, _ in
                let attrs = try? FileManager.default.attributesOfItem(atPath: self.file(id).path)
                let date = attrs?[.modificationDate] as? Date ?? .distantPast
                return Date().timeIntervalSince(date) > 86_400
            }
            if stale { self.refresh(onRules: onRules, done: nil) }
        }
    }

    func refresh(onRules: @escaping (WKContentRuleList) -> Void, done: ((Bool) -> Void)?) {
        let group = DispatchGroup()
        var ok = true
        let session = URLSession(configuration: Tunnel.sessionConfiguration())
        for (id, src) in sources {
            guard let url = URL(string: src) else { continue }
            group.enter()
            session.downloadTask(with: url) { tmp, resp, _ in
                defer { group.leave() }
                guard let tmp, (resp as? HTTPURLResponse)?.statusCode == 200 else { ok = false; return }
                let dest = self.file(id)
                try? FileManager.default.removeItem(at: dest)
                do { try FileManager.default.moveItem(at: tmp, to: dest) } catch { ok = false }
            }.resume()
        }
        group.notify(queue: queue) {
            self.loadCached(onRules: onRules)
            DispatchQueue.main.async { done?(ok) }
        }
    }

    private func parse(_ id: String) -> Set<String> {
        guard let text = try? String(contentsOf: file(id), encoding: .utf8) else { return [] }
        var out = Set<String>()
        out.reserveCapacity(100_000)
        text.enumerateLines { raw, _ in
            let line = raw.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
            if line.isEmpty { return }
            let parts = line.split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
            guard let first = parts.first else { return }
            let host = (parts.count >= 2 && (first == "0.0.0.0" || first == "127.0.0.1" || first == "::") ? parts[1] : first).lowercased()
            if !Shields.skip.contains(host) && host.contains(".") && host.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" || $0 == "_" }) { out.insert(host) }
        }
        return out
    }

    private func loadCached(onRules: @escaping (WKContentRuleList) -> Void) {
        let ads = parse("ads")
        let t = parse("malware").union(parse("phishing"))
        threats = t
        DispatchQueue.main.async { self.adCount = ads.count; self.threatCount = t.count }
        guard !ads.isEmpty else { return }
        // WebKit allows 150,000 rules per list.
        let rules: [[String: Any]] = ads.prefix(149_000).map { host in
            ["trigger": ["url-filter": "^[^:]+:(//)?([^/]+\\.)?" + host.replacingOccurrences(of: ".", with: "\\.") + "[/:]", "load-type": ["third-party"]],
             "action": ["type": "block"]]
        }
        guard let data = try? JSONSerialization.data(withJSONObject: rules), let json = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async {
            WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "tern-ads", encodedContentRuleList: json) { list, _ in
                guard let list else { return }
                self.ruleList = list
                self.ready = true
                onRules(list)
            }
        }
    }

    func isThreat(_ host: String) -> Bool {
        var h = host.lowercased()
        while !h.isEmpty {
            if threats.contains(h) { return true }
            guard let dot = h.firstIndex(of: ".") else { return false }
            h = String(h[h.index(after: dot)...])
            if !h.contains(".") { return false }
        }
        return false
    }

    /// Removes tracking tags from a link. Returns nil when nothing changed.
    static func clean(_ url: URL) -> URL? {
        guard var c = URLComponents(url: url, resolvingAgainstBaseURL: false), let items = c.queryItems, !items.isEmpty else { return nil }
        let kept = items.filter { tracking.firstMatch(in: $0.name, range: NSRange($0.name.startIndex..., in: $0.name)) == nil }
        if kept.count == items.count { return nil }
        c.queryItems = kept.isEmpty ? nil : kept
        return c.url
    }

    static func shieldsOff(_ host: String) -> Bool {
        (UserDefaults.standard.stringArray(forKey: Pref.shieldsOff) ?? []).contains(Address.bare(host))
    }
    static func setShieldsOff(_ host: String, _ off: Bool) {
        var list = Set(UserDefaults.standard.stringArray(forKey: Pref.shieldsOff) ?? [])
        if off { list.insert(Address.bare(host)) } else { list.remove(Address.bare(host)) }
        UserDefaults.standard.set(Array(list), forKey: Pref.shieldsOff)
    }

    static func blockPage(_ host: String) -> String {
        let safe = host.replacingOccurrences(of: "<", with: "")
        return """
        <!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Blocked</title>
        <style>body{font:17px/1.5 -apple-system,system-ui,sans-serif;margin:0;padding:14vh 28px;background:#1C1D21;color:#E7E8EA}
        h1{font-size:24px;margin:16px 0 8px}p{color:#B9BCC2}.i{width:52px;height:52px;border-radius:15px;background:#B3261E;display:flex;align-items:center;justify-content:center;font-size:30px;font-weight:700}
        a{display:inline-block;margin-top:20px;padding:12px 22px;border-radius:22px;background:#E8664A;color:#fff;text-decoration:none;font-weight:600}</style></head>
        <body><div class="i">!</div><h1>Tern blocked this site</h1><p><b>\(safe)</b> is on a list of sites that spread malware or steal passwords and card details.</p>
        <a href="javascript:history.length>1?history.back():location.replace('about:blank')">Go back</a></body></html>
        """
    }
}

/// The tunnel: every page goes through a SOCKS5 or HTTP proxy (Tor through Orbot, or your own).
/// WebKit doesn't fall back to a direct connection, so if the proxy is down pages fail instead of leaking.
enum Tunnel {
    static var enabled: Bool { Pref.bool(Pref.tunnel) }

    private static var endpoint: NWEndpoint? {
        let host = Pref.string(Pref.tunnelHost).trimmingCharacters(in: .whitespaces)
        guard !host.isEmpty, let p = UInt16(Pref.string(Pref.tunnelPort)), let port = NWEndpoint.Port(rawValue: p) else { return nil }
        return .hostPort(host: NWEndpoint.Host(host), port: port)
    }

    static func configurations() -> [ProxyConfiguration] {
        guard enabled else { return [] }
        // An unusable setting still blocks traffic: point at a closed local port.
        let ep = endpoint ?? .hostPort(host: "127.0.0.1", port: 9)
        if Pref.string(Pref.tunnelType) == "http" { return [ProxyConfiguration(httpCONNECTProxy: ep)] }
        return [ProxyConfiguration(socksv5Proxy: ep)]
    }

    /// The same proxy as `configurations()`, as Network framework objects for WebKit's
    /// Objective-C setter. The Swift `proxyConfigurations` property lives in an overlay
    /// library that some iOS runtimes don't ship, which made the app fail at launch.
    private static func nwConfigurations() -> [nw_proxy_config_t] {
        guard enabled else { return [] }
        let host = Pref.string(Pref.tunnelHost).trimmingCharacters(in: .whitespaces)
        let usable = !host.isEmpty && UInt16(Pref.string(Pref.tunnelPort)) != nil
        let ep = usable ? nw_endpoint_create_host(host, Pref.string(Pref.tunnelPort)) : nw_endpoint_create_host("127.0.0.1", "9")
        if Pref.string(Pref.tunnelType) == "http" { return [nw_proxy_config_create_http_connect(ep, nil)] }
        return [nw_proxy_config_create_socksv5(ep)]
    }

    static func apply(to store: WKWebsiteDataStore) {
        let sel = NSSelectorFromString("setProxyConfigurations:")
        guard store.responds(to: sel) else { return }
        store.perform(sel, with: nwConfigurations() as NSArray)
    }

    static func sessionConfiguration() -> URLSessionConfiguration {
        let c = URLSessionConfiguration.ephemeral
        c.proxyConfigurations = configurations()
        c.timeoutIntervalForRequest = 30
        return c
    }

    static var label: String {
        guard enabled else { return "Tunnel off" }
        guard endpoint != nil else { return "Tunnel blocked: enter the proxy address and port in Settings" }
        return "Tunnel on: \(Pref.string(Pref.tunnelType) == "http" ? "HTTP" : "SOCKS5") \(Pref.string(Pref.tunnelHost)):\(Pref.string(Pref.tunnelPort))"
    }
}
