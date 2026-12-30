package io.github.compkrx.tern

import android.content.Context
import android.content.SharedPreferences
import androidx.preference.PreferenceManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/** A saved page: a bookmark, a history visit or a download. */
data class Entry(val url: String, val title: String, val time: Long)

/** Bookmarks, history, downloads and open tabs, kept as small JSON files in app storage. */
object Store {
    private lateinit var dir: File
    lateinit var prefs: SharedPreferences
        private set
    private val io = Executors.newSingleThreadExecutor()

    val bookmarks = mutableListOf<Entry>()
    val history = mutableListOf<Entry>()     // newest first
    val downloads = mutableListOf<Entry>()   // title is the file name
    val reading = mutableListOf<Entry>()     // reading list, newest first
    private const val HISTORY_MAX = 5000

    fun init(ctx: Context) {
        if (::dir.isInitialized) return
        dir = ctx.filesDir
        prefs = PreferenceManager.getDefaultSharedPreferences(ctx)
        PreferenceManager.setDefaultValues(ctx, R.xml.prefs, false)
        bookmarks += read("bookmarks.json")
        history += read("history.json")
        downloads += read("downloads.json")
        reading += read("reading.json")
    }

    private fun read(name: String): List<Entry> = try {
        val arr = JSONArray(File(dir, name).readText())
        (0 until arr.length()).map {
            val o = arr.getJSONObject(it)
            Entry(o.optString("url"), o.optString("title"), o.optLong("time"))
        }.filter { it.url.isNotEmpty() }
    } catch (_: Exception) { emptyList() }

    private fun write(name: String, list: List<Entry>) {
        val snapshot = list.toList()
        io.execute {
            val arr = JSONArray()
            snapshot.forEach { arr.put(JSONObject().put("url", it.url).put("title", it.title).put("time", it.time)) }
            val tmp = File(dir, "$name.tmp")
            tmp.writeText(arr.toString())
            tmp.renameTo(File(dir, name))
        }
    }

    // ----- bookmarks -----
    fun isBookmarked(url: String) = bookmarks.any { it.url == url }
    fun toggleBookmark(url: String, title: String): Boolean {
        val had = bookmarks.removeAll { it.url == url }
        if (!had) bookmarks.add(0, Entry(url, title.ifBlank { url }, System.currentTimeMillis()))
        write("bookmarks.json", bookmarks)
        return !had
    }
    fun removeBookmark(url: String) { bookmarks.removeAll { it.url == url }; write("bookmarks.json", bookmarks) }

    // ----- reading list -----
    fun addReading(url: String, title: String): Boolean {
        if (!url.startsWith("http") || reading.any { it.url == url }) return false
        reading.add(0, Entry(url, title.ifBlank { url }, System.currentTimeMillis()))
        write("reading.json", reading)
        return true
    }
    fun removeReading(url: String) { reading.removeAll { it.url == url }; write("reading.json", reading) }

    // ----- history -----
    fun addHistory(url: String, title: String) {
        if (!url.startsWith("http")) return
        val top = history.firstOrNull()
        if (top != null && top.url == url) {
            history[0] = top.copy(title = title.ifBlank { top.title }, time = System.currentTimeMillis())
        } else {
            history.add(0, Entry(url, title.ifBlank { url }, System.currentTimeMillis()))
            if (history.size > HISTORY_MAX) history.subList(HISTORY_MAX, history.size).clear()
        }
        write("history.json", history)
    }
    fun removeHistory(url: String) { history.removeAll { it.url == url }; write("history.json", history) }
    fun clearHistory() { history.clear(); write("history.json", history) }

    // ----- downloads -----
    fun addDownload(url: String, name: String) {
        downloads.add(0, Entry(url, name, System.currentTimeMillis()))
        if (downloads.size > 300) downloads.subList(300, downloads.size).clear()
        write("downloads.json", downloads)
    }
    fun removeDownload(e: Entry) { downloads.remove(e); write("downloads.json", downloads) }

    /** Tiles for the new tab page: bookmarks first, then the most visited sites. */
    fun topSites(n: Int): List<Entry> {
        val out = mutableListOf<Entry>()
        val seen = mutableSetOf<String>()
        for (b in bookmarks) { val h = Url.host(b.url); if (seen.add(h)) out += b; if (out.size >= n) return out }
        history.groupBy { Url.host(it.url) }.entries
            .sortedByDescending { it.value.size }
            .forEach { (h, v) -> if (h.isNotEmpty() && seen.add(h)) out += Entry("https://$h/", v.first().title, 0); if (out.size >= n) return out }
        return out
    }

    // ----- open tabs -----
    fun saveTabs(urls: List<String>, active: Int) {
        prefs.edit().putString("openTabs", JSONArray(urls).toString()).putInt("activeTab", active).apply()
    }
    fun loadTabs(): Pair<List<String>, Int> = try {
        val arr = JSONArray(prefs.getString("openTabs", "[]"))
        (0 until arr.length()).map { arr.getString(it) } to prefs.getInt("activeTab", 0)
    } catch (_: Exception) { emptyList<String>() to 0 }

    // ----- per-site shields -----
    fun shieldsOff(host: String): Boolean = Url.bare(host) in (prefs.getStringSet("shieldsOff", emptySet()) ?: emptySet())
    fun setShieldsOff(host: String, off: Boolean) {
        val set = (prefs.getStringSet("shieldsOff", emptySet()) ?: emptySet()).toMutableSet()
        if (off) set += Url.bare(host) else set -= Url.bare(host)
        prefs.edit().putStringSet("shieldsOff", set).apply()
    }

    var totalBlocked: Long
        get() = prefs.getLong("totalBlocked", 0)
        set(v) { prefs.edit().putLong("totalBlocked", v).apply() }
}
