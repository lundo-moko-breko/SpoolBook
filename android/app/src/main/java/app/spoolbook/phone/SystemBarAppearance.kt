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
 * The area behind Android's status and navigation bars takes the color of the top of the page
 * that is showing, and the bars' icons turn dark or light to stay readable on it. Without a page
 * (connection screens) it is the app's own background, which follows the phone's light or dark
 * mode. While the native scanner panel or one-shot scanner is open, it uses black with light icons.
 */
object SystemBarAppearance {
    /** Pages on screen, newest (on top) last. */
    private val pages = mutableStateListOf<Pair<WebView, Color>>()

    /**
     * Reads the color actually shown at the top of the page by sampling elementFromPoint
     * near the top edge and walking up to the first ancestor with a solid background.
     */
    const val TOP_COLOR_JS = """
        (() => {
          const isSolid = (c) => {
            if (!c || c === 'transparent') return false;
            const m = c.match(/^rgba?\(([^)]+)\)$/);
            if (!m) return false;
            const parts = m[1].split(',').map((s) => parseFloat(s.trim()));
            return parts.length < 4 || parts[3] >= 0.99;
          };
          let el = document.elementFromPoint(Math.floor(window.innerWidth / 2), 8);
          while (el) {
            const bg = getComputedStyle(el).backgroundColor;
            if (isSolid(bg)) return bg;
            el = el.parentElement;
          }
          if (document.body) {
            const bg = getComputedStyle(document.body).backgroundColor;
            if (isSolid(bg)) return bg;
          }
          return document.documentElement ? getComputedStyle(document.documentElement).backgroundColor : '';
        })()
    """

    val pageColor: Color? get() = pages.lastOrNull()?.second

    internal fun set(view: WebView, color: Color) {
        val i = pages.indexOfFirst { it.first === view }
        if (i < 0) pages.add(view to color) else if (pages[i].second != color) pages[i] = view to color
    }

    internal fun remove(view: WebView) {
        pages.removeAll { it.first === view }
    }

    /** `"rgb(246, 243, 236)"` or `"rgba(246, 243, 236, 1)"` to 0xRRGGBB. Null when see-through or something else. */
    fun parseRgb(result: String?): Int? {
        val raw = result?.trim('"').orEmpty()
        val m = Regex("""^rgba?\((\d{1,3}), ?(\d{1,3}), ?(\d{1,3})(?:, ?([0-9.]+))?\)$""").find(raw) ?: return null
        val (r, g, b) = listOf(m.groupValues[1], m.groupValues[2], m.groupValues[3]).map { it.toInt() }
        val a = m.groupValues[4].takeIf { it.isNotEmpty() }?.toFloatOrNull() ?: 1f
        if (r > 255 || g > 255 || b > 255 || a < 0.99f) return null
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

/** Keeps the bars in step with [webView]'s top-of-page color, also when its theme changes while open. */
@Composable
fun FollowPageColor(webView: WebView) {
    val lifecycleOwner = LocalLifecycleOwner.current
    LaunchedEffect(webView) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                webView.evaluateJavascript(SystemBarAppearance.TOP_COLOR_JS) { result ->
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
fun SystemBarBackground(
    forceBlack: Boolean = false,
    content: @Composable () -> Unit,
) {
    val color = if (forceBlack) Color.Black else (SystemBarAppearance.pageColor ?: MaterialTheme.colorScheme.background)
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
