package io.github.compkrx.tern

import android.app.Application
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.concurrent.Executor

class TernApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Store.init(this)
        Tunnel.apply()
        Shields.init(this)
    }
}

/**
 * The tunnel sends every page through a SOCKS5 or HTTP proxy (Tor via Orbot, or your own).
 * There is no direct fallback, so when the proxy is down pages fail instead of leaking your address.
 */
object Tunnel {
    enum class State { OFF, ON, UNSUPPORTED, ERROR }
    @Volatile var state = State.OFF
        private set
    var error = ""
        private set

    private val now = Executor { it.run() }
    val enabled get() = Store.prefs.getBoolean("tunnel", false)
    private val type get() = Store.prefs.getString("tunnelType", "socks5") ?: "socks5"
    private val host get() = (Store.prefs.getString("tunnelHost", "127.0.0.1") ?: "").trim()
    private val port get() = (Store.prefs.getString("tunnelPort", "9050") ?: "").trim().toIntOrNull() ?: 0

    fun apply() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            state = if (enabled) State.UNSUPPORTED else State.OFF
            return
        }
        val pc = ProxyController.getInstance()
        if (!enabled) {
            pc.clearProxyOverride(now) { state = State.OFF }
            state = State.OFF
            return
        }
        if (host.isEmpty() || port !in 1..65535) {
            state = State.ERROR; error = "Enter the proxy address and port in Settings"
            // Kill switch: route everything to a dead local port so nothing leaves directly.
            pc.setProxyOverride(ProxyConfig.Builder().addProxyRule("http://127.0.0.1:9").build(), now) {}
            return
        }
        try {
            val scheme = if (type == "http") "http" else "socks5"
            val cfg = ProxyConfig.Builder().addProxyRule("$scheme://$host:$port").build()
            pc.setProxyOverride(cfg, now) { state = State.ON }
            state = State.ON; error = ""
        } catch (e: Exception) {
            state = State.ERROR; error = e.message ?: "The proxy settings aren't valid"
            pc.setProxyOverride(ProxyConfig.Builder().addProxyRule("http://127.0.0.1:9").build(), now) {}
        }
    }

    /** The same proxy for Tern's own downloads, such as block list updates. */
    fun javaProxy(): Proxy {
        if (!enabled || host.isEmpty() || port !in 1..65535) return Proxy.NO_PROXY
        val addr = InetSocketAddress.createUnresolved(host, port)
        return Proxy(if (type == "http") Proxy.Type.HTTP else Proxy.Type.SOCKS, addr)
    }

    fun label(): String = when (state) {
        State.ON -> "Tunnel on: ${if (type == "http") "HTTP" else "SOCKS5"} $host:$port"
        State.ERROR -> "Tunnel blocked: $error"
        State.UNSUPPORTED -> "This phone's WebView can't use a proxy. Update Android System WebView."
        State.OFF -> "Tunnel off"
    }
}
