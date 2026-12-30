package io.github.compkrx.tern

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.net.http.SslError
import android.os.Message
import android.view.View
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ProfileStore
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream

/** One browser tab: its WebView plus what the toolbar shows about it. */
@SuppressLint("SetJavaScriptEnabled")
class Tab(private val host: MainActivity, val isPrivate: Boolean, val parentId: Int? = null) {
    companion object {
        private var nextId = 1
        const val PRIVATE_PROFILE = "private"
        val privateProfiles get() = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
        private val EMPTY = ByteArray(0)
    }

    val id = nextId++
    val webView: WebView = WebView(host)
    var url = ""
        private set
    var title = ""
        private set
    var progress = 100
        private set
    var loading = false
        private set
    @Volatile var blocked = 0
    var thumb: Bitmap? = null
    var desktop = false
        private set
    var reader = false
    @Volatile private var pageHost = ""
    private val upgraded = mutableSetOf<String>()      // hosts HTTPS-only switched to https
    private val allowHttp = mutableSetOf<String>()     // hosts the user let load over http

    private val prefs get() = Store.prefs

    init {
        if (isPrivate && privateProfiles) {
            ProfileStore.getInstance().getOrCreateProfile(PRIVATE_PROFILE)
            WebViewCompat.setProfile(webView, PRIVATE_PROFILE)
        }
        webView.isVerticalScrollBarEnabled = false
        applySettings()
        webView.webViewClient = Client()
        webView.webChromeClient = Chrome()
        webView.setDownloadListener { dlUrl, ua, disposition, mime, length -> host.download(this, dlUrl, ua, disposition, mime, length) }
        webView.setFindListener { active, count, done -> if (done) host.onFindResult(this, active, count) }
    }

    /** Applies the current settings. Called when the tab opens and after Settings change. */
    fun applySettings() {
        with(webView.settings) {
            javaScriptEnabled = prefs.getBoolean("javascript", true)
            domStorageEnabled = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = !prefs.getBoolean("blockPopups", true)
            loadWithOverviewMode = true
            useWideViewPort = true
            builtInZoomControls = true
            displayZoomControls = false
            mediaPlaybackRequiresUserGesture = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            textZoom = prefs.getString("textZoom", "100")?.toIntOrNull() ?: 100
            cacheMode = if (isPrivate && !privateProfiles) WebSettings.LOAD_NO_CACHE else WebSettings.LOAD_DEFAULT
            userAgentString = userAgent(WebSettings.getDefaultUserAgent(host))
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(webView.settings, prefs.getBoolean("darkPages", true))
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, prefs.getBoolean("thirdPartyCookies", false) && !isPrivate)
    }

    /** Looks like Chrome rather than an embedded WebView, so sites (and Google sign-in) treat Tern as a browser. */
    private fun userAgent(base: String): String {
        var ua = base.replace("; wv", "").replace(Regex("Version/\\d+(\\.\\d+)* "), "")
        if (desktop) ua = ua.replace(Regex("\\(Linux; Android [^)]*\\)"), "(X11; Linux x86_64)").replace(" Mobile", "")
        return ua
    }

    fun setDesktop(on: Boolean) {
        desktop = on
        webView.settings.userAgentString = userAgent(WebSettings.getDefaultUserAgent(host))
        if (url.isNotEmpty()) webView.reload()
    }

    /** Opens an address in this tab, applying HTTPS-only mode and tracking-tag removal first. */
    fun load(target: String) {
        if (target.isEmpty()) return
        url = target
        webView.loadUrl(route(target) ?: target)
    }

    /** Returns a different address to load instead, or null to load this one as it is. */
    private fun route(target: String): String? {
        val uri = Uri.parse(target)
        var out: String? = null
        if (prefs.getBoolean("stripTracking", true)) Shields.clean(target)?.let { out = it }
        if (uri.scheme == "http" && prefs.getBoolean("httpsOnly", true)) {
            val h = uri.host ?: ""
            if (h.isNotEmpty() && h !in allowHttp && !h.endsWith(".onion") && h != "localhost") {
                upgraded += h
                out = (out ?: target).replaceFirst("http://", "https://")
            }
        }
        return out
    }

    fun allowInsecure(h: String, target: String) { allowHttp += h; upgraded -= h; webView.loadUrl(target) }

