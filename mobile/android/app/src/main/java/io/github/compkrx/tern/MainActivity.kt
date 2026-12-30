package io.github.compkrx.tern

import android.Manifest
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.TextWatcher
import android.util.TypedValue
import android.webkit.WebView
import android.os.Environment
import android.view.Gravity
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.GridLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import androidx.webkit.ProfileStore
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.button.MaterialButtonToggleGroup
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.progressindicator.LinearProgressIndicator

class MainActivity : AppCompatActivity() {

    private val tabs = mutableListOf<Tab>()
    private var current: Tab? = null
    private lateinit var webContainer: FrameLayout
    private lateinit var newTabView: View
    private lateinit var urlField: EditText
    private lateinit var progress: LinearProgressIndicator
    private lateinit var siteIcon: ImageView
    private lateinit var shieldCount: TextView
    private lateinit var tabsCount: TextView
    private lateinit var urlPill: LinearLayout
    private lateinit var clearUrl: ImageButton
    private lateinit var findBar: View
    private lateinit var findField: EditText
    private lateinit var findCount: TextView
    private lateinit var fullscreen: FrameLayout
    private lateinit var refresh: SwipeRefreshLayout
    private lateinit var suggestScroll: View
    private lateinit var suggestions: LinearLayout
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingPermission: (() -> Unit)? = null
    private var pendingDenied: (() -> Unit)? = null

