package app.spoolbook.phone

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.webkit.WebView
import androidx.core.view.WindowInsetsControllerCompat

/**
 * Keeps Android status and navigation bar icon colors matched to the active
 * web page's resolved theme (`document.documentElement.dataset.scheme`), so
 * light pages show dark icons even when the phone itself is in dark mode.
 */
object SystemBarAppearance {
    fun findActivity(context: Context): Activity? {
        var c: Context? = context
        while (c is ContextWrapper) {
            if (c is Activity) return c
            c = c.baseContext
        }
        return null
    }

    fun applyForScheme(view: WebView, scheme: String?) {
        val cleaned = scheme?.trim()?.trim('"', '\'')?.lowercase().orEmpty()
        if (cleaned != "light" && cleaned != "dark") return
        val isLightPage = cleaned == "light"
        val activity = findActivity(view.context) ?: return
        val controller = WindowInsetsControllerCompat(activity.window, view)
        controller.isAppearanceLightStatusBars = isLightPage
        controller.isAppearanceLightNavigationBars = isLightPage
    }

    fun syncFromPage(view: WebView) {
        view.evaluateJavascript("(function(){return document.documentElement&&document.documentElement.dataset?document.documentElement.dataset.scheme||'':'';})()") { result ->
            applyForScheme(view, result)
        }
    }
}