    fun capture() {
        if (webView.width <= 0 || webView.height <= 0 || url.isEmpty()) return
        try {
            val scale = 360f / webView.width
            val bmp = Bitmap.createBitmap(360, (webView.height * scale).toInt().coerceAtLeast(1).coerceAtMost(720), Bitmap.Config.RGB_565)
            val c = Canvas(bmp)
            c.scale(scale, scale)
            c.translate(-webView.scrollX.toFloat(), -webView.scrollY.toFloat())
            webView.draw(c)
            thumb = bmp
        } catch (_: Throwable) {}
    }

    fun destroy() {
        try {
            webView.stopLoading()
            (webView.parent as? android.view.ViewGroup)?.removeView(webView)
            webView.destroy()
        } catch (_: Throwable) {}
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            val scheme = uri.scheme ?: return true
            if (scheme == "http" || scheme == "https") {
                if (!request.isForMainFrame) return false
                val other = route(uri.toString()) ?: return false
                view.loadUrl(other)
                return true
            }
            if (scheme == "about" || scheme == "data" || scheme == "blob" || scheme == "javascript") return false
            host.openExternal(uri)
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val h = request.url.host ?: return null
            if (prefs.getBoolean("blockMalware", true) && Shields.isThreat(h)) {
                return if (request.isForMainFrame) {
                    WebResourceResponse("text/html", "utf-8", ByteArrayInputStream(Shields.blockPage(h).toByteArray()))
                } else blockedResponse()
            }
            if (request.isForMainFrame) return null
            val page = pageHost
            if (prefs.getBoolean("blockAds", true) && !Store.shieldsOff(page) && !Shields.sameSite(h, page) && Shields.isAd(h)) {
                return blockedResponse()
            }
            return null
        }

        private fun blockedResponse(): WebResourceResponse {
            blocked++
            host.runOnUiThread { host.onBlocked(this@Tab) }
            return WebResourceResponse("text/plain", "utf-8", 403, "Blocked by Tern", emptyMap(), ByteArrayInputStream(EMPTY))
        }

        override fun onPageStarted(view: WebView, pageUrl: String, favicon: Bitmap?) {
            val newHost = Url.host(pageUrl)
            if (newHost != pageHost) blocked = 0
            pageHost = newHost
            url = pageUrl
            loading = true
            reader = false
            host.onTabChanged(this@Tab)
        }

        override fun onPageFinished(view: WebView, pageUrl: String) {
            loading = false
            url = pageUrl
            if (!isPrivate) Store.addHistory(pageUrl, view.title ?: "")
            host.onTabChanged(this@Tab)
        }

        override fun doUpdateVisitedHistory(view: WebView, pageUrl: String, isReload: Boolean) {
            url = pageUrl
            pageHost = Url.host(pageUrl)
            host.onTabChanged(this@Tab)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            val u = request.url
            val h = u.host ?: return
            if (u.scheme == "https" && h in upgraded) host.offerInsecure(this@Tab, h, u.toString().replaceFirst("https://", "http://"))
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
            host.toast("Tern stopped loading ${Url.host(error.url)} because its certificate isn't valid")
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            host.onRendererGone(this@Tab)
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onProgressChanged(view: WebView, newProgress: Int) {
            progress = newProgress
            host.onTabChanged(this@Tab)
        }

        override fun onReceivedTitle(view: WebView, t: String?) {
            title = t ?: ""
            if (!isPrivate && url.startsWith("http")) Store.addHistory(url, title)
            host.onTabChanged(this@Tab)
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            if (!isUserGesture && prefs.getBoolean("blockPopups", true)) {
                host.toast("Blocked a pop-up window")
                return false
            }
            val tab = host.openTab(null, isPrivate, background = false, parent = this@Tab)
            (resultMsg.obj as WebView.WebViewTransport).webView = tab.webView
            resultMsg.sendToTarget()
            return true
        }

        override fun onCloseWindow(window: WebView) { host.closeTab(this@Tab) }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) { host.enterFullscreen(view, callback) }
        override fun onHideCustomView() { host.exitFullscreen() }

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean =
            host.chooseFiles(callback, params)

        override fun onPermissionRequest(request: PermissionRequest) { host.askPermission(this@Tab, request) }
        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) { host.askLocation(this@Tab, origin, callback) }
    }
}
