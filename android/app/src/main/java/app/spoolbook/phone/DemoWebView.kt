package app.spoolbook.phone

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.Message
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.net.URI

/**
 * Pure asset resolution, URL filtering, MIME lookup, and isolation rules for the bundled offline demo.
 * Does not reference [HubWebView], [Bridge], [HubTrust], [ServerStore], or [TokenStore].
 */
object DemoAssets {
    const val HOST = "appassets.androidplatform.net"
    const val SCHEME = "https"
    const val ORIGIN = "$SCHEME://$HOST"
    const val PATH_PREFIX = "/demo/"
    const val START_URL = "$ORIGIN${PATH_PREFIX}index.html"
    const val MESSAGE_LISTENER_NAME = "_spoolbookDemo"

    /**
     * Minimal bridge injected at document start: exposes ONLY `leaveDemo()`.
     * No token, no scanner, no NFC, no addresses, no site sheet, no real Bridge.
     */
    const val BRIDGE_SCRIPT = """
        (function() {
          var api = Object.freeze({
            leaveDemo: function() {
              try {
                if (window.$MESSAGE_LISTENER_NAME && window.$MESSAGE_LISTENER_NAME.postMessage) {
                  window.$MESSAGE_LISTENER_NAME.postMessage("leaveDemo");
                } else if (window._spoolbookDemoFallback && window._spoolbookDemoFallback.leaveDemo) {
                  window._spoolbookDemoFallback.leaveDemo();
                }
              } catch (_) {}
              return Promise.resolve(true);
            }
          });
          Object.defineProperty(window, "spoolbookNative", {
            value: api,
            writable: false,
            configurable: false
          });
        })();
    """

    /** True only when `assets/demo/index.html` is bundled. */
    fun isAvailable(assetNames: Array<String>?): Boolean =
        assetNames?.contains("index.html") == true

    fun isAvailable(context: Context): Boolean =
        runCatching { isAvailable(context.assets.list("demo")) }.getOrDefault(false)

    /**
     * Returns the normalized relative path inside `assets/demo/` if [url] is strictly under
     * the demo asset origin under `/demo/` without `..`, backslashes, or NUL bytes.
     * Returns null for any other scheme, host, or path.
     */
    fun resolveRelativeAssetPath(url: String?): String? {
        if (url.isNullOrEmpty()) return null
        if (url.contains("..") || url.contains("\\") || url.contains('\u0000')) return null
        val parsed = runCatching { URI(url) }.getOrNull() ?: return null
        if (!parsed.scheme.equals(SCHEME, ignoreCase = true)) return null
        if (!parsed.host.equals(HOST, ignoreCase = true)) return null
        if (parsed.port != -1 && parsed.port != 443) return null
        val rawPath = parsed.rawPath ?: return null
        if (rawPath.contains("..") || rawPath.contains("%2e", ignoreCase = true) || rawPath.contains("\\")) {
            return null
        }
        val path = parsed.path ?: return null
        if (!path.startsWith(PATH_PREFIX)) return null
        val relative = path.removePrefix(PATH_PREFIX).ifEmpty { "index.html" }
        val segments = relative.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." }) return null
        return relative
    }

    fun isAllowedUrl(url: String?): Boolean = resolveRelativeAssetPath(url) != null

    fun mimeType(path: String): String {
        val ext = path.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "html", "htm" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "wasm" -> "application/wasm"
            "json" -> "application/json"
            "woff2" -> "font/woff2"
            "ico" -> "image/x-icon"
            else -> "application/octet-stream"
        }
    }

    fun empty404(): WebResourceResponse = WebResourceResponse(
        "text/plain",
        "utf-8",
        404,
        "Not Found",
        mapOf("Cache-Control" to "no-store"),
        ByteArrayInputStream(ByteArray(0)),
    )

    /**
     * Clears cookies and web storage ONLY for the demo's origin, leaving real server origins untouched.
     */
    fun clearDemoOriginStorage() {
        runCatching {
            WebStorage.getInstance().deleteOrigin(ORIGIN)
        }
        runCatching {
            val cm = CookieManager.getInstance()
            val raw = cm.getCookie(ORIGIN)
            if (!raw.isNullOrBlank()) {
                raw.split(";").forEach { part ->
                    val name = part.substringBefore("=").trim()
                    if (name.isNotEmpty()) {
                        cm.setCookie(ORIGIN, "$name=; Max-Age=0; Path=/")
                    }
                }
                cm.flush()
            }
        }
    }
}

private class DemoLeaveFallback(private val onLeave: () -> Unit) {
    @JavascriptInterface
    fun leaveDemo() {
        onLeave()
    }
}

/**
 * Isolated offline demo WebView.
 * Serves only bundled files under `assets/demo/` via [WebViewAssetLoader], blocks all network
 * loads, denies camera/microphone permissions and new windows, and exposes only `leaveDemo`.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun DemoWebView(
    onLeave: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current

    val webView = remember {
        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(DemoAssets.HOST)
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()

        val leaveOnMain: () -> Unit = {
            DemoAssets.clearDemoOriginStorage()
            onLeave()
        }

        WebView(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )

            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.blockNetworkLoads = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.setSupportMultipleWindows(false)
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW

            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(
                    this,
                    DemoAssets.BRIDGE_SCRIPT,
                    setOf(DemoAssets.ORIGIN),
                )
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.addWebMessageListener(
                    this,
                    DemoAssets.MESSAGE_LISTENER_NAME,
                    setOf(DemoAssets.ORIGIN),
                    object : WebViewCompat.WebMessageListener {
                        override fun onPostMessage(
                            view: WebView,
                            message: WebMessageCompat,
                            sourceOrigin: Uri,
                            isMainFrame: Boolean,
                            replyProxy: JavaScriptReplyProxy,
                        ) {
                            if (isMainFrame && sourceOrigin.toString() == DemoAssets.ORIGIN && message.data == "leaveDemo") {
                                view.post { leaveOnMain() }
                            }
                        }
                    },
                )
            } else {
                addJavascriptInterface(DemoLeaveFallback { post { leaveOnMain() } }, "_spoolbookDemoFallback")
            }

            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    // Refuse camera and microphone in the demo.
                    request.deny()
                }

                override fun onCreateWindow(
                    view: WebView?,
                    isDialog: Boolean,
                    isUserGesture: Boolean,
                    resultMsg: Message?,
                ): Boolean = false
            }

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse {
                    val url = request.url?.toString()
                    val rel = DemoAssets.resolveRelativeAssetPath(url) ?: return DemoAssets.empty404()
                    val response = assetLoader.shouldInterceptRequest(request.url)
                        ?: return DemoAssets.empty404()
                    val mime = DemoAssets.mimeType(rel)
                    return WebResourceResponse(
                        mime,
                        response.encoding ?: "utf-8",
                        200,
                        "OK",
                        mapOf("Cache-Control" to "no-store"),
                        response.data,
                    )
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    val url = request.url?.toString()
                    return !DemoAssets.isAllowedUrl(url)
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                        view.evaluateJavascript(DemoAssets.BRIDGE_SCRIPT, null)
                    }
                }
            }

            loadUrl(DemoAssets.START_URL)
        }
    }

    BackHandler(enabled = true) {
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            DemoAssets.clearDemoOriginStorage()
            onLeave()
        }
    }

    DisposableEffect(webView) {
        onDispose {
            DemoAssets.clearDemoOriginStorage()
            webView.stopLoading()
            webView.destroy()
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        AndroidView(
            factory = { webView },
            modifier = Modifier.fillMaxSize(),
        )
    }
}
