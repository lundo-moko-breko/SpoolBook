package app.spoolbook.phone

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.webkit.WebView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay

/**
 * The area behind Android's status and navigation bars takes the color of the page that is showing,
 * and the bars' icons turn dark or light to stay readable on it. Without a page (connection screens)
 * it is the app's own background, which follows the phone's light or dark mode.
 */
object SystemBarAppearance {
    /** Pages on screen, newest (on top) last. */
    private val pages = mutableStateListOf<Pair<WebView, Color>>()

    val pageColor: Color? get() = pages.lastOrNull()?.second

    internal fun set(view: WebView, color: Color) {
        val i = pages.indexOfFirst { it.first === view }
        if (i < 0) pages.add(view to color) else if (pages[i].second != color) pages[i] = view to color
    }

    internal fun remove(view: WebView) {
        pages.removeAll { it.first === view }
    }

    /** `"rgb(246, 243, 236)"`, as evaluateJavascript returns it, to 0xRRGGBB. Null when see-through or something else. */
    fun parseRgb(result: String?): Int? {
        val m = Regex("""^rgb\((\d{1,3}), ?(\d{1,3}), ?(\d{1,3})\)$""").find(result?.trim('"').orEmpty()) ?: return null
        val (r, g, b) = m.destructured.toList().map { it.toInt() }
        if (r > 255 || g > 255 || b > 255) return null
        return (r shl 16) or (g shl 8) or b
    }

    fun findActivity(context: Context): Activity? {
        var c: Context? = context
        while (c is ContextWrapper) {
            if (c is Activity) return c
            c = c.baseContext
        }
        return null
    }
}

/** Keeps the bars in step with [webView]'s page, also when its theme changes while it is open. */
@Composable
fun FollowPageColor(webView: WebView) {
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(webView) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                webView.evaluateJavascript("document.body ? getComputedStyle(document.body).backgroundColor : ''") { result ->
                    val rgb = SystemBarAppearance.parseRgb(result)
                    // An answer can still arrive after the page has left the screen.
                    if (rgb != null && webView.isAttachedToWindow) {
                        SystemBarAppearance.set(webView, Color(0xFF000000.toInt() or rgb))
                    }
                }
                delay(1_000L)
            }
        }
    }
    DisposableEffect(webView) {
        onDispose { SystemBarAppearance.remove(webView) }
    }
}

/** The whole window behind [content], including the area under the bars. */
@Composable
fun SystemBarBackground(content: @Composable () -> Unit) {
    val color = SystemBarAppearance.pageColor ?: MaterialTheme.colorScheme.background
    val view = LocalView.current
    SideEffect {
        val window = SystemBarAppearance.findActivity(view.context)?.window ?: return@SideEffect
        val darkIcons = color.luminance() > 0.5f
        WindowInsetsControllerCompat(window, view).run {
            isAppearanceLightStatusBars = darkIcons
            isAppearanceLightNavigationBars = darkIcons
        }
    }
    Box(modifier = Modifier.fillMaxSize().background(color)) { content() }
}
