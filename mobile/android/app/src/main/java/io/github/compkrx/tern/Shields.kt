package io.github.compkrx.tern

import android.content.Context
import android.net.Uri
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/** Address helpers shared by the browser. */
object Url {
    fun host(url: String): String = try { Uri.parse(url).host?.lowercase() ?: "" } catch (_: Exception) { "" }
    fun bare(host: String) = host.lowercase().removePrefix("www.")

    private val SCHEME = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")
    private val HOSTLIKE = Regex("^(localhost|[\\w-]+(\\.[\\w-]+)+|\\[[0-9a-fA-F:]+\\])(:\\d+)?(/.*)?$")

    /** Turns what the user typed into an address, or a search when it isn't one. */
    fun fromInput(input: String, engine: String): String {
        val t = input.trim()
        if (t.isEmpty()) return ""
        if (SCHEME.containsMatchIn(t) && (t.startsWith("http://") || t.startsWith("https://") || t.startsWith("about:"))) return t
        if (!t.contains(' ') && HOSTLIKE.matches(t)) return "https://$t"
        return searchUrl(t, engine)
    }

    fun searchUrl(q: String, engine: String): String {
        val e = Uri.encode(q)
        return when (engine) {
            "brave" -> "https://search.brave.com/search?q=$e"
            "startpage" -> "https://www.startpage.com/do/search?q=$e"
            "google" -> "https://www.google.com/search?q=$e"
            "bing" -> "https://www.bing.com/search?q=$e"
            "ecosia" -> "https://www.ecosia.org/search?q=$e"
            else -> "https://duckduckgo.com/?q=$e"
        }
    }

    /** How an address is shown in the bar when it isn't being edited. */
    fun pretty(url: String): String {
        if (url.isEmpty()) return ""
        return try {
            val u = Uri.parse(url)
            if (u.scheme == "http" || u.scheme == "https") {
                val path = u.encodedPath ?: ""
                bare(u.host ?: "") + (if (path.length > 1) path else "")
            } else url
        } catch (_: Exception) { url }
    }
}

/**
 * Ad, tracker, malware and phishing blocking. Lists download once a day:
 *  - ads and trackers: StevenBlack unified hosts (MIT)
 *  - malware: URLhaus host file (abuse.ch)
 *  - phishing: Phishing Army
 */
object Shields {
    private val SOURCES = linkedMapOf(
        "ads" to "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts",
        "malware" to "https://urlhaus.abuse.ch/downloads/hostfile/",
        "phishing" to "https://phishing.army/download/phishing_army_blocklist.txt",
    )
    private const val DAY = 24L * 60 * 60 * 1000

    @Volatile private var ads: Set<String> = emptySet()
    @Volatile private var threats: Set<String> = emptySet()
    @Volatile var updating = false
        private set

    private val TRACKING = Regex(
        "^(utm_[a-z_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|mc_eid|mc_cid|igshid|yclid|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|twclid|ttclid|li_fat_id)$",
        RegexOption.IGNORE_CASE,
    )
    private val SKIP = setOf("localhost", "localhost.localdomain", "local", "broadcasthost", "0.0.0.0", "ip6-localhost", "ip6-loopback")

    val adCount get() = ads.size
    val threatCount get() = threats.size

    fun init(ctx: Context) {
        thread(name = "tern-lists") {
            loadCached(ctx)
            val stale = SOURCES.keys.any { val f = file(ctx, it); !f.exists() || System.currentTimeMillis() - f.lastModified() > DAY }
            if (stale) refresh(ctx)
        }
    }

    private fun file(ctx: Context, id: String) = File(ctx.filesDir, "list-$id.txt")

    private fun loadCached(ctx: Context) {
        ads = parse(file(ctx, "ads"))
        threats = parse(file(ctx, "malware")) + parse(file(ctx, "phishing"))
    }

