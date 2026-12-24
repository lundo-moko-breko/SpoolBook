package app.spoolbook.phone

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import android.os.Message
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.URI

/**
 * Isolated asset resolution for the offline Shopping screen.
 * Uses a dedicated host so it can never collide with or read the demo's origin or any Hub origin.
 */
object ShoppingOfflineAssets {
    const val HOST = "shopping-offline.androidplatform.net"
    const val SCHEME = "https"
    const val ORIGIN = "$SCHEME://$HOST"
    const val ASSET_FOLDER = "shopping-offline"
    const val START_URL = "$ORIGIN/offline-shopping.html"
    const val MESSAGE_LISTENER_NAME = "_spoolbookOffline"

    fun isAvailable(context: Context): Boolean =
        runCatching { context.assets.list(ASSET_FOLDER)?.contains("offline-shopping.html") == true }
            .getOrDefault(false)

    fun resolveRelativeAssetPath(url: String?): String? {
        if (url.isNullOrEmpty()) return null
        if (url.contains("..") || url.contains("\\") || url.contains('\u0000')) return null
        val parsed = runCatching { URI(url) }.getOrNull() ?: return null
        if (!parsed.scheme.equals(SCHEME, ignoreCase = true)) return null
        if (!parsed.host.equals(HOST, ignoreCase = true)) return null
        if (parsed.port != -1 && parsed.port != 443) return null
        val path = parsed.path ?: return null
        val rel = path.removePrefix("/").ifEmpty { "offline-shopping.html" }
        val segments = rel.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." }) return null
        return rel
    }

    fun isAllowedUrl(url: String?): Boolean = resolveRelativeAssetPath(url) != null

    /** Restricted bridge exposing ONLY: readCopy, readQueue, saveEntry, scanOnce, copyText, leave, openLiveShopping, getHubBack. */
    const val BRIDGE_SCRIPT = """
        (function() {
          var seq = 0;
          var waiting = {};
          function send(cmd, payload) {
            return new Promise(function(resolve) {
              var id = ++seq;
              waiting[id] = resolve;
              try {
                window.$MESSAGE_LISTENER_NAME.postMessage(JSON.stringify({ id: id, cmd: cmd, payload: payload }));
              } catch (_) {
                delete waiting[id];
                resolve(null);
              }
            });
          }
          window.__spoolbookOfflineReply = function(id, value) {
            var fn = waiting[id];
            if (fn) { delete waiting[id]; fn(value); }
          };
          var api = Object.freeze({
            readCopy: function() { return send("readCopy", null).then(function(v) { return v || ""; }); },
            readQueue: function() { return send("readQueue", null).then(function(v) { return v == null ? "null" : v; }); },
            saveEntry: function(entryJson) { return send("saveEntry", entryJson).then(function(v) { return v === true; }); },
            scanOnce: function() { return send("scanOnce", null); },
            copyText: function(text) { return send("copyText", text).then(function(v) { return v === true; }); },
            leave: function() { send("leave", null); },
            openLiveShopping: function() { send("openLiveShopping", null); },
            getHubBack: function() { return send("getHubBack", null).then(function(v) { return v === true; }); }
          });
          Object.defineProperty(window, "spoolbookOffline", {
            value: api,
            writable: false,
            configurable: false
          });
        })();
    """

    fun empty404(): WebResourceResponse = WebResourceResponse(
        "text/plain",
        "utf-8",
        404,
        "Not Found",
        mapOf("Cache-Control" to "no-store"),
        ByteArrayInputStream(ByteArray(0)),
    )
}

/**
 * Isolated offline Shopping WebView.
 * Blocks all network traffic, never gets a Hub token, never shares storage with the demo.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun ShoppingOfflineWebView(
    serverId: String,
    store: ShoppingOfflineStore,
    hubBack: Boolean,
    onScanOnce: ((String?) -> Unit) -> Unit,
    onLeave: () -> Unit,
    onOpenLiveShopping: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val currentHubBack = rememberUpdatedState(hubBack)

    val webView = remember {
        WebView(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = false
            settings.blockNetworkLoads = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.setSupportMultipleWindows(false)
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW

            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(
                    this,
                    ShoppingOfflineAssets.BRIDGE_SCRIPT,
                    setOf(ShoppingOfflineAssets.ORIGIN),
                )
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.addWebMessageListener(
                    this,
                    ShoppingOfflineAssets.MESSAGE_LISTENER_NAME,
                    setOf(ShoppingOfflineAssets.ORIGIN),
                    object : WebViewCompat.WebMessageListener {
                        override fun onPostMessage(
                            view: WebView,
                            message: WebMessageCompat,
                            sourceOrigin: Uri,
                            isMainFrame: Boolean,
                            replyProxy: JavaScriptReplyProxy,
                        ) {
                            if (!isMainFrame || sourceOrigin.toString() != ShoppingOfflineAssets.ORIGIN) return
                            val obj = runCatching { JSONObject(message.data ?: return) }.getOrNull() ?: return
                            val id = obj.optInt("id", 0)
                            val cmd = obj.optString("cmd")
                            fun reply(jsValue: String) {
                                view.post {
                                    view.evaluateJavascript("window.__spoolbookOfflineReply($id, $jsValue);", null)
                                }
                            }
                            when (cmd) {
                                "readCopy" -> reply(JSONObject.quote(store.readCopy(serverId) ?: ""))
                                "readQueue" -> reply(JSONObject.quote(store.readQueue(serverId)))
                                "saveEntry" -> {
                                    val ok = store.enqueueEntry(serverId, obj.optString("payload"))
                                    reply(if (ok) "true" else "false")
                                }
                                "copyText" -> {
                                    val text = obj.optString("payload")
                                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                    cm.setPrimaryClip(ClipData.newPlainText("SpoolBook", text))
                                    reply("true")
                                }
                                "scanOnce" -> onScanOnce { jsonResult ->
                                    reply(jsonResult ?: "null")
                                }
                                "leave" -> view.post { onLeave() }
                                "openLiveShopping" -> view.post { onOpenLiveShopping() }
                                "getHubBack" -> reply(if (currentHubBack.value) "true" else "false")
                            }
                        }
                    },
                )
            }

            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) = request.deny()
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
                    val rel = ShoppingOfflineAssets.resolveRelativeAssetPath(request.url?.toString())
                        ?: return ShoppingOfflineAssets.empty404()
                    val data = runCatching { context.assets.open("${ShoppingOfflineAssets.ASSET_FOLDER}/$rel") }
                        .getOrNull() ?: return ShoppingOfflineAssets.empty404()
                    return WebResourceResponse(
                        DemoAssets.mimeType(rel),
                        "utf-8",
                        200,
                        "OK",
                        mapOf("Cache-Control" to "no-store"),
                        data,
                    )
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean = !ShoppingOfflineAssets.isAllowedUrl(request.url?.toString())

                override fun onPageFinished(view: WebView, url: String?) {
                    SystemBarAppearance.syncFromPage(view)
                }
            }

            loadUrl(ShoppingOfflineAssets.START_URL)
        }
    }

    LaunchedEffect(hubBack) {
        val onlineJs = if (hubBack) "true" else "false"
        webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('spoolbook-hub-back', { detail: { online: $onlineJs } }));",
            null,
        )
    }

    BackHandler(enabled = true) { onLeave() }

    DisposableEffect(webView) {
        onDispose {
            webView.stopLoading()
            webView.destroy()
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        AndroidView(factory = { webView }, modifier = Modifier.fillMaxSize())
    }
}
