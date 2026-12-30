package io.github.compkrx.tern

import android.app.DownloadManager
import android.content.Intent
import android.os.Bundle
import android.text.format.DateUtils
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SearchView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.dialog.MaterialAlertDialogBuilder

/** Bookmarks, history or downloads. Tapping an entry opens it in the current tab. */
class ListActivity : AppCompatActivity() {
    private lateinit var mode: String
    private var filter = ""
    private lateinit var list: RecyclerView
    private lateinit var empty: TextView

    private fun source(): List<Entry> = when (mode) {
        "history" -> Store.history
        "downloads" -> Store.downloads
        "reading" -> Store.reading
        else -> Store.bookmarks
    }.filter { filter.isEmpty() || it.title.contains(filter, true) || it.url.contains(filter, true) }

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(R.style.Theme_Tern_Settings)
        super.onCreate(savedInstanceState)
        mode = intent.getStringExtra("mode") ?: "bookmarks"
        title = when (mode) { "history" -> getString(R.string.history); "downloads" -> getString(R.string.downloads); "reading" -> getString(R.string.reading_list); else -> getString(R.string.bookmarks) }
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        val root = android.widget.FrameLayout(this)
        list = RecyclerView(this).apply { layoutManager = LinearLayoutManager(this@ListActivity) }
        empty = TextView(this).apply {
            setPadding(64, 160, 64, 64)
            textAlignment = View.TEXT_ALIGNMENT_CENTER
            setTextColor(getColor(R.color.muted))
            text = when (mode) {
                "history" -> "Pages you visit appear here. Private tabs are never saved."
                "downloads" -> "Files you download appear here."
                "reading" -> "Save pages to read later from the menu, or long-press a link."
                else -> "Tap the star in the menu to bookmark a page."
            }
        }
        root.addView(list)
        root.addView(empty)
        setContentView(root)
        list.adapter = Adapter()
        refresh()
    }

    private fun refresh() {
        (list.adapter as Adapter).items = source()
        list.adapter?.notifyDataSetChanged()
        empty.visibility = if (source().isEmpty()) View.VISIBLE else View.GONE
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        val search = menu.add("Search").setIcon(R.drawable.ic_search)
        search.setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS or MenuItem.SHOW_AS_ACTION_COLLAPSE_ACTION_VIEW)
        search.actionView = SearchView(this).apply {
            setOnQueryTextListener(object : SearchView.OnQueryTextListener {
                override fun onQueryTextSubmit(q: String?) = true
                override fun onQueryTextChange(q: String?): Boolean { filter = q ?: ""; refresh(); return true }
            })
        }
        if (mode == "history") menu.add("Clear history").setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER)
        if (mode == "downloads") menu.add("Open Downloads").setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER)
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        when (item.title) {
            "Clear history" -> MaterialAlertDialogBuilder(this).setMessage("Clear all history?")
                .setPositiveButton("Clear") { _, _ -> Store.clearHistory(); refresh() }.setNegativeButton("Cancel", null).show()
            "Open Downloads" -> startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS))
            else -> return super.onOptionsItemSelected(item)
        }
        return true
    }

    override fun onSupportNavigateUp(): Boolean { finish(); return true }

    private fun open(e: Entry, newTab: Boolean) {
        if (mode == "downloads") { startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS)); return }
        setResult(RESULT_OK, Intent().putExtra("url", e.url).putExtra("newTab", newTab))
        finish()
    }

    private inner class Adapter : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
        var items: List<Entry> = emptyList()
        override fun getItemCount() = items.size
        override fun onCreateViewHolder(p: ViewGroup, type: Int) = object : RecyclerView.ViewHolder(layoutInflater.inflate(R.layout.item_row, p, false)) {}
        override fun onBindViewHolder(h: RecyclerView.ViewHolder, pos: Int) {
            val e = items[pos]
            val host = Url.bare(Url.host(e.url))
            h.itemView.findViewById<TextView>(R.id.rLetter).text = (if (mode == "downloads") e.title else host).take(1).uppercase()
            h.itemView.findViewById<TextView>(R.id.rTitle).text = e.title.ifBlank { e.url }
            val sub = if (mode == "bookmarks" || mode == "reading") Url.pretty(e.url) else "$host · ${DateUtils.getRelativeTimeSpanString(e.time)}"
            h.itemView.findViewById<TextView>(R.id.rSub).text = sub
            h.itemView.setOnClickListener { open(e, false) }
            h.itemView.setOnLongClickListener { open(e, true); true }
            h.itemView.findViewById<View>(R.id.rAction).setOnClickListener {
                when (mode) {
                    "history" -> Store.removeHistory(e.url)
                    "downloads" -> Store.removeDownload(e)
                    "reading" -> Store.removeReading(e.url)
                    else -> Store.removeBookmark(e.url)
                }
                refresh()
            }
        }
    }
}
