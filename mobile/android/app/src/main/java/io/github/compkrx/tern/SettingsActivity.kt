package io.github.compkrx.tern

import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.preference.EditTextPreference
import androidx.preference.Preference
import androidx.preference.PreferenceFragmentCompat
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import kotlin.concurrent.thread

class SettingsActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(R.style.Theme_Tern_Settings)
        super.onCreate(savedInstanceState)
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        if (savedInstanceState == null) supportFragmentManager.beginTransaction().replace(android.R.id.content, Prefs()).commit()
    }

    override fun onSupportNavigateUp(): Boolean { finish(); return true }

    class Prefs : PreferenceFragmentCompat() {
        override fun onCreatePreferences(savedInstanceState: Bundle?, rootKey: String?) {
            setPreferencesFromResource(R.xml.prefs, rootKey)
            val ctx = requireContext()

            findPreference<EditTextPreference>("tunnelPort")?.setOnBindEditTextListener { it.inputType = InputType.TYPE_CLASS_NUMBER }
            findPreference<EditTextPreference>("tunnelHost")?.setOnBindEditTextListener { it.inputType = InputType.TYPE_TEXT_VARIATION_URI }
            for (key in listOf("tunnel", "tunnelType", "tunnelHost", "tunnelPort")) {
                findPreference<Preference>(key)?.setOnPreferenceChangeListener { _, _ ->
                    view?.post { Tunnel.apply(); Toast.makeText(ctx, Tunnel.label(), Toast.LENGTH_SHORT).show() }
                    true
                }
            }

            click("updateLists") {
                it.summary = "Updating…"
                thread {
                    val ok = Shields.refresh(ctx.applicationContext)
                    activity?.runOnUiThread {
                        it.summary = if (ok) "%,d ad hosts and %,d dangerous hosts".format(Shields.adCount, Shields.threatCount)
                        else "Some lists couldn't be downloaded. Check your connection or tunnel."
                    }
                }
            }
            findPreference<Preference>("updateLists")?.summary =
                if (Shields.adCount + Shields.threatCount > 0) "%,d ad hosts and %,d dangerous hosts".format(Shields.adCount, Shields.threatCount) else "Lists download in the background"

            click("clearNow") {
                MaterialAlertDialogBuilder(ctx).setTitle("Clear browsing data?")
                    .setMessage("Deletes your history, cookies, cache and site data. You'll be signed out of sites. Bookmarks stay.")
                    .setPositiveButton("Clear") { _, _ -> DataCleaner.clearAll(ctx); Toast.makeText(ctx, "Browsing data cleared", Toast.LENGTH_SHORT).show() }
                    .setNegativeButton("Cancel", null).show()
            }
            click("defaultBrowser") {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val rm = ctx.getSystemService(RoleManager::class.java)
                        if (rm.isRoleAvailable(RoleManager.ROLE_BROWSER) && !rm.isRoleHeld(RoleManager.ROLE_BROWSER)) startActivity(rm.createRequestRoleIntent(RoleManager.ROLE_BROWSER))
                        else Toast.makeText(ctx, "Tern is already your default browser", Toast.LENGTH_SHORT).show()
                    } else startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
                } catch (_: Exception) { startActivity(Intent(Settings.ACTION_SETTINGS)) }
            }
            click("tunnelHelp") {
                val orbot = Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=org.torproject.android"))
                try { startActivity(orbot) } catch (_: Exception) {}
            }
            findPreference<Preference>("about")?.summary = "Version ${BuildConfig.VERSION_NAME}"
            click("source") { openInTern("https://github.com/upwrapss/tern-browser") }
        }

        private fun click(key: String, fn: (Preference) -> Unit) {
            findPreference<Preference>(key)?.setOnPreferenceClickListener { fn(it); true }
        }

        private fun openInTern(url: String) {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url), requireContext(), MainActivity::class.java))
        }
    }
}

/** Clears history, cookies, cache and site storage. Bookmarks and settings stay. */
object DataCleaner {
    fun clearAll(ctx: Context) {
        Store.clearHistory()
        CookieManager.getInstance().removeAllCookies(null)
        CookieManager.getInstance().flush()
        WebStorage.getInstance().deleteAllData()
        try { WebView(ctx).apply { clearCache(true); clearFormData(); destroy() } } catch (_: Throwable) {}
        Store.totalBlocked = Store.totalBlocked // keep the counter
    }
}