    private val engine get() = Store.prefs.getString("engine", "duckduckgo") ?: "duckduckgo"

    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data))
        fileCallback = null
    }
    private val runtimePerms = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { res ->
        if (res.values.all { it }) pendingPermission?.invoke() else pendingDenied?.invoke()
        pendingPermission = null; pendingDenied = null
    }
    private val openList = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        r.data?.getStringExtra("url")?.let { u -> if (r.data?.getBooleanExtra("newTab", false) == true) openTab(u, current?.isPrivate == true) else current?.load(u) }
    }
    private val openSettings = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        Tunnel.apply()
        tabs.forEach { it.applySettings() }
        refreshNewTab()
        updateChrome()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Store.init(this)
        setContentView(R.layout.activity_main)
        webContainer = findViewById(R.id.webContainer)
        newTabView = findViewById(R.id.newTab)
        urlField = findViewById(R.id.urlField)
        progress = findViewById(R.id.progress)
        siteIcon = findViewById(R.id.siteIcon)
        shieldCount = findViewById(R.id.shieldCount)
        tabsCount = findViewById(R.id.tabsCount)
        urlPill = findViewById(R.id.urlPill)
        clearUrl = findViewById(R.id.clearUrl)
        findBar = findViewById(R.id.findBar)
        findField = findViewById(R.id.findField)
        findCount = findViewById(R.id.findCount)
        fullscreen = findViewById(R.id.fullscreen)

        urlField.setOnEditorActionListener { _, action, ev ->
            if (action == EditorInfo.IME_ACTION_GO || ev?.keyCode == KeyEvent.KEYCODE_ENTER) { go(urlField.text.toString()); true } else false
        }
        urlField.setOnFocusChangeListener { _, focused ->
            clearUrl.visibility = if (focused) View.VISIBLE else View.GONE
            if (focused) { urlField.setText(current?.url ?: ""); urlField.selectAll() } else { suggestScroll.visibility = View.GONE; updateChrome() }
        }
        refresh = findViewById(R.id.refresh)
        suggestScroll = findViewById(R.id.suggestScroll)
        suggestions = findViewById(R.id.suggestions)
        refresh.setColorSchemeColors(ContextCompat.getColor(this, R.color.accent))
        // The web view sits inside a FrameLayout, so ask it directly whether it can scroll up.
        refresh.setOnChildScrollUpCallback { _, _ -> current?.webView?.canScrollVertically(-1) ?: true }
        refresh.setOnRefreshListener { current?.webView?.reload() ?: run { refresh.isRefreshing = false } }
        urlField.addTextChangedListener(object : TextWatcher {
            override fun afterTextChanged(s: Editable?) { showSuggestions(s?.toString() ?: "") }
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
        })
        clearUrl.setOnClickListener { urlField.setText("") }
        findViewById<View>(R.id.tabsBtn).setOnClickListener { showTabs() }
        findViewById<View>(R.id.menuBtn).setOnClickListener { showMenu() }
        findViewById<View>(R.id.shieldChip).setOnClickListener { showShields() }
        findViewById<View>(R.id.findClose).setOnClickListener { closeFind() }
        findViewById<View>(R.id.findUp).setOnClickListener { current?.webView?.findNext(false) }
        findViewById<View>(R.id.findDown).setOnClickListener { current?.webView?.findNext(true) }
        findField.setOnEditorActionListener { _, _, _ -> current?.webView?.findNext(true); true }
        findField.addTextChangedListener(object : android.text.TextWatcher {
            override fun afterTextChanged(s: android.text.Editable?) { current?.webView?.findAllAsync(s?.toString() ?: "") }
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
        })

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = back()
        })

        if (Store.prefs.getBoolean("restoreTabs", true)) {
            val (urls, active) = Store.loadTabs()
            urls.forEach { u -> openTab(u, isPrivate = false, background = true) }
            if (tabs.isNotEmpty()) select(tabs[active.coerceIn(0, tabs.size - 1)])
        }
        if (!handleIntent(intent) && tabs.isEmpty()) openTab(null, isPrivate = false)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?): Boolean {
        intent ?: return false
        val target = when (intent.action) {
            Intent.ACTION_VIEW -> intent.dataString
            Intent.ACTION_WEB_SEARCH -> intent.getStringExtra("query")?.let { Url.fromInput(it, engine) }
            Intent.ACTION_SEND -> intent.getStringExtra(Intent.EXTRA_TEXT)?.let { t ->
                Regex("https?://\\S+").find(t)?.value ?: Url.fromInput(t, engine)
            }
            else -> null
        } ?: return false
        if (target.isBlank()) return false
        openTab(target, isPrivate = false)
        intent.action = null
        return true
    }

    override fun onPause() {
        super.onPause()
        val normal = tabs.filter { !it.isPrivate && it.url.startsWith("http") }
        Store.saveTabs(normal.map { it.url }, normal.indexOf(current).coerceAtLeast(0))
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        if (isFinishing && Store.prefs.getBoolean("clearOnExit", false)) DataCleaner.clearAll(this)
        tabs.forEach { it.destroy() }
        super.onDestroy()
    }

    // ---------------- tabs ----------------

    fun openTab(target: String?, isPrivate: Boolean, background: Boolean = false, parent: Tab? = null): Tab {
        if (isPrivate && !Tab.privateProfiles && Store.prefs.getBoolean("warnedPrivate", false).not()) {
            Store.prefs.edit().putBoolean("warnedPrivate", true).apply()
            toast("This phone's WebView can't fully separate private tabs. History isn't saved, but cookies are shared. Update Android System WebView for full private tabs.")
        }
        val tab = Tab(this, isPrivate, parent?.id)
        tab.webView.setOnLongClickListener { linkMenu(tab) }
        val at = parent?.let { tabs.indexOf(it) + 1 } ?: tabs.size
        tabs.add(at.coerceIn(0, tabs.size), tab)
        if (!target.isNullOrEmpty()) tab.load(target)
        if (!background || current == null) select(tab) else updateChrome()
        return tab
    }

    private fun select(tab: Tab) {
        current?.let { if (it !== tab) { it.capture(); it.webView.onPause() } }
        current = tab
        tab.webView.onResume()
        if (tab.webView.parent !== webContainer) {
            (tab.webView.parent as? ViewGroup)?.removeView(tab.webView)
            webContainer.removeAllViews()
            webContainer.addView(tab.webView, FrameLayout.LayoutParams(-1, -1))
        }
        if (tab.url.isEmpty()) refreshNewTab()
        closeFind()
        updateChrome()
    }

    fun closeTab(tab: Tab) {
        val idx = tabs.indexOf(tab)
        if (idx < 0) return
        tabs.removeAt(idx)
        val parent = tab.parentId?.let { pid -> tabs.find { it.id == pid } }
        tab.destroy()
        if (tab.isPrivate && tabs.none { it.isPrivate } && Tab.privateProfiles) {
            // Forget everything the private tabs stored.
            webContainer.post { try { ProfileStore.getInstance().deleteProfile(Tab.PRIVATE_PROFILE) } catch (_: Exception) {} }
        }
        if (current === tab) {
            current = null
            val next = parent ?: tabs.getOrNull(idx.coerceAtMost(tabs.size - 1)) ?: tabs.lastOrNull()
            if (next != null) select(next) else openTab(null, isPrivate = false)
        } else updateChrome()
    }

    fun onTabChanged(tab: Tab) { if (tab === current) updateChrome() }
    fun onBlocked(tab: Tab) {
        Store.totalBlocked = Store.totalBlocked + 1
        if (tab === current) shieldCount.text = tab.blocked.toString()
    }

    fun onRendererGone(tab: Tab) {
        val u = tab.url
        val wasCurrent = tab === current
        val replacement = Tab(this, tab.isPrivate, tab.parentId)
        tabs[tabs.indexOf(tab)] = replacement
        tab.destroy()
        if (wasCurrent) { current = null; select(replacement) }
        if (u.isNotEmpty()) replacement.load(u)
        toast("The page stopped working, so Tern reloaded it")
    }

    // ---------------- toolbar ----------------

    private fun updateChrome() {
        val t = current ?: return
        val isPrivate = t.isPrivate
        val showNewTab = t.url.isEmpty()
        refresh.isEnabled = !showNewTab
        if (!t.loading) refresh.isRefreshing = false
        newTabView.visibility = if (showNewTab) View.VISIBLE else View.GONE
        if (!urlField.hasFocus()) {
            urlField.setText(Url.pretty(t.url))
            urlField.hint = getString(if (isPrivate) R.string.private_hint else R.string.search_hint)
        }
        val secure = t.url.startsWith("https://")
        val insecure = t.url.startsWith("http://")
        siteIcon.setImageResource(when { secure -> R.drawable.ic_lock; insecure -> R.drawable.ic_warn; isPrivate -> R.drawable.ic_private; else -> R.drawable.ic_search })
        siteIcon.imageTintList = ColorStateList.valueOf(ContextCompat.getColor(this, if (insecure) R.color.danger else R.color.muted))
        urlPill.setBackgroundResource(if (isPrivate) R.drawable.bg_pill_private else R.drawable.bg_pill)
        urlField.setTextColor(if (isPrivate) 0xFFFFFFFF.toInt() else ContextCompat.getColor(this, R.color.ink))
        shieldCount.text = t.blocked.toString()
        val off = Store.shieldsOff(Url.host(t.url)) || !Store.prefs.getBoolean("blockAds", true)
        findViewById<ImageView>(R.id.shieldIcon).imageTintList = ColorStateList.valueOf(ContextCompat.getColor(this, if (off) R.color.muted else R.color.accent))
        tabsCount.text = tabs.count { it.isPrivate == isPrivate }.let { if (it > 99) "99+" else it.toString() }
        if (t.loading && t.progress < 100) {
            progress.visibility = View.VISIBLE
            progress.setProgressCompat(t.progress, true)
        } else progress.visibility = View.INVISIBLE
        val bar = ContextCompat.getColor(this, if (isPrivate) R.color.private_base else R.color.base)
        findViewById<View>(R.id.bottomBar).setBackgroundColor(bar)
        window.navigationBarColor = bar
    }

    private fun go(input: String) {
        val target = Url.fromInput(input, engine)
        if (target.isEmpty()) return
        hideKeyboard()
        urlField.clearFocus()
        (current ?: openTab(null, false)).load(target)
    }

    private fun hideKeyboard() {
        (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(urlField.windowToken, 0)
    }

    private fun back() {
        val t = current
        when {
            fullscreen.visibility == View.VISIBLE -> exitFullscreen()
            findBar.visibility == View.VISIBLE -> closeFind()
            urlField.hasFocus() -> { urlField.clearFocus(); hideKeyboard() }
            t != null && t.webView.canGoBack() -> t.webView.goBack()
            t != null && t.parentId != null && tabs.any { it.id == t.parentId } -> closeTab(t)
            else -> moveTaskToBack(true)
        }
    }

    // ---------------- new tab page ----------------

    private fun refreshNewTab() {
        val grid = findViewById<GridLayout>(R.id.ntGrid)
        grid.removeAllViews()
        val sites = Store.topSites(8)
        val size = resources.displayMetrics.widthPixels / 4 - dp(12)
        for (s in sites) {
            val tile = LayoutInflater.from(this).inflate(R.layout.item_row, grid, false) as LinearLayout
            tile.orientation = LinearLayout.VERTICAL
            tile.gravity = Gravity.CENTER_HORIZONTAL
            tile.setPadding(dp(4), dp(10), dp(4), dp(10))
            tile.findViewById<View>(R.id.rAction).visibility = View.GONE
            tile.findViewById<View>(R.id.rSub).visibility = View.GONE
            val letter = tile.findViewById<TextView>(R.id.rLetter)
            letter.layoutParams = LinearLayout.LayoutParams(dp(52), dp(52))
            letter.setBackgroundResource(R.drawable.bg_tile)
            letter.text = Url.bare(Url.host(s.url)).take(1).uppercase()
            letter.textSize = 20f
            val title = tile.findViewById<TextView>(R.id.rTitle)
            (title.parent as LinearLayout).apply { (layoutParams as LinearLayout.LayoutParams).apply { marginStart = 0; width = -1; weight = 0f }; setPadding(0, dp(6), 0, 0) }
            title.text = Url.bare(Url.host(s.url)).substringBefore('.').replaceFirstChar { it.uppercase() }
            title.textSize = 12f
            title.gravity = Gravity.CENTER
            tile.setOnClickListener { current?.load(s.url) }
            grid.addView(tile, GridLayout.LayoutParams().apply { width = size; setMargins(dp(6), 0, dp(6), 0) })
        }
        val stats = findViewById<TextView>(R.id.ntStats)
        val blocked = Store.totalBlocked
        stats.text = when {
            current?.isPrivate == true -> "Private tab. Nothing you do here is saved."
            blocked > 0 -> "%,d ads and trackers blocked so far".format(blocked)
            else -> "Ads, trackers and dangerous sites are blocked"
        }
    }

    // ---------------- sheets ----------------

    private fun showMenu() {
        val t = current ?: return
        val sheet = BottomSheetDialog(this)
        val v = layoutInflater.inflate(R.layout.sheet_menu, null)
        sheet.setContentView(v)
        val web = t.url.startsWith("http")
        fun item(id: Int, enabled: Boolean = true, action: () -> Unit) {
            val view = v.findViewById<View>(id)
            view.isEnabled = enabled
            view.alpha = if (enabled) 1f else 0.35f
            view.setOnClickListener { sheet.dismiss(); action() }
        }
        item(R.id.mBack, t.webView.canGoBack()) { t.webView.goBack() }
        item(R.id.mForward, t.webView.canGoForward()) { t.webView.goForward() }
        v.findViewById<ImageButton>(R.id.mReload).setImageResource(if (t.loading) R.drawable.ic_close else R.drawable.ic_reload)
        item(R.id.mReload, web) { if (t.loading) t.webView.stopLoading() else t.webView.reload() }
        v.findViewById<ImageButton>(R.id.mStar).imageTintList = ColorStateList.valueOf(ContextCompat.getColor(this, if (Store.isBookmarked(t.url)) R.color.accent else R.color.ink))
        item(R.id.mStar, web) { toast(if (Store.toggleBookmark(t.url, t.title)) "Bookmarked" else "Bookmark removed") }
        item(R.id.mShare, web) { share(t) }
        item(R.id.mNewTab) { openTab(null, isPrivate = false); focusUrl() }
        item(R.id.mNewPrivate) { openTab(null, isPrivate = true); focusUrl() }
        item(R.id.mBookmarks) { openList.launch(Intent(this, ListActivity::class.java).putExtra("mode", "bookmarks")) }
        item(R.id.mHistory) { openList.launch(Intent(this, ListActivity::class.java).putExtra("mode", "history")) }
        item(R.id.mDownloads) { openList.launch(Intent(this, ListActivity::class.java).putExtra("mode", "downloads")) }
        item(R.id.mReadLater, web && !t.isPrivate) { toast(getString(if (Store.addReading(t.url, t.title)) R.string.saved_for_later else R.string.already_saved)) }
        item(R.id.mReading) { openList.launch(Intent(this, ListActivity::class.java).putExtra("mode", "reading")) }
        item(R.id.mFind, web) { openFind() }
        item(R.id.mReader, web) { toggleReader(t) }
        item(R.id.mAddHome, web) { addToHome(t) }
        item(R.id.mTunnel) { showTunnel() }
        item(R.id.mSettings) { openSettings.launch(Intent(this, SettingsActivity::class.java)) }
        val sw = v.findViewById<MaterialSwitch>(R.id.mDesktop)
        sw.isChecked = t.desktop
        sw.setOnCheckedChangeListener { _, on -> t.setDesktop(on); sheet.dismiss() }
        v.findViewById<View>(R.id.mDesktopLabel).setOnClickListener { sw.toggle() }
        sheet.show()
    }

    private fun focusUrl() {
        urlField.requestFocus()
        (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).showSoftInput(urlField, InputMethodManager.SHOW_IMPLICIT)
    }

    private fun showTabs() {
        current?.capture()
        val sheet = BottomSheetDialog(this)
        val v = layoutInflater.inflate(R.layout.sheet_tabs, null)
        sheet.setContentView(v)
        sheet.behavior.state = BottomSheetBehavior.STATE_EXPANDED
        sheet.behavior.skipCollapsed = true
        v.minimumHeight = resources.displayMetrics.heightPixels
        var showPrivate = current?.isPrivate == true
        val list = v.findViewById<RecyclerView>(R.id.tabsList)
        val empty = v.findViewById<TextView>(R.id.tabsEmpty)
        val cols = if (resources.displayMetrics.widthPixels > dp(600)) 3 else 2
        list.layoutManager = GridLayoutManager(this, cols)
        val adapter = object : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            var items = tabs.filter { it.isPrivate == showPrivate }
            fun reload() { items = tabs.filter { it.isPrivate == showPrivate }; notifyDataSetChanged(); empty.visibility = if (items.isEmpty()) View.VISIBLE else View.GONE }
            override fun getItemCount() = items.size
            override fun onCreateViewHolder(p: ViewGroup, type: Int) = object : RecyclerView.ViewHolder(layoutInflater.inflate(R.layout.item_tab, p, false)) {}
            override fun onBindViewHolder(h: RecyclerView.ViewHolder, pos: Int) {
                val tab = items[pos]
                h.itemView.setBackgroundResource(if (tab === current) R.drawable.bg_card_active else R.drawable.bg_card)
                h.itemView.findViewById<TextView>(R.id.tTitle).text = tab.title.ifBlank { if (tab.url.isEmpty()) getString(R.string.new_tab) else Url.pretty(tab.url) }
                val img = h.itemView.findViewById<ImageView>(R.id.tThumb)
                if (tab.thumb != null) img.setImageBitmap(tab.thumb) else img.setImageResource(R.drawable.ic_tern)
                img.scaleType = if (tab.thumb != null) ImageView.ScaleType.CENTER_CROP else ImageView.ScaleType.CENTER
                h.itemView.setOnClickListener { select(tab); sheet.dismiss() }
                h.itemView.findViewById<View>(R.id.tClose).setOnClickListener {
                    closeTab(tab)
                    if (tabs.none { it.isPrivate == showPrivate } && !showPrivate) sheet.dismiss() else reload()
                }
            }
        }
        list.adapter = adapter
        adapter.reload()
        val group = v.findViewById<MaterialButtonToggleGroup>(R.id.tabMode)
        group.check(if (showPrivate) R.id.modePrivate else R.id.modeNormal)
        group.addOnButtonCheckedListener { _, id, checked -> if (checked) { showPrivate = id == R.id.modePrivate; adapter.reload() } }
        v.findViewById<View>(R.id.tabsNew).setOnClickListener { sheet.dismiss(); openTab(null, showPrivate); focusUrl() }
        v.findViewById<View>(R.id.tabsCloseAll).setOnClickListener {
            MaterialAlertDialogBuilder(this)
                .setMessage(if (showPrivate) "Close all private tabs?" else "Close all tabs?")
                .setPositiveButton("Close all") { _, _ -> tabs.filter { it.isPrivate == showPrivate }.forEach { closeTab(it) }; sheet.dismiss() }
                .setNegativeButton("Cancel", null).show()
        }
        sheet.show()
    }

    private fun showShields() {
        val t = current ?: return
        val h = Url.host(t.url)
        val web = t.url.startsWith("http")
        val off = Store.shieldsOff(h)
        val lists = if (Shields.adCount + Shields.threatCount == 0) "Block lists are downloading."
        else "%,d ad and tracker hosts and %,d malware and phishing hosts are on the block lists.".format(Shields.adCount, Shields.threatCount)
        val msg = (if (web) "${t.blocked} ads and trackers blocked on this page.\n\n" else "") + lists +
            "\n\n${Tunnel.label()}" + (if (Store.totalBlocked > 0) "\n\n%,d blocked in total.".format(Store.totalBlocked) else "")
        val b = MaterialAlertDialogBuilder(this).setTitle(if (web) Url.bare(h) else "Shields").setMessage(msg)
            .setNeutralButton("Settings") { _, _ -> openSettings.launch(Intent(this, SettingsActivity::class.java)) }
            .setPositiveButton("Done", null)
        if (web) b.setNegativeButton(if (off) "Turn shields on" else "Turn off for this site") { _, _ ->
            Store.setShieldsOff(h, !off); t.webView.reload(); updateChrome()
        }
        b.show()
    }

    private fun showTunnel() {
        MaterialAlertDialogBuilder(this).setTitle("Tunnel").setMessage(
            Tunnel.label() + "\n\nThe tunnel sends every page through a SOCKS5 or HTTP proxy, such as Tor through the Orbot app. " +
                "If the proxy stops, pages don't load, so your real address never leaks."
        )
            .setPositiveButton(if (Tunnel.enabled) "Turn off" else "Turn on") { _, _ ->
                Store.prefs.edit().putBoolean("tunnel", !Tunnel.enabled).apply()
                Tunnel.apply()
                tabs.forEach { if (it.url.isNotEmpty()) it.webView.reload() }
                toast(Tunnel.label())
            }
            .setNeutralButton("Settings") { _, _ -> openSettings.launch(Intent(this, SettingsActivity::class.java)) }
            .setNegativeButton("Close", null).show()
    }

    // ---------------- find, reader, share ----------------

    private fun openFind() {
        findBar.visibility = View.VISIBLE
        findField.setText("")
        findCount.text = ""
        findField.requestFocus()
        (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).showSoftInput(findField, InputMethodManager.SHOW_IMPLICIT)
    }

    private fun closeFind() {
        if (findBar.visibility != View.VISIBLE) return
        findBar.visibility = View.GONE
        current?.webView?.clearMatches()
        (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(findField.windowToken, 0)
    }

    fun onFindResult(tab: Tab, active: Int, count: Int) {
        if (tab !== current) return
        findCount.text = if (count == 0) (if (findField.text.isEmpty()) "" else "0/0") else "${active + 1}/$count"
    }

    private val readerJs by lazy { assets.open("reader.js").bufferedReader().readText() }
    private fun toggleReader(t: Tab) {
        val dark = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        val opts = "window.__ternReaderOpts={theme:'${if (dark) "night" else "fog"}',font:'serif',size:19};"
        t.webView.evaluateJavascript(opts + readerJs) { r ->
            when (r?.trim('"')) {
                "on" -> t.reader = true
                "off" -> t.reader = false
                else -> toast("Reader view didn't find an article on this page")
            }
        }
    }

    private fun share(t: Tab) {
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, t.url).putExtra(Intent.EXTRA_SUBJECT, t.title)
        startActivity(Intent.createChooser(send, null))
    }

    private fun addToHome(t: Tab) {
        if (!ShortcutManagerCompat.isRequestPinShortcutSupported(this)) { toast("Your home screen doesn't accept shortcuts"); return }
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(t.url), this, MainActivity::class.java)
        val info = ShortcutInfoCompat.Builder(this, "site-" + t.url.hashCode())
            .setShortLabel(t.title.ifBlank { Url.bare(Url.host(t.url)) }.take(24))
            .setIcon(IconCompat.createWithResource(this, R.mipmap.ic_launcher))
            .setIntent(intent).build()
        ShortcutManagerCompat.requestPinShortcut(this, info, null)
    }

    // ---------------- downloads ----------------

    private val riskyExt = Regex("\\.(apk|xapk|apks|exe|msi|bat|cmd|scr|jar|sh|dmg|pkg)$", RegexOption.IGNORE_CASE)

    fun download(tab: Tab, url: String, ua: String, disposition: String?, mime: String?, length: Long) {
        val h = Url.host(url)
        if (Store.prefs.getBoolean("blockMalware", true) && Shields.isThreat(h)) {
            toast("Blocked a download from $h. It's on the malware list.")
            return
        }
        if (url.startsWith("blob:") || url.startsWith("data:")) { toast("This file can't be downloaded from this page"); return }
        val name = URLUtil.guessFileName(url, disposition, mime)
        val start = {
            try {
                val req = DownloadManager.Request(Uri.parse(url))
                    .setMimeType(mime)
                    .addRequestHeader("User-Agent", ua)
                    .setTitle(name)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
                if (!tab.isPrivate) CookieManager.getInstance().getCookie(url)?.let { req.addRequestHeader("Cookie", it) }
                (getSystemService(DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
                if (!tab.isPrivate) Store.addDownload(url, name)
                toast("Downloading $name")
            } catch (e: Exception) { toast("Couldn't download $name") }
        }
        val why = mutableListOf<String>()
        if (riskyExt.containsMatchIn(name)) why += "This type of file can install apps or run programs."
        if (url.startsWith("http:")) why += "It comes over an unencrypted connection and could have been changed on the way."
        if (why.isEmpty()) start() else MaterialAlertDialogBuilder(this).setTitle("Keep “$name”?")
            .setMessage(why.joinToString(" ") + "\n\nFrom: $h\nOnly keep it if you trust where it came from.")
            .setPositiveButton("Download") { _, _ -> start() }.setNegativeButton("Cancel", null).show()
    }

    // ---------------- permissions, files, links ----------------

    fun chooseFiles(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
        fileCallback?.onReceiveValue(null)
        fileCallback = callback
        return try { pickFiles.launch(params.createIntent()); true } catch (_: ActivityNotFoundException) { fileCallback = null; false }
    }

    fun askPermission(tab: Tab, request: PermissionRequest) {
        val wants = request.resources.filter { it == PermissionRequest.RESOURCE_VIDEO_CAPTURE || it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }
        if (wants.isEmpty()) { request.deny(); return }
        val what = wants.joinToString(" and ") { if (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE) "camera" else "microphone" }
        val site = Url.bare(request.origin.host ?: "this site")
        MaterialAlertDialogBuilder(this).setTitle("Let $site use your $what?")
            .setPositiveButton("Allow") { _, _ ->
                val perms = wants.map { if (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE) Manifest.permission.CAMERA else Manifest.permission.RECORD_AUDIO }
                withRuntime(perms, { request.grant(wants.toTypedArray()) }, { request.deny() })
            }
            .setNegativeButton("Block") { _, _ -> request.deny() }
            .setOnCancelListener { request.deny() }.show()
    }

    fun askLocation(tab: Tab, origin: String, callback: GeolocationPermissions.Callback) {
        if (tab.isPrivate) { callback.invoke(origin, false, false); return }
        MaterialAlertDialogBuilder(this).setTitle("Let ${Url.bare(Url.host(origin))} see your location?")
            .setPositiveButton("Allow") { _, _ ->
                withRuntime(listOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION),
                    { callback.invoke(origin, true, false) }, { callback.invoke(origin, false, false) })
            }
            .setNegativeButton("Block") { _, _ -> callback.invoke(origin, false, false) }
            .setOnCancelListener { callback.invoke(origin, false, false) }.show()
    }

    private fun withRuntime(perms: List<String>, granted: () -> Unit, denied: () -> Unit) {
        val missing = perms.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isEmpty()) { granted(); return }
        pendingPermission = granted; pendingDenied = denied
        runtimePerms.launch(missing.toTypedArray())
    }

    fun openExternal(uri: Uri) {
        try {
            val intent = if (uri.scheme == "intent") Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME).apply {
                addCategory(Intent.CATEGORY_BROWSABLE); component = null; selector = null
            } else Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
            startActivity(intent)
        } catch (_: Exception) {
            // An intent link can name a web page to use when the app isn't installed.
            if (uri.scheme == "intent") {
                val fallback = try { Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME).getStringExtra("browser_fallback_url") } catch (_: Exception) { null }
                if (fallback != null && fallback.startsWith("https://")) { current?.load(fallback); return }
            }
            toast("No app can open this link")
        }
    }

    fun offerInsecure(tab: Tab, h: String, httpUrl: String) {
        if (tab !== current) return
        MaterialAlertDialogBuilder(this).setTitle("$h doesn't support HTTPS")
            .setMessage("HTTPS-only mode tried an encrypted connection and it failed. Others on your network could see or change what you send to this site.")
            .setPositiveButton("Continue to site") { _, _ -> tab.allowInsecure(h, httpUrl) }
            .setNegativeButton("Go back") { _, _ -> if (tab.webView.canGoBack()) tab.webView.goBack() }
            .show()
    }

    // ---------------- full screen video ----------------

    fun enterFullscreen(view: View, callback: WebChromeClient.CustomViewCallback) {
        if (fullscreen.visibility == View.VISIBLE) { callback.onCustomViewHidden(); return }
        fullscreenCallback = callback
        fullscreen.addView(view, FrameLayout.LayoutParams(-1, -1))
        fullscreen.visibility = View.VISIBLE
        WindowCompat.getInsetsController(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR
    }

    fun exitFullscreen() {
        if (fullscreen.visibility != View.VISIBLE) return
        fullscreen.removeAllViews()
        fullscreen.visibility = View.GONE
        WindowCompat.getInsetsController(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        fullscreenCallback?.onCustomViewHidden()
        fullscreenCallback = null
    }

    // ---------------- helpers ----------------

    // ---------------- address suggestions ----------------

    /** Matches from your own bookmarks and history. Nothing is sent anywhere while you type. */
    private fun showSuggestions(text: String) {
        suggestions.removeAllViews()
        val q = text.trim()
        if (!urlField.hasFocus() || q.isEmpty() || q == current?.url) { suggestScroll.visibility = View.GONE; return }
        val seen = HashSet<String>()
        val marked = Store.bookmarks.map { it.url }.toHashSet()
        val matches = (Store.bookmarks + Store.history)
            .filter { (it.url.contains(q, true) || it.title.contains(q, true)) && seen.add(it.url) }
            .take(6)
        for (e in matches.reversed()) addSuggestion(if (e.url in marked) R.drawable.ic_star else R.drawable.ic_history, e.title.ifEmpty { e.url }, Url.pretty(e.url)) { go(e.url) }
        addSuggestion(R.drawable.ic_search, getString(R.string.search_for, q), null) { go(q) }
        suggestScroll.visibility = View.VISIBLE
    }

    private fun addSuggestion(icon: Int, title: String, sub: String?, action: () -> Unit) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(10), dp(18), dp(10))
            val tv = TypedValue()
            theme.resolveAttribute(android.R.attr.selectableItemBackground, tv, true)
            setBackgroundResource(tv.resourceId)
            setOnClickListener { action() }
        }
        row.addView(ImageView(this).apply {
            setImageResource(icon)
            imageTintList = ColorStateList.valueOf(ContextCompat.getColor(this@MainActivity, R.color.muted))
        }, LinearLayout.LayoutParams(dp(18), dp(18)))
        val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(14), 0, 0, 0) }
        texts.addView(TextView(this).apply { text = title; isSingleLine = true; ellipsize = android.text.TextUtils.TruncateAt.END; textSize = 15f; setTextColor(ContextCompat.getColor(this@MainActivity, R.color.ink)) })
        if (sub != null) texts.addView(TextView(this).apply { text = sub; isSingleLine = true; ellipsize = android.text.TextUtils.TruncateAt.MIDDLE; textSize = 12.5f; setTextColor(ContextCompat.getColor(this@MainActivity, R.color.muted)) })
        row.addView(texts, LinearLayout.LayoutParams(0, -2, 1f))
        suggestions.addView(row, LinearLayout.LayoutParams(-1, -2))
    }

    // ---------------- long-press on links and images ----------------

    private fun linkMenu(tab: Tab): Boolean {
        val hit = tab.webView.hitTestResult
        val extra = hit.extra ?: return false
        when (hit.type) {
            WebView.HitTestResult.SRC_ANCHOR_TYPE -> showLinkMenu(tab, extra, null)
            WebView.HitTestResult.IMAGE_TYPE -> showLinkMenu(tab, null, extra)
            WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE -> {
                // For a linked image, extra is the image; ask the page for the link itself.
                val handler = Handler(Looper.getMainLooper()) { m ->
                    showLinkMenu(tab, m.data.getString("url")?.takeIf { it.isNotEmpty() }, extra); true
                }
                tab.webView.requestFocusNodeHref(handler.obtainMessage())
            }
            else -> return false
        }
        return true
    }

    private fun showLinkMenu(tab: Tab, link: String?, image: String?) {
        val items = mutableListOf<Pair<String, () -> Unit>>()
        if (link != null) {
            items += getString(R.string.open_new_tab) to { openTab(link, tab.isPrivate, background = true, parent = tab); toast(getString(R.string.opened_new_tab)) }
            if (!tab.isPrivate) items += getString(R.string.open_private_tab) to { openTab(link, true) }
            items += getString(R.string.copy_link) to { copy(link) }
            if (!tab.isPrivate && URLUtil.isNetworkUrl(link)) items += getString(R.string.read_later) to { toast(getString(if (Store.addReading(link, "") ) R.string.saved_for_later else R.string.already_saved)) }
            items += getString(R.string.share_link) to { startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link), null)) }
            if (URLUtil.isNetworkUrl(link)) items += getString(R.string.download_link) to { download(tab, link, tab.webView.settings.userAgentString, null, null, -1) }
        }
        if (image != null && URLUtil.isNetworkUrl(image)) {
            items += getString(R.string.open_image) to { openTab(image, tab.isPrivate, background = true, parent = tab); toast(getString(R.string.opened_new_tab)) }
            items += getString(R.string.download_image) to { download(tab, image, tab.webView.settings.userAgentString, null, null, -1) }
            items += getString(R.string.copy_image_link) to { copy(image) }
        }
        if (items.isEmpty()) return
        AlertDialog.Builder(this)
            .setTitle(Url.pretty(link ?: image ?: ""))
            .setItems(items.map { it.first }.toTypedArray()) { _, i -> items[i].second() }
            .show()
    }

    private fun copy(text: String) {
        (getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("link", text))
        if (Build.VERSION.SDK_INT < 33) toast(getString(R.string.copied))
    }

    fun toast(msg: String) = runOnUiThread { Toast.makeText(this, msg, Toast.LENGTH_LONG).show() }
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