    /** Downloads fresh lists. Goes through the tunnel when it is on. Returns true if all lists updated. */
    fun refresh(ctx: Context): Boolean {
        if (updating) return false
        updating = true
        var ok = true
        try {
            for ((id, src) in SOURCES) {
                try {
                    val conn = URL(src).openConnection(Tunnel.javaProxy()) as HttpURLConnection
                    conn.connectTimeout = 15000
                    conn.readTimeout = 30000
                    conn.setRequestProperty("User-Agent", "Tern/${BuildConfig.VERSION_NAME}")
                    if (conn.responseCode != 200) { ok = false; continue }
                    val tmp = File(ctx.filesDir, "list-$id.tmp")
                    conn.inputStream.use { input -> tmp.outputStream().use { input.copyTo(it) } }
                    if (tmp.length() > 1000) tmp.renameTo(file(ctx, id)) else { tmp.delete(); ok = false }
                } catch (_: Exception) { ok = false }
            }
            loadCached(ctx)
        } finally { updating = false }
        return ok
    }

    private fun parse(f: File): Set<String> {
        if (!f.exists()) return emptySet()
        val out = HashSet<String>(100_000)
        try {
            f.forEachLine { raw ->
                val line = raw.substringBefore('#').trim()
                if (line.isEmpty()) return@forEachLine
                val parts = line.split(' ', '\t').filter { it.isNotEmpty() }
                val host = (if (parts.size >= 2 && (parts[0] == "0.0.0.0" || parts[0] == "127.0.0.1" || parts[0] == "::")) parts[1] else parts[0]).lowercase()
                if (host !in SKIP && host.contains('.')) out += host
            }
        } catch (_: Exception) {}
        return out
    }

    private fun matches(set: Set<String>, host: String): Boolean {
        if (set.isEmpty() || host.isEmpty()) return false
        var h = host.lowercase()
        while (true) {
            if (h in set) return true
            val dot = h.indexOf('.')
            if (dot < 0 || dot == h.length - 1) return false
            h = h.substring(dot + 1)
            if (!h.contains('.')) return false
        }
    }

    fun isAd(host: String) = matches(ads, host)
    fun isThreat(host: String) = matches(threats, host)

    /** Removes tracking tags from a link. Returns null when nothing changed. */
    fun clean(url: String): String? {
        val u = try { Uri.parse(url) } catch (_: Exception) { return null }
        if (u.scheme != "http" && u.scheme != "https") return null
        val names = try { u.queryParameterNames } catch (_: Exception) { return null }
        if (names.none { TRACKING.matches(it) }) return null
        val b = u.buildUpon().clearQuery()
        for (n in names) if (!TRACKING.matches(n)) for (v in u.getQueryParameters(n)) b.appendQueryParameter(n, v)
        return b.build().toString()
    }

    /** True when two hosts belong to the same site, so first-party requests are never blocked. */
    fun sameSite(a: String, b: String): Boolean {
        if (a.isEmpty() || b.isEmpty()) return false
        val x = Url.bare(a); val y = Url.bare(b)
        return x == y || x.endsWith(".$y") || y.endsWith(".$x") || site(x) == site(y)
    }
    private fun site(h: String): String {
        val p = h.split('.')
        if (p.size <= 2) return h
        val two = p.takeLast(2).joinToString(".")
        // Keep one more label for common two-part endings like co.uk or com.au.
        return if (p[p.size - 2].length <= 3 && p.last().length == 2) p.takeLast(3).joinToString(".") else two
    }

    fun blockPage(host: String): String = """
        <!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Blocked</title>
        <style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:12vh 28px;background:#1C1D21;color:#E7E8EA}
        h1{font-size:22px;margin:16px 0 8px}p{color:#B9BCC2}.b{display:inline-block;margin-top:20px;padding:12px 22px;border-radius:22px;background:#E8664A;color:#fff;text-decoration:none;font-weight:600}
        .i{width:48px;height:48px;border-radius:14px;background:#B3261E;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:700}</style></head>
        <body><div class="i">!</div><h1>Tern blocked this site</h1>
        <p><b>${host.replace("<", "")}</b> is on a list of sites that spread malware or steal passwords and card details.</p>
        <a class="b" href="javascript:history.length>1?history.back():location.replace('about:blank')">Go back</a></body></html>
    """.trimIndent()
}
